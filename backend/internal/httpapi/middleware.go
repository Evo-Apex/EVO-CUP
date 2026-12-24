package httpapi

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// 本文件只剩「身份」相关的中间件：CORS / 安全头 / 限流 / 日志等每个请求都要过的
// 基线处理都在 security.go 与 ratelimit.go 里。

// authRequired 强制登录。
func authRequired(svc *service.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		user, err := svc.Authenticate(bearer(c))
		if err != nil {
			respondError(c, err)
			return
		}
		c.Set(ctxUser, user)
		c.Next()
	}
}

// authOptional 解析登录态但不强制（公开页面也能看到自己的报名状态）。
func authOptional(svc *service.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		if token := bearer(c); token != "" {
			if user, err := svc.Authenticate(token); err == nil {
				c.Set(ctxUser, user)
			}
		}
		c.Next()
	}
}

// adminOnly 必须在 authRequired 之后使用。
//
// 判定逻辑抽到 service.IsAdmin，测试里可以不查库直接把 ctxUser 设成 player 验证 403，
// 不用伪造 JWT。
func adminOnly(svc *service.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		if err := authorizeAdmin(svc, currentUser(c)); err != nil {
			respondError(c, err)
			return
		}
		c.Next()
	}
}

// authorizeAdmin 是 adminOnly 的纯判定部分。
func authorizeAdmin(svc *service.Service, user *model.User) error {
	if user == nil {
		return service.Unauthorized("请先登录")
	}
	// 自建角色（base=admin/maintainer）也要能进后台：管理员能力的判定
	// 从「角色枚举」改成「角色定义 + 权限矩阵」，否则自建角色建得出来、进不去。
	allowed := service.IsAdmin(user)
	if svc != nil && !allowed {
		allowed = svc.AdminAccess(string(user.Role))
	}
	if !allowed {
		return service.E(http.StatusForbidden, "forbidden", "仅管理员可执行此操作")
	}
	// 波 P7：page.admin 页面键——超管在别人的个人权限抽屉里关掉「管理后台入口」
	// 后，这个人连后台 API 一起被挡（前端侧栏同步收起，双层同口径）。
	if svc != nil {
		if err := svc.RequirePageAccess(user, "/admin"); err != nil {
			return err
		}
	}
	return nil
}

func bearer(c *gin.Context) string {
	header := c.GetHeader("Authorization")
	if header == "" {
		// 波 P36：EventSource 只能发 cookie 与 query，没有 Authorization 头。
		// SSE 通道（/api/me/stream）用 ?token= 传——仅此一个消费点，不污染
		// 全局 fetch。安全性：token 出现在 URL 里会进访问日志，但 JWT 本来就
		// 72h 有效且只读自己的通知流，风险等级与赛事流的公开数据一致。
		if q := c.Query("token"); q != "" {
			return q
		}
		return ""
	}
	parts := strings.SplitN(header, " ", 2)
	if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		return strings.TrimSpace(parts[1])
	}
	return strings.TrimSpace(header)
}
