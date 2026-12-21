package httpapi

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// roleHandler 是「角色定义」的只读入口：列表。
//
// EVO 剥除记录：原文件还挂着自建角色的写面（POST/PATCH/DELETE /roles、
// 角色详情、role-templates 预设、整矩阵保存/重置），连同「权限矩阵」页
// 一起剥除。只剩 GET /api/admin/roles 这条读面：用户页的角色下拉
// 靠它带出运营自建角色（主播 / 合作方等），不能跟着写面一起删。
type roleHandler struct {
	svc *service.Service
}

// list 返回全部角色：GET /api/admin/roles → {items}
//
// 内置角色也返回：用户页的角色下拉是一张完整的表，前端不该再维护一份
// 「内置五角色」的本地字典 —— 两边各存一份中文名，迟早会漂移。
func (h *roleHandler) list(c *gin.Context) {
	items, err := h.svc.ListRoles()
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"items": items})
}
