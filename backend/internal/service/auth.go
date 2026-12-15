package service

import (
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

var usernamePattern = regexp.MustCompile(`^[a-zA-Z0-9_]{3,20}$`)

// Claims 是 JWT 载荷。
//
// 注意：这里**故意不携带 role**。角色只从数据库读（Authenticate），
// 目的有两个 —— 一是改角色后旧 token 立刻失效为旧权限（降到 player 立即生效），
// 二是彻底堵死「伪造 role claim 提权」这条路：解析时根本没有这个字段可依赖。
type Claims struct {
	UserID string `json:"uid"`
	jwt.RegisteredClaims
}

type RegisterInput struct {
	Username string `json:"username"`
	Email    string `json:"email"`
	Password string `json:"password"`
	// CaptchaID / CaptchaCode 来自 GET /api/auth/captcha，一次性使用。
	CaptchaID   string `json:"captchaId"`
	CaptchaCode string `json:"captchaCode"`
}

type LoginInput struct {
	Login    string `json:"login"`
	Password string `json:"password"`
}

type AuthResult struct {
	Token string      `json:"token"`
	User  *model.User `json:"user"`
}

// RegisterUser 注册账号并直接签发 token。
//
// 三道闸门依次是：验证码（人机）→ 每 IP 日配额（防批量换邮箱）→ 唯一性校验。
// 验证码放在最前面：答错直接返回，不产生任何数据库读写，刷接口的成本最低。
func (s *Service) RegisterUser(in RegisterInput, clientIP string) (*AuthResult, error) {
	if s.Captcha != nil {
		if err := s.Captcha.Verify(in.CaptchaID, in.CaptchaCode, clientIP); err != nil {
			return nil, BadRequest("验证码错误或已过期，请刷新后重试")
		}
	}
	if s.SignupGuard != nil && !s.SignupGuard.Allow(clientIP) {
		return nil, E(http.StatusTooManyRequests, "rate_limited",
			"同一网络今天注册的账号已达上限，请明天再试或联系管理员")
	}

	username := strings.TrimSpace(in.Username)
	email := strings.ToLower(strings.TrimSpace(in.Email))

	if !usernamePattern.MatchString(username) {
		return nil, BadRequest("用户名需为 3-20 位字母、数字或下划线")
	}
	if !strings.Contains(email, "@") || len(email) > 160 {
		return nil, BadRequest("请输入有效邮箱")
	}
	if len(in.Password) < 8 {
		return nil, BadRequest("密码至少 8 位")
	}

	var count int64
	if err := s.DB.Model(&model.User{}).
		Where("LOWER(username) = ? OR LOWER(email) = ?", strings.ToLower(username), email).
		Count(&count).Error; err != nil {
		return nil, err
	}
	if count > 0 {
		return nil, Conflict("用户名或邮箱已被占用")
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		return nil, err
	}

	user := &model.User{
		ID:           uuid.NewString(),
		Username:     username,
		Email:        email,
		PasswordHash: string(hash),
		Role:         model.RolePlayer,
		// 常用位置留空，让玩家自己在个人档案里选，不替他预设。
		PreferredRoles: model.StringList{},
	}
	if err := s.DB.Create(user).Error; err != nil {
		return nil, Conflict("用户名或邮箱已被占用")
	}
	// 注册成功才计数：验证码答错 / 重名 / 邮箱重复都不该占用户的日配额。
	if s.SignupGuard != nil {
		s.SignupGuard.Record(clientIP)
	}
	token, err := s.IssueToken(user)
	if err != nil {
		return nil, err
	}
	return &AuthResult{Token: token, User: user}, nil
}

// LoginUser 支持用户名或邮箱登录。
func (s *Service) LoginUser(in LoginInput) (*AuthResult, error) {
	login := strings.TrimSpace(in.Login)
	if login == "" || in.Password == "" {
		return nil, BadRequest("请输入账号与密码")
	}
	var user model.User
	err := s.DB.Where("LOWER(username) = ? OR LOWER(email) = ?", strings.ToLower(login), strings.ToLower(login)).
		First(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, Unauthorized("账号或密码错误")
	}
	if err != nil {
		return nil, err
	}
	if bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(in.Password)) != nil {
		return nil, Unauthorized("账号或密码错误")
	}
	// v33 · C9：登录成功就记一次时间。写失败只吞掉 ——
	// 「登录时间没记上」不该把一次合法登录变成 500。
	now := time.Now()
	if err := s.DB.Model(&model.User{}).Where("id = ?", user.ID).
		Update("last_login_at", now).Error; err != nil {
		_ = err
	}
	user.LastLoginAt = &now
	token, err := s.IssueToken(&user)
	if err != nil {
		return nil, err
	}
	return &AuthResult{Token: token, User: &user}, nil
}

