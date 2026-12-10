package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// hallHandler 是社区大厅的读写接口。
type hallHandler struct {
	svc *service.Service
}

// list 是公开大厅列表：?type=&role=&rank=&q=&limit=30，登录时附带 liked。
func (h *hallHandler) list(c *gin.Context) {
	viewer := ""
	if user := currentUser(c); user != nil {
		viewer = user.ID
	}
	items, err := h.svc.ListHallPosts(service.HallQuery{
		Type:  c.Query("type"),
		Role:  c.Query("role"),
		Rank:  c.Query("rank"),
		Q:     c.Query("q"),
		Limit: queryInt(c, "limit", 30),
	}, viewer)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}

// detail 返回单个帖子与评论。
func (h *hallHandler) detail(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	viewer := ""
	if user := currentUser(c); user != nil {
		viewer = user.ID
	}
	post, comments, err := h.svc.HallPostDetail(id, viewer)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"post": post, "comments": comments})
}

// create 发帖（需登录）。
func (h *hallHandler) create(c *gin.Context) {
	var in service.HallPostInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	post, err := h.svc.CreateHallPost(currentUser(c), in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, post)
}

// like 切换点赞（需登录）。
func (h *hallHandler) like(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	liked, likes, err := h.svc.ToggleHallLike(currentUser(c), id)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"liked": liked, "likes": likes})
}

type hallCommentInput struct {
	Body string `json:"body"`
}

// comment 发评论（需登录）。
func (h *hallHandler) comment(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var in hallCommentInput
	if err := c.ShouldBindJSON(&in); err != nil {
		respondError(c, service.BadRequest("请求格式不正确"))
		return
	}
	comment, err := h.svc.AddHallComment(currentUser(c), id, in.Body)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, comment)
}

// remove 删除帖子（作者或管理员）。
func (h *hallHandler) remove(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	actor := currentUser(c)
	if err := h.svc.DeleteHallPost(actor, id); err != nil {
		respondError(c, err)
		return
	}
	h.svc.RecordAudit(actor, "hall.delete", "hall_post", id, "删除大厅帖子 id="+id)
	noContent(c)
}
