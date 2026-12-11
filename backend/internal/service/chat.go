package service

import (
	"errors"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/moderation"
)

// 聊天（Chat）三频道：世界 / 战队 / 赛事。
//
//	GET    /api/chat/messages                 读历史（created_at 游标分页）
//	POST   /api/chat/messages                 发消息（房间 → 权限 → 禁言 → 频率 → 重复 → 词表）
//	GET    /api/chat/state                    我能不能发言、禁言到什么时候
//	GET    /api/chat/stream                   SSE：chat.message / chat.deleted
//	DELETE /api/chat/messages/:id             作者本人或 staff 撤回
//	GET    /api/admin/chat/messages           后台消息列表（含已删除）
//	DELETE /api/admin/chat/messages/:id       后台删除
//	POST   /api/admin/chat/mutes              禁言（续期覆盖）
//	DELETE /api/admin/chat/mutes/:userId      解除禁言
//	GET    /api/admin/chat/moderation-events  屏蔽词命中留档
//	GET    /api/admin/chat/mutes              禁言名单
//
// 为什么把「解析房间」和「能不能写」拆成两个函数：
// 读权限比写权限宽（战队频道登录即可读、赛事频道登录即可读），合成一个函数后
// 每个调用点都得额外传一个 isWrite 布尔值，而布尔参数在评审里是最容易被传错的形状；
// 拆开后 ResolveRoom 只管「房间存在吗 + 规范 ID 是什么」，写权限由 chatWriteAllowed 单独判，
// ChatState 又能直接复用后者把「没资格」渲染成 canSend=false 而不是 403。

const (
	// chatBodyMin / chatBodyMax：去空白并折叠连续空白后 1–200 字符。
	// 上限取 200 是「一行半屏幕」：再长世界频道就会被一篇小作文刷掉。
	chatBodyMin = 1
	chatBodyMax = 200

	// chatListDefault / chatListMax：单次拉历史默认 50 条、最多 100 条。
	// 上限存在是为了让「?limit=100000」不至于把整张表读进内存。
	chatListDefault = 50
	chatListMax     = 100

	// chatRatePerWindow / chatRateWindow：每人每 60 秒最多 10 条。
	// 10 条/分钟相当于「每 6 秒一句」，正常对话够用，脚本刷屏会立刻撞墙。
	chatRatePerWindow = 10
	chatRateWindow    = time.Minute

	// chatDupWindow / chatDupLimit：60 秒内同一归一化文本第 3 次起拦截。
	// 取 3 而不是 2：手滑重发、网络重试各一次是真实存在的，第 3 次才算刷屏。
	chatDupWindow = 60 * time.Second
	chatDupLimit  = 3

	// chatSnippetMax：被拦下的发言只留 60 字片段。
	// 命中屏蔽词的内容本身往往就是违规文本，留档只为复盘「为什么拦」，不必在库里再抄一遍。
	chatSnippetMax = 60

	// chatMuteMinMinutes / chatMuteMaxMinutes：禁言 1 分钟 – 7 天（10080 分钟）。
	// 上限 7 天是因为「永久禁言」这种不可逆惩罚更适合走封号流程，而不是一个到期时间字段。
	chatMuteMinMinutes = 1
	chatMuteMaxMinutes = 10080

	// chatMuteReasonMax 与 model.ChatMute.Reason 的 size:200 对齐。
	chatMuteReasonMax = 200

	// 后台列表分页。
	chatAdminLimitDefault  = 50
	chatAdminLimitMax      = 200
	chatModerationLimitDef = 50
	chatModerationLimitMax = 200
	chatMuteListLimit      = 200

	// chatLimiterMaxUsers 是进程内限流表的人数上限：超过就先清一遍过期条目。
	// 不清的后果是「每个发过言的人」都永久留一份切片，跑几个月就是几十兆的垃圾。
	chatLimiterMaxUsers = 20000

	// chatCursorMillisThreshold 用来区分 unix 秒与 unix 毫秒：1e11 秒≈公元 5138 年，
	// 任何大于它的整数只可能是毫秒。
	chatCursorMillisThreshold = 100_000_000_000
)

// chatEventKeyPrefix 是 Hub 的话题前缀。
//
// Hub 本来就是「任意字符串 key → 订阅者」的广播总线（见 internal/events），
// 赛事实时流把赛事 ID 当 key；聊天复用同一份实现，加前缀只为避免与赛事 ID 撞车。
const chatEventKeyPrefix = "chat:"

// 聊天事件名，与 httpapi 的 SSE 写出保持一致。
const (
	chatEventMessage = "chat.message"
	chatEventDeleted = "chat.deleted"
)

// chatZone 是「禁言到什么时候」这类用户可见时间的展示时区。
//
// 服务端容器一般跑 UTC，直接按 UTC 格式化会让用户看到一个晚 8 小时的时刻；
// 社区用户全在华语区，固定东八区比依赖容器 TZ 更可靠。
var chatZone = time.FixedZone("CST", 8*60*60)

// chatLimits 是进程级的发言限流器。
//
// 为什么放内存而不是 Redis：限流是「防刷」不是「记账」，进程重启清零不会让任何数据出错；
// 反过来每条消息都多打一次 Redis，会让聊天比赛事录分还重。多实例部署时每人配额会翻倍，
// 这在社区赛规模下可以接受（真要精确就得整体换实现，不是这个文件能顺手解决的）。
var chatLimits = newChatLimiter(time.Now)

// ChatUserBrief 是消息里携带的发言者信息：只给展示需要的字段，绝不带邮箱等隐私。
type ChatUserBrief struct {
	ID            string `json:"id"`
	Username      string `json:"username"`
	AvatarURL     string `json:"avatarUrl"`
	RankTier      string `json:"rankTier"`
	RankTierLabel string `json:"rankTierLabel"`
}

// ChatMessageView 是一条聊天消息的对外结构。
type ChatMessageView struct {
	ID        string             `json:"id"`
	RoomType  model.ChatRoomType `json:"roomType"`
	RoomID    string             `json:"roomId"`
	UserID    string             `json:"userId"`
	Body      string             `json:"body"`
	CreatedAt time.Time          `json:"createdAt"`
	User      *ChatUserBrief     `json:"user,omitempty"`
}

// ChatDeletedPayload 是 chat.deleted 事件的数据体：客户端据此把消息从列表里摘掉。
type ChatDeletedPayload struct {
	ID        string             `json:"id"`
	RoomType  model.ChatRoomType `json:"roomType"`
	RoomID    string             `json:"roomId"`
	DeletedBy string             `json:"deletedBy"`
}