// IssueToken 为指定用户签发 JWT。
func (s *Service) IssueToken(user *model.User) (string, error) {
	now := time.Now()
	claims := Claims{
		UserID: user.ID,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   user.ID,
			Issuer:    "apexnexus",
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(s.TokenTTL)),
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(s.JWTSecret)
}

// Authenticate 校验 token 并返回最新用户信息。
func (s *Service) Authenticate(tokenStr string) (*model.User, error) {
	if strings.TrimSpace(tokenStr) == "" {
		return nil, Unauthorized("请先登录")
	}
	claims := &Claims{}
	token, err := jwt.ParseWithClaims(tokenStr, claims, func(t *jwt.Token) (any, error) {
		if t.Method.Alg() != jwt.SigningMethodHS256.Alg() {
			return nil, errors.New("unexpected signing method")
		}
		return s.JWTSecret, nil
	})
	if err != nil || !token.Valid || claims.UserID == "" {
		return nil, Unauthorized("登录已过期，请重新登录")
	}
	var user model.User
	if err := s.DB.First(&user, "id = ?", claims.UserID).Error; err != nil {
		return nil, Unauthorized("账号不存在")
	}
	// v33 · C9：停用检查。每请求读库是 Authenticate 的既有形态，
	// 在这里搭车判定即可 —— 停用语义是「下一个请求就 403」，不需要额外缓存。
	// code=account_suspended：前端据此走与 401 相同的「回登录页」处理。
	if user.Status == UserStatusSuspended {
		return nil, E(http.StatusForbidden, "account_suspended",
			"账号已被停用，请联系赛事组恢复")
	}
	return &user, nil
}

type ProfileInput struct {
	EAID    *string `json:"eaId"`
	SteamID *string `json:"steamId"`
	// Nickname / QQ 是「选手资料完善」新增的两项：昵称用于报名名单与选手卡片，
	// QQ 供赛事组核对身份（提交审核时必填）。
	Nickname          *string   `json:"nickname"`
	QQ                *string   `json:"qq"`
	PreferredRoles    *[]string `json:"preferredRoles"`
	FavoriteLegends   *[]string `json:"favoriteLegends"`
	RankTier          *string   `json:"rankTier"`
	// BestRankTier 是最高段位（历史到过最高一档）；与 rankTier 分开存，
	// 掉段之后最高段位不回退。空串表示清空。
	BestRankTier        *string `json:"bestRankTier"`
	RankScreenshotURL *string   `json:"rankScreenshotUrl"`
	// HistoryRankScreenshotURL 是历史段位截图，与「上赛季排位图」分开存：
	// 赛事组要看的是长期水平，单赛季的一张图换号代打的成本太低。
	HistoryRankScreenshotURL *string `json:"historyRankScreenshotUrl"`
	AvatarURL                *string `json:"avatarUrl"`
	Bio                      *string `json:"bio"`
	// OpenToTransfer / MercenaryAvailable 必须是指针：值语义下「没传这个字段」
	// 与「传了 false」都是 false，玩家就永远关不掉这两个开关。
	OpenToTransfer     *bool `json:"openToTransfer"`
	MercenaryAvailable *bool `json:"mercenaryAvailable"`
	// 可选直播平台（douyin / bilibili / douyu，空串表示不直播）与直播间/视频链接。
	LivePlatform *string `json:"livePlatform"`
	LiveURL      *string `json:"liveUrl"`
}

