package httpapi

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
)

// 本文件集中处理「每个请求都要过一遍」的安全基线：
//   - 安全响应头（含仅 https 才发的 HSTS）
//   - 请求 ID 与脱敏访问日志（替换 gin.Logger，后者会把 Authorization/查询串原样写进日志）
//   - 隐藏 Server / X-Powered-By 头
//   - JSON 请求体大小上限
//   - 严格 CORS（只放行配置里的 origin，绝不让 * 与 credentials 同时出现）
//
// 这些中间件都是「无状态、不查库」的，方便单测直接构造 httptest 请求断言。

const (
	// headerRequestID 是对外暴露的请求标识头，客户端可以自带（便于前后端串联），
	// 但必须匹配白名单字符集与长度，否则一律重新生成，避免日志注入。
	headerRequestID = "X-Request-ID"
	// ctxRequestID 是请求 ID 在 gin.Context 里的键。
	ctxRequestID = "apexnexus.requestID"

	maxRequestIDLen = 64
	minRequestIDLen = 8

	// maxJSONBody 是 JSON 请求体上限（1 MB）。所有写接口的 body 都远小于这个量级，
	// 超过基本只有两种可能：客户端有 bug，或者有人在用大 body 打内存/带宽。
	maxJSONBody = 1 << 20

	// hstsValue 只在 https 请求上发；不带 includeSubDomains/preload，
	// 因为本项目可能挂在子域名下，贸然的 includeSubDomains 会波及同域其它服务。
	hstsValue = "max-age=15552000"

	// permissionsPolicy 只留最小集合：本站不需要摄像头/麦克风/定位/支付/USB，
	// 一律显式关掉，避免第三方脚本（CDN/统计）顺手申请。
	permissionsPolicy = "accelerometer=(), autoplay=(self), camera=(), display-capture=(), " +
		"encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), " +
		"magnetometer=(), microphone=(), midi=(), payment=(), usb=(), interest-cohort=()"

	// maxUploadBody 是图片上传（multipart）的请求体上限。
	// 上传走 /api/uploads，和 JSON 写接口共用 bodyLimit 中间件，所以按路径区分上限：
	// 统一放大到 4MB 会让所有写接口都能收 4MB，没必要。
	maxUploadBody = 4 << 20
	// maxRestoreBody 是「数据恢复」的请求体上限：整份备份 JSON 会超过 1MB。
	// 只对 /api/admin/restore 生效，其它写接口仍保持 1MB。
	maxRestoreBody = 20 << 20
	// maxLoggedQuery 是日志里保留的查询串长度，超长截断，避免日志被塞爆。
	maxLoggedQuery = 200
	// maxLoggedUA 是日志里保留的 User-Agent 长度。
	maxLoggedUA = 120
)

