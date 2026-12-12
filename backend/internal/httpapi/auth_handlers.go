package httpapi

import (
	"encoding/base64"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

type authHandler struct {
	svc *service.Service
	// ip 与限流器共用同一套可信代理规则：验证码与日配额都按真实客户端 IP 记账，
	// 否则 X-Forwarded-For 一伪造就能绕过注册限制。
	ip *ipResolver
}

// captcha 签发一枚注册验证码：返回 id + SVG data URI，一次性、5 分钟内有效。
func (h *authHandler) captcha(c *gin.Context) {
	if h.svc.Captcha == nil {
		respondError(c, service.E(http.StatusServiceUnavailable, "captcha_unavailable", "验证码服务不可用"))
		return
	}
	ip := ""
	if h.ip != nil {
		ip = h.ip.ClientIP(c.Request)
	}
	id, _, svg := h.svc.Captcha.Issue(ip)
	respondOK(c, http.StatusOK, gin.H{
		"id":        id,
		"image":     "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(svg)),
		"width":     190,
		"height":    64,
		"expiresIn": 300,
	})
}

func (h *authHandler) register(c *gin.Context) {
	var in service.RegisterInput
	if !bindJSON(c, &in) {
		return
	}
	ip := ""
	if h.ip != nil {
		ip = h.ip.ClientIP(c.Request)
	}
	result, err := h.svc.RegisterUser(in, ip)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, result)
}

func (h *authHandler) login(c *gin.Context) {
	var in service.LoginInput
	if !bindJSON(c, &in) {
		return
	}
	result, err := h.svc.LoginUser(in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, result)
}

func (h *authHandler) me(c *gin.Context) {
	user := currentUser(c)
	respondOK(c, http.StatusOK, user)
}

func (h *authHandler) updateProfile(c *gin.Context) {
	user := currentUser(c)
	var in service.ProfileInput
	if !bindJSON(c, &in) {
		return
	}
	updated, err := h.svc.UpdateProfile(user.ID, in)
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, updated)
}

// changePasswordInput 是 PATCH /api/me/password 的入参。
//
// 字段名（currentPassword / newPassword）是前后端契约：
// 前端表单两个输入框，服务层只认这两个名字，不认 password / oldPassword 这类别名。
type changePasswordInput struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

// changePassword 自助改密：PATCH /api/me/password → {ok:true}
//
// 回 200 + {ok:true} 而不是回一份用户资料：
// 这条接口只改「登录凭据」，回 user 会让前端误以为资料字段也一起变了；
// 新密码永远不回显（也不进审计 / 日志）。
//
// 错误码全部是 400（当前密码不正确 / 新密码至少 8 位 / 新密码不能与当前密码相同）：
// 这是「已登录用户的一次表单提交」，401 会被前端统一当成登录过期并踢回登录页，
// 「密码输错了一次」不该把已登录的人踢下线。
//
// 这里不做额外限流：当前密码的比对是 bcrypt（约 100 ms），
// 一次错误的比对本身就是一道天然的节流；真要防爆破应当由登录接口那层处理。
func (h *authHandler) changePassword(c *gin.Context) {
	var in changePasswordInput
	if !bindJSON(c, &in) {
		return
	}
	if err := h.svc.ChangePassword(currentUser(c), in.CurrentPassword, in.NewPassword); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, gin.H{"ok": true})
}
