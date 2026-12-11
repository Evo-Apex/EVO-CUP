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