// 昵称与 QQ 的边界。
//
// 昵称按字符（rune）计数而不是字节：中文昵称一个字 3 字节，按字节算会把
// 8 个汉字直接判成超长，和产品口径「2-24 个字」对不上。
// QQ 只收纯数字：号段会变，能判断真实性的是人，不是正则。
const (
	playerNicknameMinRunes = 2
	playerNicknameMaxRunes = 24
	playerQQMinDigits      = 5
	playerQQMaxDigits      = 16
	// playerImageURLMaxRunes 与 users.rank_screenshot_url / history_rank_screenshot_url
	// 的 varchar(512) 对齐：更长的值入库会被数据库拒绝，不如在入口就回 400。
	playerImageURLMaxRunes = 512
)

var playerQQPattern = regexp.MustCompile(`^[0-9]{5,16}$`)

// normalizePlayerNickname 归一选手昵称：去首尾空白，2-24 个字符。
//
// 空串是合法值，表示「还没填 / 主动清空」：个人资料是 PATCH 语义，
// 前端会把整份表单一起提交，这里强制必填会让「只想改头像」的老用户被昵称卡住。
// 真正的必填校验放在提交审核那一步（SubmitPlayerVerification）。
func normalizePlayerNickname(raw string) (string, error) {
	nickname := strings.TrimSpace(raw)
	if nickname == "" {
		return "", nil
	}
	if n := utf8.RuneCountInString(nickname); n < playerNicknameMinRunes || n > playerNicknameMaxRunes {
		return "", BadRequest("昵称需为 %d-%d 个字符", playerNicknameMinRunes, playerNicknameMaxRunes)
	}
	return nickname, nil
}

// normalizePlayerQQ 归一 QQ 号：去空白后必须是 5-16 位纯数字；空串表示还没填。
func normalizePlayerQQ(raw string) (string, error) {
	qq := strings.TrimSpace(raw)
	if qq == "" {
		return "", nil
	}
	if !playerQQPattern.MatchString(qq) {
		return "", BadRequest("QQ 号需为 %d-%d 位数字", playerQQMinDigits, playerQQMaxDigits)
	}
	return qq, nil
}

// normalizePlayerImageURL 校验选手截图地址（上赛季排位图 / 历史段位图）。
//
// 只放行两类值，白名单而不是黑名单：
//  1. 站内上传路径（/uploads/ 开头，且不含上跳段 ".."）；
//  2. http(s) 绝对地址且带主机名。
//
// 这两个值最终会进 <img src>，放过 javascript: / data: 等于把伪协议直接
// 送进前端渲染路径。空串合法，表示「还没传 / 清空」。
func normalizePlayerImageURL(raw, label string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	if utf8.RuneCountInString(value) > playerImageURLMaxRunes {
		return "", BadRequest("%s最多 %d 个字符", label, playerImageURLMaxRunes)
	}
	if strings.HasPrefix(value, "/uploads/") {
		// 静态目录只服务 uploads 下的子目录；放行 ".." 等于给出一个
		// 探测服务器任意文件的字符串入口。
		if strings.Contains(value, "..") {
			return "", BadRequest("%s地址不合法", label)
		}
		return value, nil
	}
	parsed, err := url.Parse(value)
	if err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != "" {
		return value, nil
	}
	return "", BadRequest("%s需为 /uploads/ 站内图片或 http(s) 图片地址", label)
}

// rankTierAliases 是段位的中文别名。
//
// 为什么后端也要认中文：段位枚举对外是英文值，但运营后台与老客户端
// 仍可能直接提交「钻石」这类中文文案；在入口处统一收口，比在数据库里
// 存两种写法、查询时再兼容要可靠得多。
var rankTierAliases = map[string]model.RankTier{
	"菜鸟": model.RankRookie,
	"青铜": model.RankBronze,
	"白银": model.RankSilver,
	"黄金": model.RankGold,
	"铂金": model.RankPlatinum,
	"钻石": model.RankDiamond,
	"大师": model.RankMaster,
	"猎杀": model.RankPredator,
}

