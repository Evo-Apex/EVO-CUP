package service

import (
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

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
		PreferredRoles: model.StringList{
			string(model.PosAssault), string(model.PosSupport),
		},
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
	return &user, nil
}

type ProfileInput struct {
	EAID              *string   `json:"eaId"`
	SteamID           *string   `json:"steamId"`
	PreferredRoles    *[]string `json:"preferredRoles"`
	FavoriteLegends   *[]string `json:"favoriteLegends"`
	RankTier          *string   `json:"rankTier"`
	RankRP            *int      `json:"rankRp"`
	RankScreenshotURL *string   `json:"rankScreenshotUrl"`
	AvatarURL         *string   `json:"avatarUrl"`
	Bio               *string   `json:"bio"`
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

var validPositions = map[string]bool{
	string(model.PosAssault):    true,
	string(model.PosSkirmisher): true,
	string(model.PosRecon):      true,
	string(model.PosController): true,
	string(model.PosSupport):    true,
}

// UpdateProfile 更新玩家游戏资料。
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
	if in.RankTier != nil {
		updates["rank_tier"] = strings.TrimSpace(*in.RankTier)
	}
	if in.RankRP != nil {
		if *in.RankRP < 0 || *in.RankRP > 100000 {
			return nil, BadRequest("段位分数不合法")
		}
		updates["rank_rp"] = *in.RankRP
	}
	if in.RankScreenshotURL != nil {
		updates["rank_screenshot_url"] = strings.TrimSpace(*in.RankScreenshotURL)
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
		roles := make(model.StringList, 0, len(*in.PreferredRoles))
		seen := map[string]bool{}
		for _, role := range *in.PreferredRoles {
			role = strings.TrimSpace(role)
			if !validPositions[role] {
				return nil, BadRequest("未知的传奇定位：%s", role)
			}
			if seen[role] {
				continue
			}
			seen[role] = true
			roles = append(roles, role)
		}
		if len(roles) == 0 {
			return nil, BadRequest("至少选择一个常用定位")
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
