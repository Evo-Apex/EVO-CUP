package httpapi

import (
	"encoding/json"
	"fmt"
	"hash/fnv"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

const (
	ctxUser = "apexnexus.user"

	// publicCacheControl 是公开只读接口的缓存策略：
	// 允许代理/浏览器把响应存 0 秒但可复用 5 秒（stale-while-revalidate），
	// 配合 ETag 让重复抓取退化成 304 —— 对爬虫和刷新狂魔都省带宽。
	publicCacheControl = "public, max-age=0, stale-while-revalidate=5"
)

// respondOK 统一成功响应包装。
func respondOK(c *gin.Context, status int, data any) {
	c.JSON(status, gin.H{"data": data})
}

// respondPublicJSON 是公开只读接口的成功响应：在统一信封里加弱 ETag 与 Cache-Control。
//
// 只用于「与登录态无关」的接口（列表 / 积分榜 / 资讯），响应内容对所有人一致，
// 才能安全地被任何中间缓存复用。带 myRegistration / liked 这类个性化字段的接口禁止使用。
//
// If-None-Match 命中时回 304 且不带 body —— 这是防爬最划算的一层：
// 抓取方每次仍要发请求，但省掉整包 JSON 的序列化与传输。
func respondPublicJSON(c *gin.Context, status int, data any) {
	body, err := json.Marshal(gin.H{"data": data})
	if err != nil {
		respondError(c, service.E(http.StatusInternalServerError, "internal", "响应序列化失败"))
		return
	}
	etag := weakETag(body)

	header := c.Writer.Header()
	header.Set("ETag", etag)
	header.Set("Cache-Control", publicCacheControl)

	if etagMatches(c.GetHeader("If-None-Match"), etag) {
		c.Status(http.StatusNotModified)
		return
	}
	c.Data(status, "application/json; charset=utf-8", body)
}

// weakETag 用 fnv-1a 生成弱校验和。没必要用 SHA-256：这里只需要「内容变了要不同」，
// 而不是抗碰撞的密码学保证，fnv 在 4 KB 量级的 JSON 上快一个数量级。
func weakETag(body []byte) string {
	h := fnv.New64a()
	_, _ = h.Write(body)
	return fmt.Sprintf(`W/"%x"`, h.Sum64())
}

// etagMatches 判断 If-None-Match 是否命中当前 ETag。
// 支持 `*`、逗号分隔的多个值，以及 W/ 前缀的弱比较（RFC 7232 §2.3.2）。
func etagMatches(ifNoneMatch, etag string) bool {
	ifNoneMatch = strings.TrimSpace(ifNoneMatch)
	if ifNoneMatch == "" || etag == "" {
		return false
	}
	if ifNoneMatch == "*" {
		return true
	}
	target := strings.TrimPrefix(strings.TrimSpace(etag), "W/")
	for _, candidate := range strings.Split(ifNoneMatch, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "" {
			continue
		}
		if candidate == "*" {
			return true
		}
		if strings.TrimPrefix(candidate, "W/") == target {
			return true
		}
	}
	return false
}

// respondError 统一错误响应包装。
func respondError(c *gin.Context, err error) {
	appErr := service.AsAppError(err)
	c.AbortWithStatusJSON(appErr.Status, gin.H{
		"error": gin.H{"code": appErr.Code, "message": appErr.Message},
	})
}

// currentUser 读取鉴权中间件写入的用户。
func currentUser(c *gin.Context) *model.User {
	v, ok := c.Get(ctxUser)
	if !ok {
		return nil
	}
	user, _ := v.(*model.User)
	return user
}

// pathID 读取必填路径参数。
func pathID(c *gin.Context, name string) (string, bool) {
	id := c.Param(name)
	if id == "" {
		respondError(c, service.BadRequest("缺少路径参数 %s", name))
		return "", false
	}
	return id, true
}

// queryInt 读取可选整数查询参数，缺省或非法时回落到默认值。
func queryInt(c *gin.Context, name string, def int) int {
	raw := strings.TrimSpace(c.Query(name))
	if raw == "" {
		return def
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return def
	}
	return value
}

// rawJSON 仅在需要透传 data 的 SSE / 调试场景使用。
func noContent(c *gin.Context) {
	c.Status(http.StatusNoContent)
}