// AdminChatMessageView 是后台消息列表的一行：比用户视图多出「谁删的、什么时候删的」。
// 作者信息仍然是嵌套的 user 对象，与聊天气泡同构 —— 后台表格直接复用同一套渲染分支。
type AdminChatMessageView struct {
	ID        string             `json:"id"`
	RoomType  model.ChatRoomType `json:"roomType"`
	RoomID    string             `json:"roomId"`
	UserID    string             `json:"userId"`
	Body      string             `json:"body"`
	CreatedAt time.Time          `json:"createdAt"`
	Deleted   bool               `json:"deleted"`
	DeletedAt *time.Time         `json:"deletedAt,omitempty"`
	DeletedBy string             `json:"deletedBy,omitempty"`
	User      *ChatUserBrief     `json:"user,omitempty"`
}

// ChatMuteView 是禁言名单的一行；active 由 expiresAt 与当前时间比出来（过期行也保留展示）。
type ChatMuteView struct {
	ID        string         `json:"id"`
	UserID    string         `json:"userId"`
	Reason    string         `json:"reason"`
	CreatedBy string         `json:"createdBy"`
	CreatedAt time.Time      `json:"createdAt"`
	ExpiresAt time.Time      `json:"expiresAt"`
	Active    bool           `json:"active"`
	User      *ChatUserBrief `json:"user,omitempty"`
}

// ChatModerationEventView 是被拦下的发言留档。
type ChatModerationEventView struct {
	ID            string             `json:"id"`
	UserID        string             `json:"userId"`
	RoomType      model.ChatRoomType `json:"roomType"`
	RoomID        string             `json:"roomId"`
	Category      string             `json:"category"`
	CategoryLabel string             `json:"categoryLabel"`
	Snippet       string             `json:"snippet"`
	CreatedAt     time.Time          `json:"createdAt"`
	User          *ChatUserBrief     `json:"user,omitempty"`
}

// ChatChannelKey 是某个聊天房间在 Hub 上的话题 key。
//
// 导出是因为 httpapi 的 SSE 要订阅同一个 key：两边各拼一次字符串，
// 迟早会在某个分隔符上拼错，然后表现为「消息发出去了、对面永远收不到」。
func ChatChannelKey(room model.ChatRoomType, roomID string) string {
	return chatEventKeyPrefix + string(room) + ":" + roomID
}

// normalizeChatRoomType 把入参归一到三个频道之一。
//
// 前端路由参数中英混着来（global / world / 世界 / 空），一律认；空值按世界频道处理：
// 「没指定房间」最自然的默认值就是全站大厅，报错只会让首屏白屏。
func normalizeChatRoomType(raw string) (model.ChatRoomType, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "global", "world", "worlds", "public", "大厅", "世界", "世界频道":
		return model.RoomGlobal, nil
	case "team", "teams", "战队", "战队频道":
		return model.RoomTeam, nil
	case "tournament", "tournaments", "event", "赛事", "赛事频道":
		return model.RoomTournament, nil
	default:
		return "", BadRequest("未知的聊天频道：%s", strings.TrimSpace(raw))
	}
}

// ResolveRoom 把「频道类型 + 频道 ID」归一成数据库真正使用的房间标识，并完成「可读」校验。
//
// 三个频道的规则有意不同：
//   - 世界：RoomID 一律改写成 model.GlobalRoomID，调用方传什么都不认 ——
//     否则随便传一个 UUID 就能开出一个「没人的大厅」，消息永久沉底还查不到；
//   - 战队：登录即可读（队员想翻队内历史不该被额外门槛挡住），写权限另行判定；
//   - 赛事：登录即可读，写权限见 chatWriteAllowed。
//
// 返回的 roomID 是规范值：调用方必须用它落库 / 查询 / 广播，不能再拿入参去用。
func (s *Service) ResolveRoom(actor *model.User, roomType string, roomID string) (model.ChatRoomType, string, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return "", "", Unauthorized("请先登录")
	}
	room, err := normalizeChatRoomType(roomType)
	if err != nil {
		return "", "", err
	}
	switch room {
	case model.RoomGlobal:
		return room, model.GlobalRoomID, nil
	case model.RoomTeam:
		teamID, err := s.chatTeamRoomID(actor, roomID)
		if err != nil {
			return "", "", err
		}
		return room, teamID, nil
	default: // model.RoomTournament：normalizeChatRoomType 已经保证只剩这一种
		tournament, err := s.chatTournamentRoom(roomID)
		if err != nil {
			return "", "", err
		}
		return room, tournament.ID, nil
	}
}

// chatTeamRoomID 校验战队频道 ID 并返回规范值。
//
// 省略 roomId 时自动取「我所在的战队」：前端从世界频道切到战队频道时，
// 不该为了拿一个房间号先多打一次 /api/teams/mine（多一次请求就多一次首屏等待）。
//
// 用 id::text 比较而不是 id = ?：room_id 是 uuid 列，前端传个非 UUID 字符串时
// Postgres 会直接抛 invalid input syntax，那是一个 500 而不是「战队不存在」。
func (s *Service) chatTeamRoomID(actor *model.User, raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		team, err := s.userTeamOf(actor.ID)
		if err != nil {
			return "", err
		}
		if team == nil {
			return "", NotFound("你还没有加入战队")
		}
		return team.ID, nil
	}
	var team model.Team
	err := s.DB.Select("id").Where("id::text = ?", id).Take(&team).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", NotFound("战队不存在")
	}
	if err != nil {
		return "", err
	}
	return team.ID, nil
}

// chatTournamentRoom 复用 loadTournament：赛事频道既认 UUID 也认 slug，
// 与赛事详情页的 URL 保持一致，用户从详情页跳进频道时不用再做一次 ID 转换。
func (s *Service) chatTournamentRoom(raw string) (*model.Tournament, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		return nil, BadRequest("缺少赛事标识")
	}
	return s.loadTournament(id)
}

// chatWriteAllowed 判定「这个人在这个房间能不能发言」。
//
// 返回 (false, nil) 表示「没资格但不算错误」：ChatState 需要把这种情况渲染成 canSend=false，
// 只有 DB 故障之类的真错误才返回 error。
func (s *Service) chatWriteAllowed(actor *model.User, room model.ChatRoomType, roomID string) (bool, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return false, nil
	}
	switch room {
	case model.RoomGlobal:
		return true, nil
	case model.RoomTeam:
		var count int64
		if err := s.DB.Model(&model.TeamMember{}).
			Where("team_id = ? AND user_id = ?", roomID, actor.ID).
			Count(&count).Error; err != nil {
			return false, err
		}
		return count > 0, nil
	case model.RoomTournament:
		return s.tournamentChatWriteAllowed(actor, roomID)
	default:
		return false, nil
	}
}