// requestIDPattern 限定可回显给客户端的请求 ID：只许可见 ASCII 的常见分隔符。
var requestIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]{8,64}$`)

// sensitiveQueryKeys 是日志里必须脱敏的查询参数名（小写）。
var sensitiveQueryKeys = map[string]bool{
	"token":         true,
	"access_token":  true,
	"refresh_token": true,
	"id_token":      true,
	"password":      true,
	"passwd":        true,
	"pwd":           true,
	"secret":        true,
	"api_key":       true,
	"apikey":        true,
	"key":           true,
	"code":          true,
	"invite":        true,
	"invite_code":   true,
	"signature":     true,
	"sig":           true,
	"session":       true,
	"session_id":    true,
}

// ---------------------------------------------------------------------------
// 安全响应头
// ---------------------------------------------------------------------------

// securityHeaders 给所有响应加上安全基线头。
//
// HSTS 只在请求确实是 https 时下发（直连 TLS 或可信代理带来的 X-Forwarded-Proto: https）：
// 明文 http 上发 HSTS 是无效的，而本项目的本地开发 / 内网联调用例就是 http。
func securityHeaders() gin.HandlerFunc {
	return func(c *gin.Context) {
		h := c.Writer.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("Permissions-Policy", permissionsPolicy)
		h.Set("Cross-Origin-Resource-Policy", "same-site")
		if isHTTPSRequest(c.Request) {
			h.Set("Strict-Transport-Security", hstsValue)
		}
		c.Next()
	}
}

// isHTTPSRequest 判断原始请求是否来自 https。
// X-Forwarded-Proto 可能有 "https,http" 这种代理链形式，取第一段。
func isHTTPSRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	if raw := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); raw != "" {
		first, _, _ := strings.Cut(raw, ",")
		return strings.EqualFold(strings.TrimSpace(first), "https")
	}
	return false
}

// hideServer 抹掉 Server / X-Powered-By：不对外暴露实现与版本号，减少指纹识别面。
//
// 响应头需要在 WriteHeader 之前删掉才有效，所以写前后各删一次：
// 前一次覆盖框架/上游带进来的，后一次覆盖 handler 里临时设置的。
func hideServer() gin.HandlerFunc {
	return func(c *gin.Context) {
		stripServerHeaders(c.Writer.Header())
		c.Next()
		stripServerHeaders(c.Writer.Header())
	}
}

func stripServerHeaders(h http.Header) {
	h.Del("Server")
	h.Del("X-Powered-By")
	h.Del("X-AspNet-Version")
}

// ---------------------------------------------------------------------------
// 请求 ID
// ---------------------------------------------------------------------------

// requestID 给每个请求分配（或沿用合法的）X-Request-ID，并写回响应头。
func requestID() gin.HandlerFunc {
	return func(c *gin.Context) {
		id := strings.TrimSpace(c.GetHeader(headerRequestID))
		if !requestIDPattern.MatchString(id) {
			id = newRequestID()
		}
		c.Set(ctxRequestID, id)
		c.Writer.Header().Set(headerRequestID, id)
		c.Next()
	}
}

// RequestID 读取当前请求的 ID（日志 / 错误上报用）。
func RequestID(c *gin.Context) string {
	if c == nil {
		return ""
	}
	if v, ok := c.Get(ctxRequestID); ok {
		if id, ok := v.(string); ok {
			return id
		}
	}
	return ""
}

// newRequestID 生成 32 位十六进制随机 ID（16 字节熵）。
func newRequestID() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		// crypto/rand 失败是系统级故障，用时间戳兜底也不能让请求 ID 变空。
		return hex.EncodeToString([]byte(time.Now().UTC().Format(time.RFC3339Nano)))[:32]
	}
	return hex.EncodeToString(buf[:])
}

// ---------------------------------------------------------------------------
// 访问日志（脱敏）
// ---------------------------------------------------------------------------

// accessLog 是替换 gin.Logger 的访问日志：只记录定位问题必需的信息，并且
//   - 不打印任何请求头（Authorization / Cookie 一律不出现在日志里）；
//   - 查询串里出现的 token / password / code 等参数值统一替换成 ***；
//   - 带上 X-Request-ID，方便把用户投诉的请求和日志对齐。
//
// 用 gin.Logger 会原样打印 path?query，登录/邀请码/重置密码这类链接一旦被日志采集，
// 等价于把凭据写进磁盘。
func accessLog(resolver *ipResolver) gin.HandlerFunc {
	return func(c *gin.Context) {
		started := time.Now()
		path := ""
		query := ""
		method := ""
		if c.Request != nil && c.Request.URL != nil {
			path = c.Request.URL.Path
			query = redactQuery(c.Request.URL.RawQuery)
			method = c.Request.Method
		}
		c.Next()

		latency := time.Since(started)
		status := c.Writer.Status()
		size := c.Writer.Size()
		if size < 0 {
			size = 0
		}
		ua := ""
		ip := ""
		if c.Request != nil {
			ua = clipLog(c.Request.UserAgent(), maxLoggedUA)
			ip = resolver.ClientIP(c.Request)
		}
		target := path
		if query != "" {
			target += "?" + query
		}
		log.Printf("[api] %s %s %d %dB %s rid=%s ip=%s ua=%q",
			method, target, status, size, latency.Round(time.Microsecond),
			RequestID(c), ip, ua)
	}
}

// redactQuery 把敏感查询参数的值替换成 ***，并截断过长的查询串。
func redactQuery(raw string) string {
	if raw == "" {
		return ""
	}
	if len(raw) > maxLoggedQuery*8 {
		raw = raw[:maxLoggedQuery*8]
	}
	values, err := url.ParseQuery(raw)
	if err != nil {
		// 解析失败时不能原样回显（可能正是畸形的攻击载荷），只留长度。
		return "...(" + itoa(len(raw)) + " bytes)"
	}
	for key := range values {
		if sensitiveQueryKeys[strings.ToLower(key)] {
			values[key] = []string{"***"}
		}
	}
	out := values.Encode()
	if len(out) > maxLoggedQuery {
		out = out[:maxLoggedQuery] + "..."
	}
	return out
}

// itoa 是 strconv.Itoa 的极简替身，避免为了日志再引一个包。
func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// clipLog 按字符截断日志字段，并把控制字符换成空格（防日志注入）。
func clipLog(raw string, max int) string {
	raw = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, raw)
	if utf8.RuneCountInString(raw) <= max {
		return raw
	}
	runes := []rune(raw)
	return string(runes[:max]) + "..."
}

// ---------------------------------------------------------------------------
// 请求体大小限制
// ---------------------------------------------------------------------------

// bodyLimit 给请求体套上 http.MaxBytesReader：超限时读取会返回 *http.MaxBytesError，
// 由 bindJSON 翻译成 413；同时 Content-Length 明显超限的直接拒绝，连读都不读。
func bodyLimit(maxBytes int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request == nil || c.Request.Body == nil ||
			c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead {
			c.Next()
			return
		}
		limit := maxBytes
		if c.Request != nil && c.Request.URL != nil {
			switch {
			case strings.HasPrefix(c.Request.URL.Path, "/api/uploads"):
				limit = maxUploadBody
			case c.Request.URL.Path == "/api/admin/restore":
				limit = maxRestoreBody
			}
		}
		if limit > 0 && c.Request.ContentLength > limit {
			respondError(c, service.E(http.StatusRequestEntityTooLarge, "payload_too_large",
				"请求体超过 %d 字节上限", limit))
			return
		}
		if limit > 0 {
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
		}
		c.Next()
	}
}

// bindJSON 统一处理 JSON body：超限回 413，其它解析失败回 400。
// 返回 false 表示已经写过响应，调用方直接 return。
func bindJSON(c *gin.Context, dst any) bool {
	if err := c.ShouldBindJSON(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			respondError(c, service.E(http.StatusRequestEntityTooLarge, "payload_too_large",
				"请求体超过 %d 字节上限", maxErr.Limit))
			return false
		}
		respondError(c, service.BadRequest("请求格式不正确"))
		return false
	}
	return true
}

// bindJSONOptional 与 bindJSON 相同，但允许空 body（等价于全部字段走默认值）。
func bindJSONOptional(c *gin.Context, dst any) bool {
	if err := c.ShouldBindJSON(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return true
		}
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			respondError(c, service.E(http.StatusRequestEntityTooLarge, "payload_too_large",
				"请求体超过 %d 字节上限", maxErr.Limit))
			return false
		}
		respondError(c, service.BadRequest("请求格式不正确"))
		return false
	}
	return true
}

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

// cors 只放行配置里的 origin。
//
// 两条硬规则：
//  1. 未配置任何 origin 时一律不发放 CORS 头（默认拒绝），不再"没配就等于全放行"；
//  2. 绝不同时输出通配符 * 与 Access-Control-Allow-Credentials —— 那等于允许任意站点
//     带着用户 Cookie 读接口。配置里真写了 "*" 时，按回显 origin、但不带 credentials 处理。
func cors(origins []string) gin.HandlerFunc {
	allowed := make(map[string]bool, len(origins))
	wildcard := false
	for _, origin := range origins {
		origin = strings.TrimSpace(origin)
		if origin == "" {
			continue
		}
		if origin == "*" {
			wildcard = true
			continue
		}
		allowed[origin] = true
	}
	return func(c *gin.Context) {
		origin := strings.TrimSpace(c.GetHeader("Origin"))
		if origin != "" && (allowed[origin] || wildcard) {
			if wildcard && !allowed[origin] {
				// 通配符模式：回显 origin（因为带了 Vary/Credentials 的语义要求具体值），
				// 但不允许携带凭据。
				c.Header("Access-Control-Allow-Origin", origin)
			} else {
				c.Header("Access-Control-Allow-Origin", origin)
				c.Header("Access-Control-Allow-Credentials", "true")
			}
			c.Header("Vary", "Origin")
			c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Request-ID")
			c.Header("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
			c.Header("Access-Control-Max-Age", "600")
			c.Header("Access-Control-Expose-Headers", headerRequestID)
		}
		if c.Request.Method == http.MethodOptions {
			// 预检一律 204：没放行的 origin 也回 204 但没有 CORS 头，浏览器自己会拦。
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

// ---------------------------------------------------------------------------
// 客户端 IP
// ---------------------------------------------------------------------------

// ipResolver 解析「真实客户端 IP」：只有直连对端落在可信代理网段里才采信转发头。
//
// 不做这件事的话，限流按 IP 记账就形同虚设 —— 任何人塞一个 X-Forwarded-For 换 IP 就能绕过。
type ipResolver struct {
	trusted []*net.IPNet
}

// newIPResolver 解析 CIDR / 单 IP 列表；非法项忽略。
func newIPResolver(raw []string) *ipResolver {
	r := &ipResolver{}
	for _, item := range raw {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if !strings.Contains(item, "/") {
			if ip := net.ParseIP(item); ip != nil {
				bits := 32
				if ip.To4() == nil {
					bits = 128
				}
				item = item + "/" + itoa(bits)
			}
		}
		if _, network, err := net.ParseCIDR(item); err == nil {
			r.trusted = append(r.trusted, network)
		}
	}
	return r
}

// isTrusted 判断对端是否可信。
func (r *ipResolver) isTrusted(ip net.IP) bool {
	if r == nil || ip == nil {
		return false
	}
	for _, network := range r.trusted {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}

// ClientIP 返回用于限流与审计的客户端 IP：
//   - 直连对端不可信 → 直接用 RemoteAddr（忽略转发头）；
//   - 直连对端可信 → 从 X-Forwarded-For 右往左跳过可信跳，取第一个不可信地址；
//     全部可信时退到 X-Real-IP，再不行用最左一项。
func (r *ipResolver) ClientIP(req *http.Request) string {
	if req == nil {
		return ""
	}
	peer := hostOnly(req.RemoteAddr)
	peerIP := net.ParseIP(peer)
	if !r.isTrusted(peerIP) {
		return peer
	}

	// 波 K：CF 边缘会覆写 CF-Connecting-IP，直连对端可信时直接采信它——
	// 比逐跳剥 XFF 更稳：CF 边缘 IP 一个 PoP 就那几个，边缘不在可信列表时
	// 旧逻辑右往左停在边缘，注册日配额按边缘计数，同边缘用户互相误伤。
	if cf := strings.TrimSpace(req.Header.Get("Cf-Connecting-Ip")); cf != "" {
		if ip := net.ParseIP(cf); ip != nil {
			return ip.String()
		}
	}

	if raw := req.Header.Get("X-Forwarded-For"); raw != "" {
		parts := strings.Split(raw, ",")
		candidates := make([]string, 0, len(parts))
		for _, part := range parts {
			if ip := strings.TrimSpace(part); ip != "" {
				candidates = append(candidates, ip)
			}
		}
		for i := len(candidates) - 1; i >= 0; i-- {
			ip := net.ParseIP(candidates[i])
			if ip == nil {
				continue
			}
			if !r.isTrusted(ip) {
				return ip.String()
			}
		}
		if len(candidates) > 0 {
			return candidates[0]
		}
	}
	if real := strings.TrimSpace(req.Header.Get("X-Real-IP")); real != "" {
		if ip := net.ParseIP(real); ip != nil {
			return ip.String()
		}
	}
	return peer
}

// hostOnly 从 "ip:port" 里取出 IP 部分；解析失败时原样返回。
func hostOnly(remoteAddr string) string {
	remoteAddr = strings.TrimSpace(remoteAddr)
	if remoteAddr == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(remoteAddr); err == nil {
		return host
	}
	return strings.Trim(remoteAddr, "[]")
}
