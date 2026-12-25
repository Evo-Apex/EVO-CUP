package service

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"gorm.io/gorm"
)

// 本文件是「选手资料审核」的赛事组审核队列，覆盖三步：
//
//	POST   /api/me/verify                      玩家提交 / 重新提交资料审核
//	GET    /api/admin/player-verifications     后台队列（按状态过滤 + 分页）
//	PATCH  /api/admin/player-verifications/:id 通过 / 驳回 / 要求补充（写通知）
//
// 为什么把「必填校验、状态流转、分页归一」写成纯函数：
// 这三件事就是审核规则本身（谁能提交、提交后落在什么状态、队列怎么翻页）。
// 抽出来以后 admin_verify_test.go 不需要数据库就能把边界钉死；写库、发通知
// 只留在方法体里，规则一改，测试先报警。

const (
	// NotifyPlayerVerifyRequest 是「赛事组要求补充资料」的通知类型。
	// 定义在这里而不是 notification.go：这条通道只服务选手审核，
	// 与「审核通过 / 审核未通过」两条通知同生共死，一起改、一起读。
	NotifyPlayerVerifyRequest = "player_verify_request"

	// playerVerifyActionRequestInfo 是 PATCH 里「要求补充」这个动作的取值。
	// 与 status=approved/rejected 同一个端点：审核员点的是同一个弹窗，
	// 拆成 /request-info 只会让前端多一条请求、后台多一套权限判断。
	playerVerifyActionRequestInfo = "request_info"

	// playerVerifyNoteMax 与 users.verify_note 的 varchar(300) 对齐。
	playerVerifyNoteMax = 300
	// 审核队列一屏 50 条足够：赛事组是按「待审优先」顺序流水线处理的，
	// 没必要一次把全站用户都拉出来。
	playerVerifyListDefault = 50
	playerVerifyListMax     = 200
)

// 提交审核时的必填项文案。顺序与个人资料表单一致，报错时按这个顺序拼出来。
const (
	verifyLabelNickname          = "昵称"
	verifyLabelEAID              = "EA ID"
	verifyLabelQQ                = "QQ"
	verifyLabelRankScreenshot    = "上赛季排位截图"
	verifyLabelHistoryScreenshot = "历史段位截图"
)

// missingPlayerVerifyFields 返回提交审核时仍然缺失的必填项（按表单顺序）。
//
// 返回空切片表示资料齐全。逐项看「去空白后是否为空」，而不是看零值：
// 表单里传过来一个空格串，语义上等于没填，不该被当成合法资料。
func missingPlayerVerifyFields(user *model.User) []string {
	if user == nil {
		return []string{verifyLabelNickname}
	}
	required := []struct {
		label string
		value string
	}{
		{verifyLabelNickname, user.Nickname},
		{verifyLabelEAID, user.EAID},
		{verifyLabelQQ, user.QQ},
		{verifyLabelRankScreenshot, user.RankScreenshotURL},
		{verifyLabelHistoryScreenshot, user.HistoryRankScreenshotURL},
	}
	missing := make([]string, 0, len(required))
	for _, field := range required {
		if strings.TrimSpace(field.value) == "" {
			missing = append(missing, field.label)
		}
	}
	return missing
}

// validatePlayerVerifySubmission 把「还缺什么」翻译成一条可直接展示的 400。
// 一次列出全部缺失项，而不是让玩家补一个、报一个 —— 表单有 5 个必填项，
// 逐个报错会让人来回提交六次。
func validatePlayerVerifySubmission(user *model.User) error {
	missing := missingPlayerVerifyFields(user)
	if len(missing) == 0 {
		return nil
	}
	return BadRequest("提交审核前请先补全：%s", strings.Join(missing, "、"))
}

// playerVerifySubmitTarget 计算提交审核后的目标状态。
//
// 只有 approved 是「不可再提」的终态：已通过的选手重复提交要 409，
// 否则一次误点就会把资格降回 pending，在赛事组处理前既不能建队也不能报名。
// none / pending / rejected 都允许提交（rejected 是「改完再来」，pending 是
// 「补个备注再提」），重复提交只刷新备注与时间。
func playerVerifySubmitTarget(current model.VerifyStatus) (model.VerifyStatus, error) {
	if current == model.VerifyApproved {
		return "", Conflict("当前已是审核通过状态")
	}
	return model.VerifyPending, nil
}

