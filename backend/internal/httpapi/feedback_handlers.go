package httpapi

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// feedbackHandler 是反馈入口与后台处理接口。
//
// 路由由 lead 在 router.go 接线：
//
//	POST  /api/feedback                       → 提交（登录可选，匿名也能提）
//	GET   /api/feedback/:id                   → 自己的反馈详情 + 回复时间线（需登录）
//	POST  /api/feedback/:id/replies           → 提交人补充一条回复（需登录）
//	GET   /api/me/feedback/unread             → 未读运营回复数（角标用，v33 · E-2）
//	POST  /api/me/feedback/seen               → 名下反馈全部运营回复标已读（v33 · E-2）
//	GET   /api/admin/feedback                 → 后台列表
//	GET   /api/admin/feedback/:id             → 后台详情
//	PATCH /api/admin/feedback/:id             → 状态 / 运营备注
//	POST  /api/admin/feedback/:id/replies      → 运营回复（feedback.manage）
type feedbackHandler struct {
	svc *service.Service
}

// feedbackReplyInput 是两条回复接口共用的入参。
//
// body 的 1000 字上限不在这里判：它同时是 feedback_replies.body 的列宽，
// 校验放在服务层（内部脚本直接调用时也走同一套），handler 只转参数。
type feedbackReplyInput struct {
	Body string `json:"body"`
}

// reply 是提交人在自己的反馈下补充一条回复：POST /api/feedback/:id/replies → 201
//
// 为什么要登录：回复会展示在反馈时间线上，匿名的回执没有归属，
// 运营无法确认「这条补充是谁写的」，也推不回后续通知。
func (h *feedbackHandler) reply(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in feedbackReplyInput
	if !bindJSON(c, &in) {
		return
	}
	item, err := h.svc.CreateFeedbackReply(currentUser(c), id, in.Body)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, item)
}

// detail 读提交人自己的反馈详情 + 回复时间线：GET /api/feedback/:id
//
// 后台详情另有 /api/admin/feedback/:id（要 feedback.manage、带提交人昵称与邮箱）；
// 这条只要登录，返回自己的反馈，不把提交人资料再从公开接口回一遍。
func (h *feedbackHandler) detail(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	item, err := h.svc.FeedbackDetail(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, item)
}

// create 提交反馈：登录可选，匿名也能提。
func (h *feedbackHandler) create(c *gin.Context) {
	var in service.FeedbackInput
	if !bindJSON(c, &in) {
		return
	}
	item, err := h.svc.CreateFeedback(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, item)
}

// unread 读「我没读过的运营回复」条数：GET /api/me/feedback/unread → 200
//
// 角标专用：只回 {count}，不带内容 —— 未读列表的内容在反馈页 / 通知中心里看，
// 这里多回一份时间线等于把反馈详情接口抄一遍。登录守卫在 /me 组里，
// 服务层的 nil 检查只是内部脚本直调时的兜底。
func (h *feedbackHandler) unread(c *gin.Context) {
	count, err := h.svc.FeedbackUnreadCount(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"count": count})
}

// markSeen 把名下反馈的全部运营回复标为已读：POST /api/me/feedback/seen → 200
//
// 回 {seen: N}（这次刷掉的条数）而不是 204：前端角标要能对上
// 「点之前是 N、点之后归零」，N 为 0 时角标本就该是隐藏的，
// 回条数让重复调用（双击、轮询竞态）也有一条可对账的数。
func (h *feedbackHandler) markSeen(c *gin.Context) {
	seen, err := h.svc.MarkFeedbackRepliesSeen(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"seen": seen})
}