// tournamentChatWriteAllowed：赛事频道的发言人是「报名成员 / 观战者 / staff / 主办人」。
//
// 报名成员按 registrations × team_members 判定，并排除 withdrawn / disqualified：
// 退赛与被取消资格的队伍如果还能在频道里讲话，就等于给了「骚扰对手」的免费通道。
// 观战者只认 approved：被拒 / 已撤回的申请不该带发言权。
func (s *Service) tournamentChatWriteAllowed(actor *model.User, tournamentID string) (bool, error) {
	if IsStaff(actor) {
		return true, nil
	}
	var tournament model.Tournament
	err := s.DB.Select("id", "created_by").
		Where("id::text = ?", tournamentID).
		Take(&tournament).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, NotFound("赛事不存在")
	}
	if err != nil {
		return false, err
	}
	// 主办人（created_by）与 staff 同级放行：社区赛主播要能在自己频道里喊话。
	if tournament.CreatedBy != "" && tournament.CreatedBy == actor.ID {
		return true, nil
	}

	var participants int64
	if err := s.DB.Table("registrations").
		Joins("JOIN team_members ON team_members.team_id = registrations.team_id").
		Where("registrations.tournament_id = ? AND team_members.user_id = ?", tournament.ID, actor.ID).
		Where("registrations.status IN ?", []model.RegistrationStatus{
			model.RegPending, model.RegConfirmed, model.RegWaitlist,
		}).
		Count(&participants).Error; err != nil {
		return false, err
	}
	if participants > 0 {
		return true, nil
	}

	var spectators int64
	if err := s.DB.Model(&model.SpectatorApplication{}).
		Where("tournament_id = ? AND user_id = ? AND status = ?", tournament.ID, actor.ID, model.SpectatorApproved).
		Count(&spectators).Error; err != nil {
		return false, err
	}
	return spectators > 0, nil
}

// authorizeRoomWrite 把 chatWriteAllowed 的 false 翻成 403，并按房间给不同文案。
func (s *Service) authorizeRoomWrite(actor *model.User, room model.ChatRoomType, roomID string) error {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return Unauthorized("请先登录")
	}
	allowed, err := s.chatWriteAllowed(actor, room, roomID)
	if err != nil {
		return err
	}
	if allowed {
		return nil
	}
	if room == model.RoomTeam {
		return Forbidden("只有战队成员可以在战队频道发言")
	}
	return Forbidden("只有报名成员、观战者或主办方可以在赛事频道发言")
}

// SendChatMessage 是发言的唯一入口，七道闸按「便宜的先判」排序：
// body 校验（纯内存）→ 房间解析（1 次查询）→ 写权限（0–2 次查询）→
// 禁言 → 频率/重复（纯内存）→ 词表（纯内存）→ 落库 → 广播。
//
// 顺序有意义：把纯内存的判定放在查库之后，能让「内容违规」的请求只付一次房间查询的代价；
// 而把禁言放在权限之后，是因为「已经被禁言的人」连 429 都不该拿到 —— 403 更准确。
func (s *Service) SendChatMessage(actor *model.User, roomType, roomID, body string) (*ChatMessageView, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	text, err := validateChatBody(body)
	if err != nil {
		return nil, err
	}
	room, canonicalID, err := s.ResolveRoom(actor, roomType, roomID)
	if err != nil {
		return nil, err
	}
	if err := s.authorizeRoomWrite(actor, room, canonicalID); err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	if err := s.requireChatNotMuted(actor.ID, now); err != nil {
		return nil, err
	}
	// 限流与重复检测放在词表之前：疯狂发同一句被拦内容同样是刷屏，
	// 先挡住能少打一次词表，也避免「拦下 → 再试 → 再拦」的日志噪音。
	if err := chatLimits.check(actor.ID, normalizeChatText(text)); err != nil {
		return nil, err
	}

	// 净化走 CheckWithCustom：静态词表先判，未命中再叠加后台维护的动态词库。
	// 词库读不到时按「只过了静态词表」放行：一次数据库抖动不该让全站不能发言，
	// 而静态基线始终生效，代价只是那一小段窗口里漏拦几条运营补的词。
	verdict, checkErr := s.CheckWithCustom(text)
	if checkErr != nil {
		log.Printf("chat: load custom blocklist: %v", checkErr)
	}
	if verdict.Blocked {
		// 命中词写进留档的 matched 列（后台据此统计「该补哪些词」），
		// 日志里仍然只记数量：日志是给运维扫的，把违规原文抄进去只会让它变成
		// 第二份没人管的词库；要复盘命中详情就看后台的拦截记录。
		s.recordChatModerationEvent(actor, room, canonicalID, verdict.Category,
			strings.Join(verdict.Matched, ","), text, now)
		log.Printf("chat: blocked user=%s room=%s category=%s matched=%d",
			actor.ID, ChatChannelKey(room, canonicalID), verdict.Category, len(verdict.Matched))
		return nil, E(http.StatusBadRequest, "chat_blocked", "内容包含%s，已被拦截", chatCategoryLabel(string(verdict.Category)))
	}

	msg := &model.ChatMessage{
		ID:        uuid.NewString(),
		RoomType:  room,
		RoomID:    canonicalID,
		UserID:    actor.ID,
		Body:      text,
		CreatedAt: now,
	}
	// Omit("deleted_by")：列是 uuid，零值空串会被 Postgres 判成非法 uuid（22P02）。
	// 未删除的消息本来就不该写这一列，交给数据库保持 NULL。
	if err := s.DB.Omit("deleted_by").Create(msg).Error; err != nil {
		return nil, ErrFromDB(err, "发送消息失败")
	}

	// 直接挂上 actor：消息刚由这个人发出，没必要再回表 Preload 一次。
	msg.User = actor
	view := chatMessageView(msg)
	s.publish(ChatChannelKey(room, canonicalID), chatEventMessage, view)

	// @提及通知排在广播之后：此刻消息已经落库、已经推给房间里的所有人，
	// 通知是纯旁路能力 —— 它慢一点、错一点，都不该改变「这句话发没发出去」这个结果，
	// 所以 notifyChatMentions 内部吞掉所有错误，这里也没有 err 可以返回。
	s.notifyChatMentions(actor, room, canonicalID, text)
	return view, nil
}