// normalizePlayerVerifyReviewStatus 审核结果只接受 approved / rejected。
//
// pending 不能手动设回：那等于「已经点了通过又撤销」，撤销语义应该用 rejected，
// 让玩家知道要改资料，而不是让条目悄悄回到队列里没人看见。
func normalizePlayerVerifyReviewStatus(raw string) (model.VerifyStatus, error) {
	value := model.VerifyStatus(strings.ToLower(strings.TrimSpace(raw)))
	switch value {
	case model.VerifyApproved, model.VerifyRejected:
		return value, nil
	case "":
		return "", BadRequest("请指定审核结果（approved / rejected）")
	default:
		return "", BadRequest("未知审核结果：%s（可选 approved / rejected）", raw)
	}
}

// normalizePlayerVerifyNote 归一审核/申请备注：去空白、最多 300 个字符。
func normalizePlayerVerifyNote(raw string) (string, error) {
	note := strings.TrimSpace(raw)
	if utf8.RuneCountInString(note) > playerVerifyNoteMax {
		return "", BadRequest("审核备注最多 %d 个字符", playerVerifyNoteMax)
	}
	return note, nil
}

// normalizePlayerVerifyAction 解析 PATCH 的 action：空表示传统的 status 审核。
//
// 只认 request_info 一个动作：approve / reject 已经由 status 表达，
// 再造一套 action=approve 的别名会让同一件事有两条写法，前端改哪条、
// 审计记哪条都没有标准。横杠 / 大写一并归一，是因为前端常把枚举写成
// "request-info" / "REQUEST_INFO"，为这点差异回 400 没有意义。
func normalizePlayerVerifyAction(raw string) (string, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	value = strings.ReplaceAll(value, "-", "_")
	switch value {
	case "":
		return "", nil
	case playerVerifyActionRequestInfo:
		return value, nil
	default:
		return "", BadRequest("未知操作：%s（可选 request_info；不传则按 status 通过 / 驳回）", raw)
	}
}

// playerVerifyRequestInfoTarget 判断一条审核能不能被「要求补充」。
//
// 只有 pending 能要求补充：approved 是终态（再改回待审等于撤销一次通过，
// 选手的资格会在他不知情的时候消失）；rejected 已经带着驳回理由回到选手手上，
// 该等他自己重新提交；none 说明他根本没提交过，没有可补充的资料。
// 这三种情况都是 409 而不是 400：请求本身合法，是当前状态不允许。
func playerVerifyRequestInfoTarget(current model.VerifyStatus) error {
	switch current {
	case model.VerifyPending:
		return nil
	case model.VerifyApproved:
		return Conflict("该选手已通过审核，不能再要求补充")
	case model.VerifyRejected:
		return Conflict("该选手已被驳回，请等本人重新提交后再要求补充")
	default:
		return Conflict("该选手还没有提交资料审核")
	}
}

// normalizePlayerVerifyRequestNote 归一「要求补充」的内容：必填，最多 300 字。
//
// 必填而不是选填：这条备注就是通知里的正文，写空等于只发一条
// 「赛事组要求补充资料」而不说补什么，选手只能把整份资料重填一遍。
func normalizePlayerVerifyRequestNote(raw string) (string, error) {
	note, err := normalizePlayerVerifyNote(raw)
	if err != nil {
		return "", err
	}
	if note == "" {
		return "", BadRequest("请填写需要选手补充的内容")
	}
	return note, nil
}

// playerVerifyRequestInfoUpdates 是「要求补充」要写的列（纯函数，可脱库断言）。
//
// 故意不含 verified_at / verified_by：要求补充不是一次审核结论，
// 写了审核时间会让队列显示成「已处理、却又在待审」；
// 状态显式写回 pending，是为了让「本来就 pending」的条目也把 updated_at
// 顶到最前（队列按 updated_at 倒序，刚被要求补充的那条最该被看见）。
func playerVerifyRequestInfoUpdates(note string) map[string]any {
	return map[string]any{
		"verify_status": string(model.VerifyPending),
		"verify_note":   note,
	}
}

