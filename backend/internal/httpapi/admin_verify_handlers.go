package httpapi

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// adminVerifyHandler 是「选手资料审核」的两侧入口：
// 玩家侧提交（POST /api/me/verify），赛事组侧队列与审核（/api/admin/player-verifications）。
//
// 两个入口放同一个结构体，是因为它们操作的是同一份数据（users 的 verify_* 列）
// 与同一套状态机；拆开只会让「谁能从什么状态走到什么状态」散在两个文件里。
type adminVerifyHandler struct {
	svc *service.Service
}

// submitPlayerVerifyInput 是 POST /api/me/verify 的入参：note 是给审核员的备注，可空。
//
// note 现在只做长度校验、不再落库：verify_note 已经改成「赛事组 → 选手」的单向通道
// （要求补充 / 驳回理由），玩家写进同一列会覆盖审核员刚提的要求。
// 字段保留是为了老前端 / 脚本继续能提交，不至于因为多带一个字段就 400。
type submitPlayerVerifyInput struct {
	Note string `json:"note"`
}

// submit 玩家提交 / 重新提交选手资料审核（需登录）。
//
// 用 bindJSONOptional：前端可能不带 body 直接 POST，这里应当等价于「没有备注」，
// 而不是回 400 逼前端传一个空对象。
func (h *adminVerifyHandler) submit(c *gin.Context) {
	user := currentUser(c)
	if user == nil {
		respondError(c, service.Unauthorized("请先登录"))
		return
	}
	var in submitPlayerVerifyInput
	if !bindJSONOptional(c, &in) {
		return
	}
	updated, err := h.svc.SubmitPlayerVerification(user.ID, in.Note)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, updated)
}

// list 返回审核队列：items 为当前页（待审优先），total 为同一过滤条件下的总数。
// status 省略或 all 表示全部；limit 默认 50、上限 200；offset 负数按 0 处理。
// q 是波 P103.1 的服务端关键词搜索（用户名/邮箱/EA ID/昵称/QQ 五字段 LIKE）。
func (h *adminVerifyHandler) list(c *gin.Context) {
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermUsersManage); err != nil {
		respondError(c, err)
		return
	}
	items, total, err := h.svc.AdminPlayerVerifications(
		c.Query("status"),
		c.Query("userId"),
		c.Query("q"),
		queryInt(c, "limit", 50),
		queryInt(c, "offset", 0),
	)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total})
}

// reviewPlayerVerifyInput 是 PATCH /api/admin/player-verifications/:id 的入参。
//
// 两种写法：
//   - {status: "approved" | "rejected", note?}：通过 / 驳回；
//   - {action: "request_info", note: "..."}：要求补充（note 必填），
//     条目留在待审队列里，等选手补完资料重新提交。
//
// action 与 status 同时给时 action 优先：前端从同一个弹窗发出请求，
// 为「两个字段都带」回 400 只会让运营在界面上找不到自己填错的地方。
type reviewPlayerVerifyInput struct {
	Status string `json:"status"`
	Action string `json:"action"`
	Note   string `json:"note"`
}

// review 通过 / 驳回 / 要求补充一名选手的资料（admin / maintainer）。
//
// 审计写在 handler：service 只负责状态与通知，谁点的这个动作属于接入层的事实，
// 和既有的 application.review / user.update 保持同一套记账位置。
// 三个动作写同一个 action（player.verify）：它们在审计里是「对同一条审核做了什么」，
// 具体是哪一个由 detail 说清（「要求补充：…」/「审核状态改为 …」）。
func (h *adminVerifyHandler) review(c *gin.Context) {
	if err := h.svc.RequirePermissionForUser(currentUser(c), service.PermUsersManage); err != nil {
		respondError(c, err)
		return
	}
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in reviewPlayerVerifyInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.AdminReviewPlayerVerification(currentUser(c), id, service.PlayerVerifyAdminInput{
		Status: in.Status,
		Action: in.Action,
		Note:   in.Note,
	})
	if err != nil {
		respondError(c, err)
		return
	}
	detail := "选手审核状态改为 " + view.VerifyStatus
	note := strings.TrimSpace(in.Note)
	if strings.TrimSpace(in.Action) != "" {
		// 只有 request_info 能走到这里（其它动作在服务层已经 400）：
		// 状态没变，审计要写「要求补充了什么」，而不是一句没变的「改为 pending」。
		detail = "要求补充资料：" + note
	} else if note != "" {
		detail += "，备注：" + note
	}
	h.svc.RecordAudit(currentUser(c), "player.verify", "user", view.ID, detail)
	respondOK(c, http.StatusOK, view)
}