// ListChatMessages 按 created_at 倒序取一页历史；before 为零值时取最新一页。
//
// 软删除要手动过滤：model.ChatMessage.DeletedAt 是 *time.Time 而不是 gorm.DeletedAt，
// GORM 不会自动帮你加 deleted_at IS NULL，漏了就变成「撤回的消息还在别人列表里」。
func (s *Service) ListChatMessages(actor *model.User, roomType, roomID string, before time.Time, limit int) ([]*ChatMessageView, error) {
	room, canonicalID, err := s.ResolveRoom(actor, roomType, roomID)
	if err != nil {
		return nil, err
	}

	query := s.DB.Model(&model.ChatMessage{}).
		Where("room_type = ? AND room_id = ? AND deleted_at IS NULL", room, canonicalID)
	if !before.IsZero() {
		query = query.Where("created_at < ?", before.UTC())
	}

	var rows []model.ChatMessage
	if err := query.Preload("User").
		Order("created_at DESC, id DESC").
		Limit(normalizeChatLimit(limit)).
		Find(&rows).Error; err != nil {
		return nil, err
	}

	out := make([]*ChatMessageView, 0, len(rows))
	for i := range rows {
		out = append(out, chatMessageView(&rows[i]))
	}
	return out, nil
}

// DeleteChatMessage 撤回消息：作者本人或 staff。
//
// 已删除的消息直接返回成功（幂等）：前端可能因为重试、或两条 SSE 事件先后到达而调两次，
// 第二次回 404 只会让界面弹一个没有意义的错误。
func (s *Service) DeleteChatMessage(actor *model.User, messageID string) error {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return Unauthorized("请先登录")
	}
	return s.deleteChatMessage(actor, messageID, false)
}

// AdminDeleteChatMessage 是后台删除：跳过作者校验，但必须过 staff 守卫。
func (s *Service) AdminDeleteChatMessage(actor *model.User, messageID string) error {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return err
	}
	return s.deleteChatMessage(actor, messageID, true)
}

// deleteChatMessage 是两种删除的公共实现：软删除 + 广播 chat.deleted。
//
// 保留行而不是物理删除：审计需要知道「谁在什么时候删了谁的话」，
// 物理删除会让被删消息在后台当场消失，治理过程就无从复盘了。
func (s *Service) deleteChatMessage(actor *model.User, messageID string, allowAny bool) error {
	id := strings.TrimSpace(messageID)
	if id == "" {
		return BadRequest("缺少消息标识")
	}

	var msg model.ChatMessage
	err := s.DB.Where("id::text = ?", id).Take(&msg).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("消息不存在")
	}
	if err != nil {
		return err
	}
	if msg.DeletedAt != nil {
		return nil
	}
	if !allowAny && msg.UserID != actor.ID && !IsStaff(actor) {
		return Forbidden("只能撤回自己的发言")
	}

	now := time.Now().UTC()
	res := s.DB.Model(&model.ChatMessage{}).
		Where("id = ? AND deleted_at IS NULL", msg.ID).
		Updates(map[string]any{"deleted_at": now, "deleted_by": actor.ID})
	if res.Error != nil {
		return ErrFromDB(res.Error, "撤回消息失败")
	}
	s.publish(ChatChannelKey(msg.RoomType, msg.RoomID), chatEventDeleted, ChatDeletedPayload{
		ID:        msg.ID,
		RoomType:  msg.RoomType,
		RoomID:    msg.RoomID,
		DeletedBy: actor.ID,
	})
	return nil
}

// ChatState 返回「是否被禁言 / 禁言到什么时候 / 现在能不能发言」。
//
// 参数顺序与返回值的语义见 httpapi：canSend 同时要求「有资格」与「没被禁言」，
// 前端据此决定是置灰输入框还是显示禁言倒计时。
func (s *Service) ChatState(actor *model.User, roomType, roomID string) (bool, *time.Time, bool, error) {
	room, canonicalID, err := s.ResolveRoom(actor, roomType, roomID)
	if err != nil {
		return false, nil, false, err
	}
	now := time.Now().UTC()
	until, err := s.chatMuteUntil(actor.ID, now)
	if err != nil {
		return false, nil, false, err
	}
	allowed, err := s.chatWriteAllowed(actor, room, canonicalID)
	if err != nil {
		return false, nil, false, err
	}
	return until != nil, until, allowed && until == nil, nil
}

// chatMuteUntil 返回禁言到期时间；没记录或已过期都返回 nil。
//
// 过期行不删：后台禁言名单要能看出「谁曾经被禁言、理由是啥」，
// 清理过期行是另一个后台任务的事，不该混在「能不能发言」的热路径上。
func (s *Service) chatMuteUntil(userID string, now time.Time) (*time.Time, error) {
	if strings.TrimSpace(userID) == "" {
		return nil, nil
	}
	var mute model.ChatMute
	err := s.DB.Where("user_id = ?", userID).Take(&mute).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !now.Before(mute.ExpiresAt) {
		return nil, nil
	}
	expires := mute.ExpiresAt
	return &expires, nil
}

// requireChatNotMuted 把「还在禁言期」翻成 403，并在文案里带上到期时间。
func (s *Service) requireChatNotMuted(userID string, now time.Time) error {
	until, err := s.chatMuteUntil(userID, now)
	if err != nil {
		return err
	}
	if until == nil {
		return nil
	}
	return E(http.StatusForbidden, "chat_muted", "你已被禁言至 %s", formatChatInstant(*until))
}

// recordChatModerationEvent 把被拦下的发言写成留档。
//
// 留档是旁路能力：写失败只记日志。发言已经被正确拦下了，
// 这里再抛错只会把「一次成功的拦截」变成 500，反而让用户以为服务坏了。
//
// Snippet 存原文前 60 字片段（后台复盘用），matched 是命中的词（逗号分隔，最多 3 个），
// 后台的「补词建议」全靠它统计。两者都不回显给发送者：回显命中词等于把词库白送出去。
func (s *Service) recordChatModerationEvent(actor *model.User, room model.ChatRoomType, roomID string, category moderation.Category, matched, text string, now time.Time) {
	event := &model.ChatModerationEvent{
		ID:       uuid.NewString(),
		UserID:   actor.ID,
		RoomType: room,
		RoomID:   roomID,
		Category: clipRunes(string(category), 24),
		Snippet:  clipRunes(text, chatSnippetMax),
		// 截断到与列宽一致（size:120）：超长会让 Postgres 直接拒绝这条留档。
		Matched:   clipRunes(matched, chatMatchedMax),
		CreatedAt: now,
	}
	if err := s.DB.Create(event).Error; err != nil {
		log.Printf("chat: record moderation event for %s: %v", actor.ID, err)
	}
}

// ---------------------------------------------------------------------------
// 后台治理
// ---------------------------------------------------------------------------

