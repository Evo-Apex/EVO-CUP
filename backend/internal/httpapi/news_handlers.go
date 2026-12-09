package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// newsHandler 暴露资讯的公开读写（写操作挂在 admin 分组下）。
type newsHandler struct {
	svc *service.Service
}

// list 是公开资讯列表：?limit=&tag=，只返回已发布。
func (h *newsHandler) list(c *gin.Context) {
	res, err := h.svc.ListNews(c.Query("tag"), queryInt(c, "limit", 10))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}

// detail 按 slug 返回单篇已发布资讯。
func (h *newsHandler) detail(c *gin.Context) {
	slug, ok := pathID(c, "slug")
	if !ok {
		return
	}
	view, err := h.svc.NewsBySlug(slug)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, view)
}

// adminList 返回全部资讯（含草稿）。
func (h *newsHandler) adminList(c *gin.Context) {
	res, err := h.svc.AdminNewsList()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}

// create 新建资讯，状态默认 draft。
func (h *newsHandler) create(c *gin.Context) {
	var in service.CreateNewsInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	view, err := h.svc.CreateNews(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "news.create", "news", view.ID, "新建资讯："+view.Title)
	respondOK(c, http.StatusCreated, view)
}

// update 局部更新资讯，含发布状态与发布时间。
func (h *newsHandler) update(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in service.NewsPatch
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	view, err := h.svc.UpdateNews(currentUser(c), id, in)
	if err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "news.update", "news", view.ID, "更新资讯："+view.Title)
	respondOK(c, http.StatusOK, view)
}

// remove 删除资讯。
func (h *newsHandler) remove(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := h.svc.DeleteNews(id); err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(currentUser(c), "news.delete", "news", id, "删除资讯 id="+id)
	noContent(c)
}