// playerVerifySubmitUpdates 是「玩家提交 / 重新提交」要写的列（纯函数，可脱库断言）。
//
// verify_note 一律清空：这一列现在是「赛事组 → 选手」的单向通道
// （要求补充 / 驳回理由）。选手重新提交，意味着他照着那句话改完了，
// 旧的要求就过期了；而如果让玩家自己填的说明写进同一列，他随手写一句
// 就会把审核员的「请补上 S32 截图」覆盖掉，队列里再也看不到要求补的是什么。
func playerVerifySubmitUpdates(next model.VerifyStatus, requestNote string) map[string]any {
	return map[string]any{
		"verify_status": string(next),
		"verify_note":   "",
		// 选手备注每次提交覆盖（波 P34：备注框从顶部挪到保存档案下方后
		// 语义落地——v31 起这列只做长度校验、写完即丢，UI 与后端对齐）。
		"verify_request_note": requestNote,
		// map 更新里 nil 会写成 NULL，这正是「清空审核时间」想要的效果；
		// 换成 struct 更新会被零值跳过，旧时间就永远清不掉。
		"verified_at": nil,
		// 同样必须是 NULL：uuid 列不接受空串（22P02）。
		"verified_by": nil,
	}
}

// playerVerifyRequestNotifyBody 拼「要求补充」的通知正文。
//
// 通知正文上限 280 字、备注上限 300 字：直接拼会被 Notify 截在半句话上，
// 这里显式截到 200 并补一句「完整内容见个人资料页」，选手至少知道去哪里看。
func playerVerifyRequestNotifyBody(note string) string {
	const noteLimit = 200
	summary := note
	if runes := []rune(note); len(runes) > noteLimit {
		summary = string(runes[:noteLimit]) + "…"
	}
	return "赛事组要求补充资料：" + summary + "。补全后在个人资料页重新提交即可。"
}

// playerVerifyStatusFilter 解析后台队列的状态过滤：空或 all 表示不过滤。
func playerVerifyStatusFilter(raw string) (model.VerifyStatus, bool, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" || value == "all" {
		return "", false, nil
	}
	status := model.VerifyStatus(value)
	if !status.Valid() {
		return "", false, BadRequest("未知审核状态：%s（可选 all / none / pending / approved / rejected）", raw)
	}
	return status, true, nil
}

// normalizePlayerVerifyLimit 归一队列条数：默认 50，上限 200。
// 服务层再归一一次而不是只信 handler：内部脚本也可能直接调这个方法，
// limit=10^9 不该让一条 GET 变成全表扫描。
func normalizePlayerVerifyLimit(limit int) int {
	if limit <= 0 {
		return playerVerifyListDefault
	}
	if limit > playerVerifyListMax {
		return playerVerifyListMax
	}
	return limit
}

// normalizePlayerVerifyOffset 归一偏移：负数没有意义，按 0 处理。
func normalizePlayerVerifyOffset(offset int) int {
	if offset < 0 {
		return 0
	}
	return offset
}