// AdminChatMessages 返回后台消息列表（含已删除），q 模糊匹配正文。
//
// 分两步各建一次查询而不是复用同一个 *gorm.DB：GORM 的 Count 会改写语句的
// Select/Order，复用它去 Find 很容易得到「总数对、列表错」的结果。
func (s *Service) AdminChatMessages(roomType, q string, limit, offset int) ([]*AdminChatMessageView, int64, error) {
	filter := strings.TrimSpace(roomType)
	room := model.ChatRoomType("")
	if filter != "" && !strings.EqualFold(filter, "all") {
		normalized, err := normalizeChatRoomType(filter)
		if err != nil {
			return nil, 0, err
		}
		room = normalized
	}
	keyword := strings.TrimSpace(q)

	build := func() *gorm.DB {
		query := s.DB.Model(&model.ChatMessage{})
		if room != "" {
			query = query.Where("room_type = ?", room)
		}
		if keyword != "" {
			query = query.Where("LOWER(body) LIKE ?", "%"+strings.ToLower(keyword)+"%")
		}
		return query
	}

	var total int64
	if err := build().Count(&total).Error; err != nil {
		return nil, 0, err
	}

	var rows []model.ChatMessage
	if err := build().Preload("User").
		Order("created_at DESC, id DESC").
		Limit(normalizeChatAdminLimit(limit)).
		Offset(normalizeChatOffset(offset)).
		Find(&rows).Error; err != nil {
		return nil, 0, err
	}

	out := make([]*AdminChatMessageView, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		item := &AdminChatMessageView{
			ID:        row.ID,
			RoomType:  row.RoomType,
			RoomID:    row.RoomID,
			UserID:    row.UserID,
			Body:      row.Body,
			CreatedAt: row.CreatedAt,
			Deleted:   row.DeletedAt != nil,
			DeletedAt: row.DeletedAt,
			DeletedBy: row.DeletedBy,
			User:      chatUserBrief(row.User),
		}
		out = append(out, item)
	}
	return out, total, nil
}

// AdminMuteUser 禁言/续期：1–10080 分钟，同一人再次禁言时覆盖原记录。
//
// 为什么必须覆盖（OnConflict）而不是「先查再插」：chat_mutes 上 user_id 是唯一索引，
// 「先禁 1 小时、再禁 7 天」如果直接 INSERT 会撞唯一约束变成 500；
// 先查再插则在两个管理员同时操作时会互相插队。
func (s *Service) AdminMuteUser(actor *model.User, userID string, minutes int, reason string) (*ChatMuteView, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	target := strings.TrimSpace(userID)
	if target == "" {
		return nil, BadRequest("缺少用户标识")
	}
	if minutes < chatMuteMinMinutes || minutes > chatMuteMaxMinutes {
		return nil, BadRequest("禁言时长需为 %d–%d 分钟", chatMuteMinMinutes, chatMuteMaxMinutes)
	}

	var user model.User
	err := s.DB.Select("id", "username", "avatar_url").
		Where("id::text = ?", target).
		Take(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("用户不存在")
	}
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	mute := &model.ChatMute{
		ID:        uuid.NewString(),
		UserID:    user.ID,
		Reason:    clipRunes(strings.TrimSpace(reason), chatMuteReasonMax),
		CreatedBy: actor.ID,
		ExpiresAt: now.Add(time.Duration(minutes) * time.Minute),
		CreatedAt: now,
	}
	if err := s.DB.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "user_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"reason", "created_by", "expires_at", "created_at"}),
	}).Create(mute).Error; err != nil {
		return nil, ErrFromDB(err, "禁言失败")
	}

	// 覆盖写入时数据库保留的是老行的 id，回读一次才能返回真正生效的那条记录。
	var saved model.ChatMute
	if err := s.DB.Where("user_id = ?", user.ID).Take(&saved).Error; err != nil {
		return nil, err
	}

	// 判罚总账：禁言是一次对用户的处罚，记进统一时间线，后台才能回答
	// 「这个人被处理过几次」。用 saved.Reason（可能被列宽截断）而不是入参，
	// 保证账本里的原因和禁言名单里看到的是同一句话。
	// 失败只记日志，禁言本身不回滚。
	_ = s.recordPenalty(actor, PenaltyInput{
		Type:   model.PenaltyChatMute,
		UserID: user.ID,
		Reason: saved.Reason,
	})

	return &ChatMuteView{
		ID:        saved.ID,
		UserID:    user.ID,
		Reason:    saved.Reason,
		CreatedBy: saved.CreatedBy,
		CreatedAt: saved.CreatedAt,
		ExpiresAt: saved.ExpiresAt,
		Active:    now.Before(saved.ExpiresAt),
		User:      chatUserBrief(&user),
	}, nil
}

// AdminUnmuteUser 解除禁言；没有记录也算成功（后台连点两次不该报错）。
func (s *Service) AdminUnmuteUser(actor *model.User, userID string) error {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return err
	}
	target := strings.TrimSpace(userID)
	if target == "" {
		return BadRequest("缺少用户标识")
	}
	// user_id::text：前端传的 userId 可能是脏数据，直接 user_id = ? 会让 Postgres 抛
	// invalid input syntax（500），而我们真正想表达的是「这个人没有禁言记录」。
	res := s.DB.Where("user_id::text = ?", target).Delete(&model.ChatMute{})
	if res.Error != nil {
		return ErrFromDB(res.Error, "解除禁言失败")
	}
	return nil
}

// AdminChatModerationEvents 返回最近被拦下的发言留档（默认 50 条，最多 200）。
func (s *Service) AdminChatModerationEvents(limit int) ([]*ChatModerationEventView, error) {
	var rows []model.ChatModerationEvent
	if err := s.DB.Preload("User").
		Order("created_at DESC, id DESC").
		Limit(normalizeChatModerationLimit(limit)).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]*ChatModerationEventView, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		item := &ChatModerationEventView{
			ID:            row.ID,
			UserID:        row.UserID,
			RoomType:      row.RoomType,
			RoomID:        row.RoomID,
			Category:      row.Category,
			CategoryLabel: chatCategoryLabel(row.Category),
			Snippet:       row.Snippet,
			CreatedAt:     row.CreatedAt,
			User:          chatUserBrief(row.User),
		}
		out = append(out, item)
	}
	return out, nil
}