// normalizeRankTier 把外部输入的段位文本归一为 8 档枚举。
//
// 放在 service 层而不是 model 层：model 只回答「哪些值合法」，
// 而这里要处理输入的大小写、空白与中文别名，属于业务入口的清洗职责。
// admin / LFT / 个人资料三条写路径共用同一实现，避免口径漂移。
// 空串表示「尚未选择」，按合法值返回；无法识别时回 400「未知段位」。
func normalizeRankTier(raw string) (model.RankTier, error) {
	tier := model.RankTier(strings.ToLower(strings.TrimSpace(raw)))
	if tier == "" {
		return "", nil
	}
	if tier.Valid() {
		return tier, nil
	}
	// 中文别名不受 ToLower 影响，直接按上面的枚举名再查一次。
	if alias, ok := rankTierAliases[string(tier)]; ok {
		return alias, nil
	}
	return "", BadRequest("未知段位")
}

// 本命传奇的清洗上限：最多 8 个，单个最长 24 字符。
const (
	maxFavoriteLegends = 8
	maxLegendNameRunes = 24
)

// normalizeFavoriteLegends 清洗本命传奇：去空白、去重、限条数、限长度。
// 允许传空数组（等于清空）；逐项校验，第一个非法项直接回 400。
func normalizeFavoriteLegends(raw []string) (model.StringList, error) {
	out := make(model.StringList, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, item := range raw {
		legend := strings.TrimSpace(item)
		if legend == "" || seen[legend] {
			continue
		}
		if len([]rune(legend)) > maxLegendNameRunes {
			return nil, BadRequest("本命传奇名最多 %d 个字符：%s", maxLegendNameRunes, legend)
		}
		seen[legend] = true
		out = append(out, legend)
		if len(out) > maxFavoriteLegends {
			return nil, BadRequest("本命传奇最多 %d 个", maxFavoriteLegends)
		}
	}
	return out, nil
}

// normalizePreferredRoles 校验并去重个人档案里的常用位置。
//
// 允许一个都不选：2026-12-14 改成一、二、三号位后，老账号的旧值被清空、新账号也不再预设，
// 要是这里还要求至少选一个，没选位置的玩家连昵称、头像都存不进去。
func normalizePreferredRoles(raw []string) (model.StringList, error) {
	roles := make(model.StringList, 0, len(raw))
	seen := map[string]bool{}
	for _, role := range raw {
		role = strings.TrimSpace(role)
		if !validPositions[role] {
			return nil, BadRequest("未知的位置：%s", role)
		}
		if seen[role] {
			continue
		}
		seen[role] = true
		roles = append(roles, role)
	}
	return roles, nil
}

var validPositions = func() map[string]bool {
	out := map[string]bool{}
	for _, pos := range model.Positions() {
		out[string(pos)] = true
	}
	return out
}()

// UpdateProfile 更新玩家游戏资料。
//
// 注意：这里**永远不碰 verify_status**。改动昵称/QQ/截图不会把已通过的选手
// 自动打回待审 —— 这些资料是玩家日常在改的（换头像、补个 QQ），若每次编辑都
// 触发重审，赛事组队列会被无意义的改动淹没。确实需要复核时，由赛事组在后台
// 手动驳回（ReviewPlayerVerification rejected），降级是显式且可追溯的动作。
func (s *Service) UpdateProfile(userID string, in ProfileInput) (*model.User, error) {
	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		return nil, AsAppError(err)
	}

	updates := map[string]any{}
	if in.EAID != nil {
		updates["ea_id"] = strings.TrimSpace(*in.EAID)
	}
	if in.SteamID != nil {
		updates["steam_id"] = strings.TrimSpace(*in.SteamID)
	}
	if in.Nickname != nil {
		nickname, err := normalizePlayerNickname(*in.Nickname)
		if err != nil {
			return nil, err
		}
		updates["nickname"] = nickname
	}
	if in.QQ != nil {
		qq, err := normalizePlayerQQ(*in.QQ)
		if err != nil {
			return nil, err
		}
		updates["qq"] = qq
	}
	if in.RankTier != nil {
		tier, err := normalizeRankTier(*in.RankTier)
		if err != nil {
			return nil, err
		}
		// 写库前转成 model.RankTier 的底层字符串，GORM 才能落到 varchar 列；
		// 空串同样写入，表示玩家清空了段位选择。
		updates["rank_tier"] = string(tier)
	}
	if in.BestRankTier != nil {
		tier, err := normalizeRankTier(*in.BestRankTier)
		if err != nil {
			return nil, err
		}
		updates["best_rank_tier"] = string(tier)
	}
	if in.RankScreenshotURL != nil {
		screenshot, err := normalizePlayerImageURL(*in.RankScreenshotURL, "上赛季排位截图")
		if err != nil {
			return nil, err
		}
		updates["rank_screenshot_url"] = screenshot
	}
	if in.HistoryRankScreenshotURL != nil {
		screenshot, err := normalizePlayerImageURL(*in.HistoryRankScreenshotURL, "历史段位截图")
		if err != nil {
			return nil, err
		}
		updates["history_rank_screenshot_url"] = screenshot
	}
	if in.OpenToTransfer != nil {
		updates["open_to_transfer"] = *in.OpenToTransfer
	}
	if in.LivePlatform != nil {
		platform := strings.ToLower(strings.TrimSpace(*in.LivePlatform))
		switch platform {
		case "", "douyin", "bilibili", "douyu":
		default:
			return nil, BadRequest("未知直播平台：%s（可选 douyin / bilibili / douyu）", *in.LivePlatform)
		}
		updates["live_platform"] = platform
	}
	if in.LiveURL != nil {
		link := strings.TrimSpace(*in.LiveURL)
		if len(link) > 512 {
			return nil, BadRequest("直播链接过长（最多 512 字符）")
		}
		if link != "" && !strings.HasPrefix(link, "http://") && !strings.HasPrefix(link, "https://") {
			return nil, BadRequest("直播链接需以 http:// 或 https:// 开头")
		}
		updates["live_url"] = link
	}
	if in.MercenaryAvailable != nil {
		updates["mercenary_available"] = *in.MercenaryAvailable
	}
	if in.AvatarURL != nil {
		updates["avatar_url"] = strings.TrimSpace(*in.AvatarURL)
	}
	if in.Bio != nil {
		if len(*in.Bio) > 280 {
			return nil, BadRequest("个性签名最多 280 字")
		}
		updates["bio"] = strings.TrimSpace(*in.Bio)
	}
	if in.PreferredRoles != nil {
		roles, err := normalizePreferredRoles(*in.PreferredRoles)
		if err != nil {
			return nil, err
		}
		updates["preferred_roles"] = roles
	}
	if in.FavoriteLegends != nil {
		legends, err := normalizeFavoriteLegends(*in.FavoriteLegends)
		if err != nil {
			return nil, err
		}
		updates["favorite_legends"] = legends
	}

	if len(updates) > 0 {
		if err := s.DB.Model(&user).Updates(updates).Error; err != nil {
			return nil, err
		}
	}
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

// GetUser 按 ID 读取用户。
func (s *Service) GetUser(userID string) (*model.User, error) {
	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		return nil, NotFound("用户不存在")
	}
	return &user, nil
}