// PlayerVerificationView 是审核队列的一行：把审核员要看的资料摊平。
//
// 带上 missingFields 是因为「提交时齐全」不代表「现在齐全」：玩家提交后
// 仍然可以改资料（改资料不自动降级），可能把 QQ / 截图清空。审核员一眼就能
// 看出这条待审其实已经不能通过，避免点完批准再回头找玩家补。
type PlayerVerificationView struct {
	ID                       string   `json:"id"`
	Username                 string   `json:"username"`
	Email                    string   `json:"email"`
	Nickname                 string   `json:"nickname"`
	QQ                       string   `json:"qq"`
	EAID                     string   `json:"eaId"`
	SteamID                  string   `json:"steamId"`
	RankTier                 string   `json:"rankTier"`
	RankTierLabel            string   `json:"rankTierLabel"`
	RankScreenshotURL        string   `json:"rankScreenshotUrl"`
	HistoryRankScreenshotURL string   `json:"historyRankScreenshotUrl"`
	AvatarURL                string   `json:"avatarUrl"`
	Bio                      string   `json:"bio"`
	PreferredRoles           []string `json:"preferredRoles"`
	FavoriteLegends          []string `json:"favoriteLegends"`
	OpenToTransfer           bool     `json:"openToTransfer"`
	MercenaryAvailable       bool     `json:"mercenaryAvailable"`
	VerifyStatus             string   `json:"verifyStatus"`
	VerifyNote               string   `json:"verifyNote"`
	// VerifyRequestNote 是选手提交时写给审核员的备注（波 P34 拆列）：
	// 审核队列卡片直接展示，审核员据此知道选手为什么这么填。
	VerifyRequestNote string     `json:"verifyRequestNote,omitempty"`
	VerifiedAt        *time.Time `json:"verifiedAt"`
	VerifiedBy        string     `json:"verifiedBy"`
	MissingFields     []string   `json:"missingFields"`
	// OverstatProblems：通过资料时一起通过他填的 Overstat 账号，绑不上的原因写在这里（只有审核那一次的回包带）。
	OverstatProblems []string  `json:"overstatProblems,omitempty"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

func buildPlayerVerificationView(user *model.User) *PlayerVerificationView {
	if user == nil {
		return nil
	}
	// 空切片而不是 nil：JSON 输出 []，前端直接遍历不会因为 null 崩。
	roles := append(make([]string, 0, len(user.PreferredRoles)), user.PreferredRoles...)
	legends := append(make([]string, 0, len(user.FavoriteLegends)), user.FavoriteLegends...)
	return &PlayerVerificationView{
		ID:                       user.ID,
		Username:                 user.Username,
		Email:                    user.Email,
		Nickname:                 user.Nickname,
		QQ:                       user.QQ,
		EAID:                     user.EAID,
		SteamID:                  user.SteamID,
		RankTier:                 string(user.RankTier),
		RankTierLabel:            user.RankTier.Label(),
		RankScreenshotURL:        user.RankScreenshotURL,
		HistoryRankScreenshotURL: user.HistoryRankScreenshotURL,
		AvatarURL:                user.AvatarURL,
		Bio:                      user.Bio,
		PreferredRoles:           roles,
		FavoriteLegends:          legends,
		OpenToTransfer:           user.OpenToTransfer,
		MercenaryAvailable:       user.MercenaryAvailable,
		VerifyStatus:             string(user.VerifyStatus),
		VerifyNote:               user.VerifyNote,
		VerifyRequestNote:        user.VerifyRequestNote,
		VerifiedAt:               user.VerifiedAt,
		VerifiedBy:               user.VerifiedBy,
		MissingFields:            missingPlayerVerifyFields(user),
		CreatedAt:                user.CreatedAt,
		UpdatedAt:                user.UpdatedAt,
	}
}

// SubmitPlayerVerification 玩家提交 / 重新提交选手资料审核。
//
// 写库时做三件事：
//  1. 状态置 pending；
//  2. verify_note 清空（旧的要求补充 / 驳回理由已经过期，见 playerVerifySubmitUpdates）；
//  3. 清空 verified_at / verified_by —— 重新提交意味着上一次审核结论作废，
//     留着旧时间会让队列显示成「已审核过但又在待审」的矛盾状态。
//
// note 参数保留在签名里但不再落库：这一列现在是「赛事组 → 选手」的单向通道，
// 玩家自己的说明写进同一列会覆盖掉审核员刚提的要求（见 playerVerifySubmitUpdates）。
// 仍然校验长度，是为了让「超过 300 字」继续回 400，而不是变成一个静默丢弃的入参。
func (s *Service) SubmitPlayerVerification(userID, note string) (*model.User, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("用户不存在")
		}
		return nil, err
	}
	next, err := playerVerifySubmitTarget(user.VerifyStatus)
	if err != nil {
		return nil, err
	}
	if err := validatePlayerVerifySubmission(&user); err != nil {
		return nil, err
	}
	normalized, err := normalizePlayerVerifyNote(note)
	if err != nil {
		return nil, err
	}
	updates := playerVerifySubmitUpdates(next, normalized)
	if err := s.DB.Model(&model.User{}).Where("id = ?", user.ID).Updates(updates).Error; err != nil {
		return nil, ErrFromDB(err, "提交审核失败")
	}
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

// AdminPlayerVerifications 按状态返回审核队列与同一条件下的总数。
//
// 默认顺序是「待审优先，其次最近更新」：审核员打开队列第一眼要处理的是
// pending；刚处理完的条目排在上面便于复核是否点错。
func (s *Service) AdminPlayerVerifications(status, userID, keyword string, limit, offset int) ([]*PlayerVerificationView, int64, error) {
	filter, hasFilter, err := playerVerifyStatusFilter(status)
	if err != nil {
		return nil, 0, err
	}
	limit = normalizePlayerVerifyLimit(limit)
	offset = normalizePlayerVerifyOffset(offset)

	// Count 与 Find 用同一个闭包重新起查询：GORM 的链式语句会把投影/排序
	// 挂在实例上，Count 之后复用同一个实例容易把 count(*) 带进列表查询。
	scope := func(db *gorm.DB) *gorm.DB {
		db = db.Model(&model.User{})
		if hasFilter {
			db = db.Where("verify_status = ?", string(filter))
		}
		// dossier 弹窗按用户点名单查：userId 命中就只回这一条。
		if uid := strings.TrimSpace(userID); uid != "" {
			db = db.Where("id = ?", uid)
		}
		// 波 P103.1：服务端关键词搜索。此前审核队列只有「搜索本页」——本地过滤
		// 只能筛当前 50 条，队长在别的页就「找不到」；口径同 AdminUsers 三字段
		// （username/email/ea_id）+ 审核面板自己的昵称/QQ 两字段。
		if kw := strings.TrimSpace(keyword); kw != "" {
			like := "%" + strings.ToLower(kw) + "%"
			db = db.Where(
				"LOWER(username) LIKE ? OR LOWER(email) LIKE ? OR LOWER(ea_id) LIKE ? OR LOWER(nickname) LIKE ? OR LOWER(qq) LIKE ?",
				like, like, like, like, like,
			)
		}
		return db
	}

	var total int64
	if err := scope(s.DB).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	users := make([]model.User, 0, limit)
	if err := scope(s.DB).
		Order("CASE WHEN verify_status = 'pending' THEN 0 ELSE 1 END ASC, updated_at DESC").
		Limit(limit).Offset(offset).Find(&users).Error; err != nil {
		return nil, 0, err
	}
	items := make([]*PlayerVerificationView, 0, len(users))
	for i := range users {
		items = append(items, buildPlayerVerificationView(&users[i]))
	}
	return items, total, nil
}

// ReviewPlayerVerification 赛事组通过 / 驳回一名选手的资料。
//
// 两个结果都写 verified_at / verified_by：驳回也是一次「已处理」的审核，
// 记下处理人与时间，玩家追问时能直接回答「谁在什么时候看的」。
func (s *Service) ReviewPlayerVerification(actor *model.User, userID, status, note string) (*PlayerVerificationView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, BadRequest("缺少选手编号")
	}
	next, err := normalizePlayerVerifyReviewStatus(status)
	if err != nil {
		return nil, err
	}
	verifyNote, err := normalizePlayerVerifyNote(note)
	if err != nil {
		return nil, err
	}

	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("选手不存在")
		}
		return nil, err
	}

	updates := map[string]any{
		"verify_status": string(next),
		"verify_note":   verifyNote,
		"verified_at":   time.Now().UTC(),
		"verified_by":   actor.ID,
	}
	if err := s.DB.Model(&model.User{}).Where("id = ?", user.ID).Updates(updates).Error; err != nil {
		return nil, ErrFromDB(err, "更新审核状态失败")
	}

	// 审核结果发一条站内通知：静默失败，不影响审核本身（notify 内部只记日志）。
	if next == model.VerifyApproved {
		s.notify(user.ID, NotifyPlayerVerified, "选手资料审核已通过",
			"你的选手资料已通过赛事组审核，现在可以建队并报名社区赛。", "/profile")
	} else {
		reason := verifyNote
		if reason == "" {
			reason = "赛事组未填写驳回理由"
		}
		s.notify(user.ID, NotifyPlayerVerifyRejected, "选手资料审核未通过",
			"你的选手资料未通过审核："+reason+"。补全后可重新提交。", "/profile")
	}

	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}
	return buildPlayerVerificationView(&user), nil
}

// PlayerVerifyAdminInput 是 PATCH /api/admin/player-verifications/:id 的入参。
//
// 两种写法共用同一个端点：
//   - action=request_info：要求补充（status 忽略，note 必填）；
//   - 不传 action：传统的 status=approved / rejected（approve / reject）。
//
// 为什么不拆成两个端点：审核员点的是同一个弹窗里的三个按钮，
// 拆开以后「谁有权限点第三个按钮」要再配一遍，审计也要分成两条动作名。
type PlayerVerifyAdminInput struct {
	Status string
	Action string
	Note   string
}

// AdminReviewPlayerVerification 按 action 分发到「通过 / 驳回 / 要求补充」。
//
// 动作白名单（normalizePlayerVerifyAction）放在服务层：handler 只转发，
// 内部脚本直接调这个方法时也不会绕过「未知动作」的 400。
func (s *Service) AdminReviewPlayerVerification(
	actor *model.User,
	userID string,
	in PlayerVerifyAdminInput,
) (*PlayerVerificationView, error) {
	action, err := normalizePlayerVerifyAction(in.Action)
	if err != nil {
		return nil, err
	}
	if action == playerVerifyActionRequestInfo {
		return s.RequestPlayerVerificationInfo(actor, userID, in.Note)
	}
	view, err := s.ReviewPlayerVerification(actor, userID, in.Status, in.Note)
	if err == nil && view.VerifyStatus == string(model.VerifyApproved) {
		view.OverstatProblems = s.approveOverstatClaimsOf(actor, view.ID)
	}
	return view, err
}

// RequestPlayerVerificationInfo 要求选手补充资料（不通过、也不驳回）。
//
// 与 ReviewPlayerVerification 的三点差别：
//  1. 结论不变，条目留在 pending 队列里，等选手重新提交；
//  2. 不写 verified_at / verified_by —— 那不是一次审核结论；
//  3. note 必填（见 normalizePlayerVerifyRequestNote）：它就是通知正文，
//     写空的「要求补充」只会让选手把整份资料重填一遍。
//
// 选手在个人资料页读到 verify_note，补完后重新提交（POST /api/me/verify），
// 提交那一步会把 note 清掉（见 playerVerifySubmitUpdates），这条要求就此结案。
func (s *Service) RequestPlayerVerificationInfo(actor *model.User, userID, note string) (*PlayerVerificationView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, BadRequest("缺少选手编号")
	}
	content, err := normalizePlayerVerifyRequestNote(note)
	if err != nil {
		return nil, err
	}

	var user model.User
	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NotFound("选手不存在")
		}
		return nil, err
	}
	// 状态闸门在写库之前：已通过 / 已驳回的条目一律 409，
	// 再写一次 note 只会把终态的审核理由覆盖掉。
	if err := playerVerifyRequestInfoTarget(user.VerifyStatus); err != nil {
		return nil, err
	}

	updates := playerVerifyRequestInfoUpdates(content)
	if err := s.DB.Model(&model.User{}).Where("id = ?", user.ID).Updates(updates).Error; err != nil {
		return nil, ErrFromDB(err, "保存补充要求失败")
	}

	// 通知放在写库成功之后：写失败却已经发「赛事组要求你补充」，
	// 选手会跑去看资料页，那里一句要求也没有。
	s.notify(user.ID, NotifyPlayerVerifyRequest, "选手资料需要补充",
		playerVerifyRequestNotifyBody(content), "/profile")

	if err := s.DB.First(&user, "id = ?", userID).Error; err != nil {
		return nil, err
	}
	return buildPlayerVerificationView(&user), nil
}
