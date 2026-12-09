package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/service"
)

const (
	ctxUser = "apexnexus.user"
)

// respondOK 统一成功响应包装。
func respondOK(c *gin.Context, status int, data any) {
	c.JSON(status, gin.H{"data": data})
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