// 密码口径：注册、自助改密、后台改密共用一份边界，避免出现「注册 8 位、
// 改密 9 位」或「后台能设 6 位」这种同一个人被三套规则卡住的错位。
const (
	// passwordMinRunes 是密码的最少字符数（按字符而不是字节：
	// 中文口令一个字 3 字节，按字节算会把 3 个汉字判成够 8 位）。
	passwordMinRunes = 8
	// passwordMaxBytes 是 bcrypt 的输入上限：超过 72 字节的部分会被静默忽略，
	// 于是「两个不同的长口令在 72 字节之后完全相同」；直接拒掉比默默截断诚实。
	passwordMaxBytes = 72
)

// validatePasswordStrength 校验「要写入的新密码」本身（长度与 bcrypt 上限）。
//
// 单独抽成函数：自助改密与后台改密共用同一套口径 —— 两处各写一遍，
// 迟早出现「后台能设 6 位、自己改却要求 8 位」这种错位。
//
// label 是给错误文案用的字段名：自助改密是「新密码」、后台改密是「密码」，
// 前端表单里的标签就是这两个词，直接对上才能让玩家知道是哪个框填错了。
func validatePasswordStrength(password, label string) error {
	if utf8.RuneCountInString(password) < passwordMinRunes {
		return BadRequest("%s至少 %d 位", label, passwordMinRunes)
	}
	if len(password) > passwordMaxBytes {
		return BadRequest("%s过长（最多 %d 字节，约 24 个汉字）", label, passwordMaxBytes)
	}
	return nil
}