// AdminChatMutes 返回禁言名单，未到期的排在前面。
func (s *Service) AdminChatMutes() ([]*ChatMuteView, error) {
	var rows []model.ChatMute
	if err := s.DB.Preload("User").
		Order("expires_at DESC").
		Limit(chatMuteListLimit).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	out := make([]*ChatMuteView, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		item := &ChatMuteView{
			ID:        row.ID,
			UserID:    row.UserID,
			Reason:    row.Reason,
			CreatedBy: row.CreatedBy,
			CreatedAt: row.CreatedAt,
			ExpiresAt: row.ExpiresAt,
			Active:    now.Before(row.ExpiresAt),
			User:      chatUserBrief(row.User),
		}
		out = append(out, item)
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// 纯函数与进程内限流器（全部由 chat_test.go 直接覆盖，不依赖数据库）
// ---------------------------------------------------------------------------

// chatMessageView 把模型转成对外结构；User 为 nil 时只给 ID，不 panic。
func chatMessageView(msg *model.ChatMessage) *ChatMessageView {
	if msg == nil {
		return nil
	}
	return &ChatMessageView{
		ID:        msg.ID,
		RoomType:  msg.RoomType,
		RoomID:    msg.RoomID,
		UserID:    msg.UserID,
		Body:      msg.Body,
		CreatedAt: msg.CreatedAt,
		User:      chatUserBrief(msg.User),
	}
}

// chatUserBrief 把用户模型压成聊天展示需要的公开字段。
//
// 三处使用（消息 / 后台消息 / 禁言名单）都用同一个形状，
// 前端只要实现一次「聊天气泡头像 + 昵称」的渲染。
func chatUserBrief(user *model.User) *ChatUserBrief {
	if user == nil {
		return nil
	}
	return &ChatUserBrief{
		ID:            user.ID,
		Username:      user.Username,
		AvatarURL:     user.AvatarURL,
		RankTier:      string(user.RankTier),
		RankTierLabel: user.RankTier.Label(),
	}
}

// validateChatBody 校验并规范化发言正文：去首尾空白、折叠内部连续空白，然后要求 1–200 字。
//
// 折叠空白是必要的：300 个换行在「字符数」上完全合法，但它会把别人的屏幕顶掉一整屏，
// 这是最省事的刷屏手法，必须在入库前就压掉。
func validateChatBody(raw string) (string, error) {
	text := strings.Join(strings.Fields(strings.TrimSpace(raw)), " ")
	length := len([]rune(text))
	if length < chatBodyMin {
		return "", BadRequest("发言内容不能为空")
	}
	if length > chatBodyMax {
		return "", BadRequest("发言最多 %d 个字符", chatBodyMax)
	}
	return text, nil
}

// normalizeChatText 是重复检测用的归一化：忽略大小写、空白与标点。
//
// 「!!!!」「!!!!」（标点防绕过）与「不 要 刷 屏」「不要刷屏」都应该算同一句。
// 只做字符级归并、不做同义词或拼音展开：再往上就是语义判重，误伤成本远高于收益。
func normalizeChatText(text string) string {
	var b strings.Builder
	b.Grow(len(text))
	for _, r := range text {
		if unicode.IsSpace(r) || unicode.IsPunct(r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

// ParseChatCursor 解析 before 游标；空串返回零值（取最新一页）。
//
// 支持三种写法：RFC3339Nano（前端把 createdAt 原样回传）、unix 毫秒、unix 秒。
// 其它格式返回 400 而不是静默忽略 —— 静默忽略会让「翻页」退化成「永远是第一页」，
// 用户只会看到同一条消息反复出现，还以为是服务端卡了。
func ParseChatCursor(raw string) (time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return time.Time{}, nil
	}
	if parsed, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return parsed.UTC(), nil
	}
	if value, err := strconv.ParseInt(trimmed, 10, 64); err == nil {
		if value > chatCursorMillisThreshold {
			return time.UnixMilli(value).UTC(), nil
		}
		return time.Unix(value, 0).UTC(), nil
	}
	return time.Time{}, BadRequest("before 游标格式不正确")
}

// formatChatInstant 是禁言到期时间的中文展示（东八区、精确到分钟）。
func formatChatInstant(t time.Time) string {
	return t.In(chatZone).Format("2006-01-02 15:04")
}

// chatCategoryLabel 是屏蔽词分类的中文名。
//
// 单独包一层而不是各处直接调 moderation.Label：分类表将来加值时，
// 文案兜底的改动只会落在这一个地方；后台列表拿到的是库里的 string，
// 也在这里统一转成 moderation.Category。兜底用「敏感词」而不是「违规内容」，
// 是因为它会嵌进「内容包含%s，已被拦截」，填「违规内容」会读成一句病句。
func chatCategoryLabel(category string) string {
	if label := strings.TrimSpace(moderation.Label(moderation.Category(category))); label != "" {
		return label
	}
	return "敏感词"
}

func normalizeChatLimit(limit int) int {
	if limit <= 0 {
		return chatListDefault
	}
	if limit > chatListMax {
		return chatListMax
	}
	return limit
}

func normalizeChatAdminLimit(limit int) int {
	if limit <= 0 {
		return chatAdminLimitDefault
	}
	if limit > chatAdminLimitMax {
		return chatAdminLimitMax
	}
	return limit
}

func normalizeChatModerationLimit(limit int) int {
	if limit <= 0 {
		return chatModerationLimitDef
	}
	if limit > chatModerationLimitMax {
		return chatModerationLimitMax
	}
	return limit
}

func normalizeChatOffset(offset int) int {
	if offset < 0 {
		return 0
	}
	return offset
}

// chatDupEntry 是重复检测窗口里的一条记录：什么时候发的、归一化后是什么。
type chatDupEntry struct {
	at   time.Time
	text string
}

// chatLimiter 是「发言频率 + 重复刷屏」的进程内滑动窗口。
//
// now 是注入的时钟：单测要把窗口推到 60 秒之后，靠 time.Sleep 既慢又不稳；
// 注入一个自增假时钟，限流行为就变成几行断言。
type chatLimiter struct {
	mu        sync.Mutex
	now       func() time.Time
	perWindow int
	window    time.Duration
	dupWindow time.Duration
	dupLimit  int
	hits      map[string][]time.Time
	dups      map[string][]chatDupEntry
}

// newChatLimiter 构造限流器；now 传 nil 时回落到 time.Now。
func newChatLimiter(now func() time.Time) *chatLimiter {
	if now == nil {
		now = time.Now
	}
	return &chatLimiter{
		now:       now,
		perWindow: chatRatePerWindow,
		window:    chatRateWindow,
		dupWindow: chatDupWindow,
		dupLimit:  chatDupLimit,
		hits:      map[string][]time.Time{},
		dups:      map[string][]chatDupEntry{},
	}
}

// check 判定这次发言是否放行；放行时把本次同时记进「频率」窗口。
//
// text 必须是已经过 normalizeChatText 的文本（调用方负责）：限流器只管计数，
// 归一化规则单独一个函数，才好在「加个新规则」时不碰限流逻辑。
//
// 两个细节：
//  1. 被拦下的重复尝试仍然写进 dups 表。否则用户可以「发两遍 → 被拦 → 再发」，
//     窗口里的计数永远停在 2，重复检测就形同虚设；
//  2. 被拦下的频率尝试不写 hits —— 一次误触不该把配额越扣越多。
func (l *chatLimiter) check(userID, text string) error {
	if l == nil || strings.TrimSpace(userID) == "" {
		return nil
	}
	now := l.now()

	l.mu.Lock()
	defer l.mu.Unlock()

	// 人数涨到阈值就先清理过期条目，避免「发过言的人」永久占内存。
	if len(l.hits) > chatLimiterMaxUsers {
		l.pruneLocked(now)
	}

	windowStart := now.Add(-l.window)
	kept := make([]time.Time, 0, len(l.hits[userID])+1)
	for _, at := range l.hits[userID] {
		if at.After(windowStart) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= l.perWindow {
		l.hits[userID] = kept
		return E(http.StatusTooManyRequests, "chat_slow_down",
			"发言太快，每分钟最多 %d 条", l.perWindow)
	}

	if text != "" {
		dupStart := now.Add(-l.dupWindow)
		same := 0
		fresh := make([]chatDupEntry, 0, len(l.dups[userID])+1)
		for _, entry := range l.dups[userID] {
			if entry.at.After(dupStart) {
				fresh = append(fresh, entry)
				if entry.text == text {
					same++
				}
			}
		}
		fresh = append(fresh, chatDupEntry{at: now, text: text})
		l.dups[userID] = fresh
		if same+1 >= l.dupLimit {
			return E(http.StatusTooManyRequests, "chat_duplicate", "请不要重复刷屏")
		}
	}

	l.hits[userID] = append(kept, now)
	return nil
}

// pruneLocked 清掉所有过期记录（调用方必须已持有锁）。
func (l *chatLimiter) pruneLocked(now time.Time) {
	windowStart := now.Add(-l.window)
	for id, hits := range l.hits {
		alive := hits[:0]
		for _, at := range hits {
			if at.After(windowStart) {
				alive = append(alive, at)
			}
		}
		if len(alive) == 0 {
			delete(l.hits, id)
			continue
		}
		l.hits[id] = alive
	}

	dupStart := now.Add(-l.dupWindow)
	for id, dups := range l.dups {
		alive := dups[:0]
		for _, entry := range dups {
			if entry.at.After(dupStart) {
				alive = append(alive, entry)
			}
		}
		if len(alive) == 0 {
			delete(l.dups, id)
			continue
		}
		l.dups[id] = alive
	}
}

// ---------------------------------------------------------------------------
// 在线人数 / 未读数
// ---------------------------------------------------------------------------

// chatUnreadDefaultWindow 是未读数在不传 since 时的回看窗口：24 小时。
//
// 为什么是 24 小时而不是「全部历史」：未读数只在「切回房间时补一个红点」这一个场景用，
// 用户离开三天再回来，红点上显示 4800 条既没有意义也数不完；一天足够覆盖「刚才没看」。
const chatUnreadDefaultWindow = 24 * time.Hour

// ChatPresence 返回某个房间当前的在线人数。
//
// 「在线」的定义是「此刻订阅着这个房间的 SSE 流」，不是「登录用户数」：
// 消息是靠 SSE 推下去的，只有订阅者才真正收得到，所以用订阅数当在线数最贴合体感。
// 两个副作用要记住：
//   - 发起这次查询的人自己也在订阅里，所以前端看到的数字含自己；
//   - 断流重连的窗口里（最多几秒）这个人不算在线。
//
// 这里刻意不复用 ResolveRoom：它要查库校验房间合法性，而在线人数是「刷一下就好」的
// 轻量指标，handler 已经先调过一次 ResolveRoom，再查一遍纯属浪费。
func (s *Service) ChatPresence(roomType, roomID string) int {
	if s == nil || s.Hub == nil {
		return 0
	}
	room := model.ChatRoomType(strings.TrimSpace(roomType))
	return s.Hub.SubscriberCount(ChatChannelKey(room, strings.TrimSpace(roomID)))
}

// ChatUnread 统计「这个房间里、since 之后、别人发的、没被撤回的」消息条数。
//
// 三个条件都必要：
//   - created_at > since：未读是相对时间点算的，前端把「上次已读时间」传上来；
//   - deleted_at IS NULL：撤回的消息不该再出现在红点里（软删除要手动过滤，
//     model.ChatMessage.DeletedAt 是 *time.Time，GORM 不会自动加这个条件）；
//   - user_id <> actor.ID：自己发的消息永远不该算未读，否则每发一句红点自己就亮。
//
// since 为零值时回落到 24 小时前（见 chatUnreadDefaultWindow），由 ParseChatSince 负责。
func (s *Service) ChatUnread(actor *model.User, roomType, roomID string, since time.Time) (int64, error) {
	room, canonicalID, err := s.ResolveRoom(actor, roomType, roomID)
	if err != nil {
		return 0, err
	}
	if since.IsZero() {
		since = time.Now().UTC().Add(-chatUnreadDefaultWindow)
	}

	var count int64
	if err := s.DB.Model(&model.ChatMessage{}).
		Where("room_type = ? AND room_id = ? AND deleted_at IS NULL", room, canonicalID).
		Where("created_at > ? AND user_id <> ?", since.UTC(), actor.ID).
		Count(&count).Error; err != nil {
		return 0, err
	}
	return count, nil
}

// ParseChatSince 解析未读数的起点；空串回落到「24 小时前」。
//
// 与 ParseChatCursor 的取舍不同：游标那边为了兼容前端顺手传 Date.now() 而支持了
// unix 秒/毫秒，这里只认 RFC3339 —— since 是「已读时间点」，语义上必须是时间而不是
// 一个整数，把两种写法都放进来只会让「传错一个 0」变成「未读数恒等于全表」。
//
// 解析失败必须 400：静默回落到默认窗口会让「红点数字不对」这种问题永远查不出来。
func ParseChatSince(raw string, now time.Time) (time.Time, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return now.UTC().Add(-chatUnreadDefaultWindow), nil
	}
	parsed, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		return time.Time{}, BadRequest("since 参数格式不正确，应为 RFC3339 时间")
	}
	return parsed.UTC(), nil
}

// ---------------------------------------------------------------------------
// @提及（解析 + 站内通知）
// ---------------------------------------------------------------------------

const (
	// chatMentionLimit 是一条消息最多通知几个人（默认上限）。
	//
	// 上限不是为了省一次查询，而是为了防刷：一句 "@a@b@c…@z" 能把整个房间的
	// 通知中心刷满，收到通知的人分不清哪条是真找他。5 个足够覆盖
	// 「喊两个队友 + 主办方」这种真实场景，超出的一律不通知。
	chatMentionLimit = 5

	// chatMentionNameMin / chatMentionNameMax 与注册校验的 usernamePattern
	// （^[a-zA-Z0-9_]{3,20}$，见 auth.go）严格对齐：
	// 两边不一致的后果是「@ 了真人却永远收不到通知」或「@ 了空气却建了一条通知」。
	chatMentionNameMin = 3
	chatMentionNameMax = 20

	// chatMentionSummaryMax 是通知正文里引用的原话片段长度。
	// 40 字是「扫一眼就知道是哪句」的量级；再长，通知列表就变成第二份聊天记录。
	chatMentionSummaryMax = 40
)

// chatMentionRun 抓「@ + 一串用户名候选字符」。
//
// 为什么先抓最大连续段、再在代码里判长度，而不是直接写 `@[a-zA-Z0-9_]{3,20}`：
// 后者在 "@abcdefghijklmnopqrstuvwxyz"（26 字符）上只会截出前 20 个字符，
// 于是「@ 了一个不存在的长用户名」会变成「通知一个恰好同前缀的真实用户」——
// 这是最不该出现的误通知（收通知的人一头雾水，还不知道是谁 @ 的）。
// 抓整段再整段丢弃，语义才是「看起来不像用户名就当没写」。
//
// 用 FindAllStringIndex 而不是 FindAllString：后面要回看 @ 前一个字节判断是不是邮箱，
// 只有下标能给到这个信息。
var chatMentionRun = regexp.MustCompile(`@[a-zA-Z0-9_]+`)

// parseMentionUsernames 从正文里抽出被 @ 的用户名。
//
// 返回值保留原文写法（大小写原样），去重按小写判定：注册时用户名唯一性就是按
// LOWER(username) 判的（见 RegisterUser），所以 @Alice 与 @alice 必是同一个人，
// 留两条只会让他收到两条一模一样的通知。顺序按首次出现顺序，最多 limit 个。
//
// limit <= 0 时回落到 chatMentionLimit：调用方漏传参数不该变成「一个都不通知」。
func parseMentionUsernames(body string, limit int) []string {
	if limit <= 0 {
		limit = chatMentionLimit
	}
	out := make([]string, 0, limit)
	seen := make(map[string]bool, limit)
	for _, loc := range chatMentionRun.FindAllStringIndex(body, -1) {
		start, end := loc[0], loc[1]
		// 邮箱里的 @ 不算提及：@ 紧跟在字母/数字/下划线之后（user@example.com）时整段跳过。
		// 不判的后果是有人贴了个邮箱，就去打扰一个与邮件域名同名的用户。
		if start > 0 && isChatMentionWordByte(body[start-1]) {
			continue
		}
		name := body[start+1 : end]
		// 按字节判 3–20：用户名规则里只允许 ASCII，所以字节数就等于字符数，
		// 不会出现「中文用户名被按字节数误判成够长」这种情况（中文根本进不了这个字符集）。
		if len(name) < chatMentionNameMin || len(name) > chatMentionNameMax {
			continue
		}
		lower := strings.ToLower(name)
		if seen[lower] {
			continue
		}
		seen[lower] = true
		out = append(out, name)
		if len(out) >= limit {
			break
		}
	}
	return out
}

// isChatMentionWordByte 判断单个字节是否属于用户名允许的字符集。
//
// 只判 ASCII：中文、emoji 的每个字节都 > 0x7f，自然不会命中 —— 这也是
// 「@ 后面跟中文」不会被当成提及的原因。
func isChatMentionWordByte(b byte) bool {
	return b == '_' ||
		(b >= '0' && b <= '9') ||
		(b >= 'A' && b <= 'Z') ||
		(b >= 'a' && b <= 'z')
}

// notifyChatMentions 给被 @ 的人写站内通知（best-effort，永不返回错误）。
//
// 调用点在消息已入库、已广播之后，所以这里的每一处失败都只能咽下去：
// 把 error 往外冒，会让一条「其实已经发出去的消息」在界面上显示失败，
// 用户重发一次，于是房间里多出一条一模一样的发言 —— 比漏一条通知严重得多。
//
// 四个跳过规则，都对应一类真实的噪声：
//   - 跳自己不通知：自己 @ 自己是手滑，通知里没有任何新信息；
//   - 跳不存在的用户名：@ 到空气是常见打字失误，给它建通知等于让人认为自己被 @ 了；
//   - 跳重复（解析阶段已按小写去重）；
//   - 跳超过上限的（解析阶段已截断）。
func (s *Service) notifyChatMentions(author *model.User, room model.ChatRoomType, roomID, body string) {
	if s == nil || s.DB == nil || author == nil || strings.TrimSpace(author.ID) == "" {
		return
	}
	names := parseMentionUsernames(body, chatMentionLimit)
	if len(names) == 0 {
		return
	}

	// 一条 SQL 查完所有候选人：一条 200 字的消息最多 @ 5 个人，逐个查库就是 5 次往返，
	// 而这条路径跑在「每次发言」后面 —— 群聊里 5 倍查询放大是不可接受的成本。
	lowered := make([]string, 0, len(names))
	for _, name := range names {
		lowered = append(lowered, strings.ToLower(name))
	}
	var users []model.User
	if err := s.DB.Select("id", "username").
		Where("LOWER(username) IN ?", lowered).
		Find(&users).Error; err != nil {
		// 查库失败（数据库抖动、权限问题）只丢通知，消息已经发出去了。
		log.Printf("chat: mention lookup %v: %v", lowered, err)
		return
	}

	byName := make(map[string]*model.User, len(users))
	for i := range users {
		key := strings.ToLower(strings.TrimSpace(users[i].Username))
		if key == "" {
			continue
		}
		// 正常情况下一个 key 只有一行（注册按 LOWER(username) 判重）；
		// 这里保留先到的那条，只是为了让将来判重规则放松时这条路径不乱发。
		if _, ok := byName[key]; !ok {
			byName[key] = &users[i]
		}
	}

	link := chatMentionLink(room, roomID)
	// 摘要直接用入库后的正文（已折叠空白），截 40 字，保证通知里不会出现「换行刷屏」。
	summary := clipRunes(strings.TrimSpace(body), chatMentionSummaryMax)
	for _, name := range names {
		target := byName[strings.ToLower(name)]
		if target == nil || target.ID == author.ID {
			continue
		}
		// notify 是 Notify 的静默版：写失败只记日志，不会打断循环，
		// 也不会影响后面几个人拿到通知。
		s.notify(target.ID, NotifyChatMention, "有人在聊天里提到了你",
			author.Username+"："+summary, link)
	}
}

// chatMentionLink 拼提及通知的落地页：点开直达那条频道。
//
// 世界频道的 roomId 固定是 model.GlobalRoomID，前端本来就默认它，所以省掉；
// 战队 / 赛事频道必须带 roomId —— 少了它点进去会落在世界频道，等于把人送错地方。
func chatMentionLink(room model.ChatRoomType, roomID string) string {
	link := "/chat?room=" + string(room)
	if room == model.RoomGlobal {
		return link
	}
	return link + "&roomId=" + url.QueryEscape(strings.TrimSpace(roomID))
}
