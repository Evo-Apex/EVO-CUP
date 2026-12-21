package httpapi

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// announcementHandler 是公告的四个后台动作 + 一个用户端弹窗候选接口。
//
// 闸门在 service 层（RequirePermissionForUser），与资讯同一套打法：
// handler 只负责绑定与审计，权限判定跟着业务走，别的路由组挂上来也不会漏判。
type announcementHandler struct {
	svc *service.Service
}

func (h *announcementHandler) adminList(c *gin.Context) {
	limit := 0
	if raw := c.Query("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			limit = n
		}
	}
	views, err := h.svc.AdminAnnouncements(limit)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": views})
}

// active 是用户端弹窗候选：最新一条已发布公告，没有则 null。公开路由，
// 游客也能拿到——公告本来就是要让所有人看见的东西。
func (h *announcementHandler) active(c *gin.Context) {
	// 人群定向要按登录者的资料审核状态过滤，所以这条挂在 /me 组下。
	view, err := h.svc.ActiveAnnouncement(currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

func (h *announcementHandler) create(c *gin.Context) {
	var in service.CreateAnnouncementInput
	if !bindJSON(c, &in) {
		return
	}
	view, err := h.svc.CreateAnnouncement(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "announcement.create", "announcement", view.ID, "新建公告："+view.Title)
	respondOK(c, http.StatusCreated, view)
}

func (h *announcementHandler) update(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var patch service.AnnouncementPatch
	if !bindJSON(c, &patch) {
		return
	}
	view, err := h.svc.UpdateAnnouncement(currentUser(c), id, patch)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "announcement.update", "announcement", view.ID,
		"编辑公告："+view.Title+"（发布="+boolLabel(view.Published)+"）")
	respondOK(c, http.StatusOK, view)
}

func (h *announcementHandler) remove(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.DeleteAnnouncement(currentUser(c), id); err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "announcement.delete", "announcement", id, "删除公告 "+id)
	respondOK(c, http.StatusOK, gin.H{"deleted": id})
}

// boolLabel 是审计文案里的小工具：发布开关写成「发布=true」比裸 bool 好读。
func boolLabel(v bool) string {
	if v {
		return "true"
	}
	return "false"
}
