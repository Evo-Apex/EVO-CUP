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
func (h *adminVerifyHandler) list(c *gin.Context) {
	items, total, err := h.svc.AdminPlayerVerifications(
		c.Query("status"),
		queryInt(c, "limit", 50),
		queryInt(c, "offset", 0),
	)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items, "total": total})
}

type reviewPlayerVerifyInput struct {
	Status string `json:"status"`
	Note   string `json:"note"`
}

// review 通过 / 驳回一名选手的资料（admin / maintainer）。
//
// 审计写在 handler：service 只负责状态与通知，谁点的这个动作属于接入层的事实，
// 和既有的 application.review / user.update 保持同一套记账位置。
func (h *adminVerifyHandler) review(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in reviewPlayerVerifyInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.ReviewPlayerVerification(currentUser(c), id, in.Status, in.Note)
	if err != nil {
		respondError(c, err)
		return
	}
	detail := "选手审核状态改为 " + view.VerifyStatus
	if note := strings.TrimSpace(in.Note); note != "" {
		detail += "，备注：" + note
	}
	h.svc.RecordAudit(currentUser(c), "player.verify", "user", view.ID, detail)
	respondOK(c, http.StatusOK, view)
}