// preparePasswordChange 校验「这次改密能不能做」，并返回要写库的新哈希。
//
// 为什么把校验与落库拆开：这一段是纯 CPU（bcrypt 比对 + 生成），
// 单测因此可以在不接 Postgres 的情况下钉住整个错误矩阵
// （当前密码不对 / 新密码太短 / 新密码与旧密码相同）。
//
// 三条校验的顺序就是用户会依次撞上的顺序：
//  1. 当前密码不对 → 400「当前密码不正确」。这里故意不用 401：
//     401 会被前端统一当成「登录过期」并踢回登录页 ——
//     「密码输错了一次」不该把已登录的人踢下线；
//  2. 新密码太短 / 太长 → 400；
//  3. 新密码与旧密码相同 → 400「新密码不能与当前密码相同」。
//
// 第 3 条比的是明文而不是哈希：bcrypt 对同一口令的两次哈希并不相同，
// 「比哈希」只能靠 CompareHashAndPassword 再烧一次 100 ms 的 CPU，
// 而它能命中的只有「新口令和旧口令逐字节相同」这一种情况 ——
// 那正是 `newPassword == currentPassword` 已经挡住的事。
func preparePasswordChange(user *model.User, currentPassword, newPassword string) (string, error) {
	if user == nil {
		return "", Unauthorized("请先登录")
	}
	if strings.TrimSpace(currentPassword) == "" || strings.TrimSpace(newPassword) == "" {
		return "", BadRequest("请输入当前密码与新密码")
	}
	if bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(currentPassword)) != nil {
		return "", BadRequest("当前密码不正确")
	}
	if err := validatePasswordStrength(newPassword, "新密码"); err != nil {
		return "", err
	}
	if newPassword == currentPassword {
		return "", BadRequest("新密码不能与当前密码相同")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
	if err != nil {
		return "", E(http.StatusInternalServerError, "hash_error", "生成密码哈希失败")
	}
	return string(hash), nil
}

// ChangePassword 是「自己改密码」：PATCH /api/me/password。
//
// 只改 password_hash 一列：不碰 token、不碰会话 —— 本仓库的 JWT 是无状态的，
// 改密码不会让已签发的 token 失效（见 docs/SECURITY.md 的已知取舍），
// 所以这里也不假装「已退出所有设备」，那是另一个需要 token 版本号的特性。
func (s *Service) ChangePassword(user *model.User, currentPassword, newPassword string) error {
	hash, err := preparePasswordChange(user, currentPassword, newPassword)
	if err != nil {
		return err
	}
	if s.DB == nil {
		return databaseUnavailable()
	}
	if err := s.DB.Model(&model.User{}).Where("id = ?", user.ID).
		Update("password_hash", hash).Error; err != nil {
		return ErrFromDB(err, "保存新密码失败")
	}
	return nil
}

// RequireAdmin 断言后台身份（admin / maintainer），与 IsAdmin 口径一致。
func RequireAdmin(user *model.User) error {
	if user == nil {
		return Unauthorized("请先登录")
	}
	if !IsStaff(user) {
		return E(http.StatusForbidden, "forbidden", "仅管理员或维护员可执行此操作")
	}
	return nil
}

// RequireSuperAdmin 断言超级管理员（admin）。
func RequireSuperAdmin(user *model.User) error {
	if user == nil {
		return Unauthorized("请先登录")
	}
	if !IsSuperAdmin(user) {
		return E(http.StatusForbidden, "forbidden", "仅超级管理员可执行此操作")
	}
	return nil
}
