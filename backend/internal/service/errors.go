package service

import (
	"errors"
	"fmt"
	"log"
	"net/http"

	"gorm.io/gorm"
)

// AppError 是可直接映射为 HTTP 响应的业务错误。
type AppError struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *AppError) Error() string { return e.Message }

// E 构造业务错误。
func E(status int, code, format string, args ...any) *AppError {
	msg := format
	if len(args) > 0 {
		msg = fmt.Sprintf(format, args...)
	}
	return &AppError{Status: status, Code: code, Message: msg}
}

func BadRequest(format string, args ...any) *AppError {
	return E(http.StatusBadRequest, "bad_request", format, args...)
}

func Unauthorized(format string, args ...any) *AppError {
	return E(http.StatusUnauthorized, "unauthorized", format, args...)
}

func Forbidden(format string, args ...any) *AppError {
	return E(http.StatusForbidden, "forbidden", format, args...)
}

func NotFound(format string, args ...any) *AppError {
	return E(http.StatusNotFound, "not_found", format, args...)
}

func Conflict(format string, args ...any) *AppError {
	return E(http.StatusConflict, "conflict", format, args...)
}

// AsAppError 把任意错误归一为 AppError。
func AsAppError(err error) *AppError {
	var appErr *AppError
	if errors.As(err, &appErr) {
		return appErr
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("记录不存在")
	}
	log.Printf("internal error: %v", err)
	return E(http.StatusInternalServerError, "internal", "服务器开小差了，请稍后重试")
}
