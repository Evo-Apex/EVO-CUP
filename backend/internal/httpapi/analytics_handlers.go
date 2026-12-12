package httpapi

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// analyticsHandler 是埋点上报与后台流量看板接口。
type analyticsHandler struct {
	svc *service.Service
}

// track 记录一次浏览事件：无需登录，登录时自动带上 userId。
//
// 环境信息（IP / 国家码 / 语言 / UA / Referer）在这里抄成字符串交给服务层：
// handler 不解析、不脱敏，只做「HTTP → 业务」的一层搬运，
// 这样脱敏规则（maskIP 等）可以脱离 gin 单测，也不会有两处实现漂移。
func (h *analyticsHandler) track(c *gin.Context) {
	var in service.AnalyticsTrackInput
	if !bindJSON(c, &in) {
		return
	}
	if err := h.svc.TrackAnalytics(currentUser(c), in, analyticsMetaFromRequest(c)); err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusCreated, gin.H{"ok": true})
}

// analyticsMetaFromRequest 把一次请求里能拿到的环境信息抽成 meta。
//
// 国家码取 CF-IPCountry / X-Vercel-IP-Country：这是 CDN 边缘节点按出口 IP 判的，
// 比 Accept-Language 可靠；Accept-Language 只作为服务层的兜底推断来源。
func analyticsMetaFromRequest(c *gin.Context) service.AnalyticsTrackMeta {
	return service.AnalyticsTrackMeta{
		IP:             c.ClientIP(),
		Country:        firstHeader(c, "CF-IPCountry", "X-Vercel-IP-Country"),
		AcceptLanguage: c.GetHeader("Accept-Language"),
		UserAgent:      c.GetHeader("User-Agent"),
		Referrer:       c.GetHeader("Referer"),
		// Host 用于来源五分类的 internal 判定（v33 · C4）：
		// referrer 与请求 Host 同站即站内互链，不冒充外链来源。
		Host: c.Request.Host,
	}
}

// firstHeader 返回第一个非空的 header 值。
//
// 两个 CDN 头可能只有一个存在（取决于前面挂的是 Cloudflare 还是 Vercel），
// 逐个取第一个非空值，比在调用点写两遍 if 更不容易漏掉空串的情况。
func firstHeader(c *gin.Context, names ...string) string {
	for _, name := range names {
		if value := strings.TrimSpace(c.GetHeader(name)); value != "" {
			return value
		}
	}
	return ""
}

// report 返回最近 days 天的流量看板（admin）。
// actor 决定 IP 榜口径：超管看 ip_raw 完整地址，其余看脱敏段（v33 · C10）。
func (h *analyticsHandler) report(c *gin.Context) {
	res, err := h.svc.AnalyticsReport(queryInt(c, "days", 14), currentUser(c))
	if err != nil {
		respondError(c, err)
		return
	}
	respondOK(c, http.StatusOK, res)
}