// adminList 按状态列出反馈（admin）。
func (h *feedbackHandler) adminList(c *gin.Context) {
	items, err := h.svc.AdminFeedback(c.Query("status"), queryInt(c, "limit", 100))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// adminUpdateFeedbackInput 是 PATCH /api/admin/feedback/:id 的入参。
//
// status 与 adminNote 都可选，但至少给一个（两个都给 = 一次改两件事）。
// 用指针而不是字符串：adminNote 传空串要能表达「清空备注」，
// 而「没传」必须是「保持原样」—— 两个语义挤在一个 string 上，
// 前端每次保存都会回传旧备注，运营永远清不掉它。
type adminUpdateFeedbackInput struct {
	Status    *string `json:"status"`
	AdminNote *string `json:"adminNote"`
}

// adminUpdateStatus 推进反馈状态 / 写运营备注（admin，feedback.manage）。
//
// 为什么要 feedback.manage 而不是只靠 staff：备注会随通知发给提交人、
// 也会在详情里出现，等于「以官方口径回应用户」，与「读到这条反馈」
// 是同一格能力（见 adminDetail）；默认矩阵里 maintainer 有、organizer 没有。
//
// 回 200 + 整条反馈（而不是 204）：前端保存后要立刻显示「谁在什么时候改的」，
// 也要拿新的 updatedAt 更新队列里的那一行。
func (h *feedbackHandler) adminUpdateStatus(c *gin.Context) {
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermFeedbackManage); err != nil {
		respondError(c, err)
		return
	}
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in adminUpdateFeedbackInput
	if !bindJSON(c, &in) {
		return
	}
	item, err := h.svc.AdminUpdateFeedback(currentUser(c), id, service.AdminFeedbackPatch{
		Status:    in.Status,
		AdminNote: in.AdminNote,
	})
	if err != nil {
		respondError(c, err)
		return
	}
	// 动作名沿用 feedback.status（前端审计页已有这个标签）：
	// 它记的是「谁动过这条反馈」，具体改的是状态还是备注由 detail 说清。
	h.svc.RecordAudit(currentUser(c), "feedback.status", "feedback", item.ID,
		describeFeedbackUpdate(item, in))
	respondOK(c, http.StatusOK, item)
}

// describeFeedbackUpdate 把一次反馈更新写成一句人话（详情进审计的 detail）。
//
// 状态永远写进 detail（即使这次只改了备注）：审计列表里的一行
// 靠它就能看出「处理到哪一步了」，点开之前不必再查一次反馈。
func describeFeedbackUpdate(item *model.Feedback, in adminUpdateFeedbackInput) string {
	detail := "反馈状态 " + item.Status
	if in.AdminNote == nil {
		return detail
	}
	note := strings.TrimSpace(*in.AdminNote)
	if note == "" {
		return detail + "，清空运营备注"
	}
	return detail + "，备注：" + note
}

// adminReply 是运营在后台回复一条反馈：POST /api/admin/feedback/:id/replies → 201
//
// 为什么要 feedback.manage（而不是只靠后台准入）：回复会随通知发给提交人、
// 也会出现在用户详情的时间线上，等于「以官方口径回应用户」，与改备注、
// 推进状态是同一格能力（见 adminUpdateStatus / adminDetail）。
//
// 回 201 + 整条回复（而不是 204）：前端保存后要立刻把这条气泡追加到时间线，
// 不能先乐观渲染一条「没有 id / 没有时间」的假回复再等刷新。
func (h *feedbackHandler) adminReply(c *gin.Context) {
	// user 感知闸门：feedback.manage 被个人覆盖打开时这里也要放行，
	// 与 /me/permissions 的判定同源（本文件三处 currentRole 切换同一理由）。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermFeedbackManage); err != nil {
		respondError(c, err)
		return
	}
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in feedbackReplyInput
	if !bindJSON(c, &in) {
		return
	}
	item, err := h.svc.AdminCreateFeedbackReply(currentUser(c), id, in.Body)
	if err != nil {
		respondError(c, err)
		return
	}
	// 审计沿用 feedback 这个对象类型（前端审计页已有分组）：
	// 动作名单独写 feedback.reply，方便检索「谁在什么时候回了哪条反馈」。
	h.svc.RecordAudit(currentUser(c), "feedback.reply", "feedback", item.FeedbackID,
		"回复反馈："+item.Body)
	respondOK(c, http.StatusCreated, item)
}

// adminDetail 读一条反馈的完整记录：GET /api/admin/feedback/:id
//
// 为什么单独一个详情接口：列表故意不 join 用户（每条都 join 一次是纯浪费），
// 而详情页要显示「谁提的」才能回复与回访；一次只读一条，多查一次用户值得。
//
// 反馈不存在（含 id 不是 uuid）→ 404；提交人已注销 → 仍回 200、只是没有 username，
// 因为反馈本身还在，「当时有人举报过这个人」这件事不该随着账号注销一起消失。
func (h *feedbackHandler) adminDetail(c *gin.Context) {
	// 详情读闸门是 feedback.read 而不是 manage（体检修补 · P1#7）：导航挂
	// [feedback.read, feedback.manage] 任一即显示，只给 read 的分诊岗进得了
	// 队列、点开详情却必 403。读与处置分家——回复 / 改状态留在 manage，
	// 详情只要求「读得到反馈」；提交人联系方式随详情可见是分诊的合理代价。
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermFeedbackRead); err != nil {
		respondError(c, err)
		return
	}
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	item, err := h.svc.AdminFeedbackDetail(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, item)
}
