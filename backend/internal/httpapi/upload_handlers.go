package httpapi

import (
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"path"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/YtMour/ApexNexus/backend/internal/upload"
)

// uploadHandler 处理图片上传（用户头像 / 战队队徽 / 资讯封面）。
//
// 路由由 lead 统一挂载，本文件只提供处理方法。需要挂两条，缺一不可：
//
//	api.POST("/uploads", authRequired(svc), uploads.create)   // 写：multipart 上传
//	router.Static("/uploads", uploadStore.UploadDir())        // 读：把落盘目录当静态资源
//
// 注意 Static 必须挂在 Engine 上而不是 /api 分组里（公开路径是 /uploads/...），
// 且 nginx 的 /uploads/ 反代指向 api:8080，两边路径要对齐。
// 上传限流同样由 lead 在路由层加 —— 这里不做限流，
// 避免和全局令牌桶产生两套互不相干的配额。
type uploadHandler struct {
	svc   *service.Service
	store *upload.Store
}

// convertUploadsInput 是 POST /api/admin/uploads/convert 的入参：
// body 可选，dryRun=true 只算账不落盘不改库。
type convertUploadsInput struct {
	DryRun bool `json:"dryRun"`
}

// convert 是回填转化入口（波 M）：走一遍上传目录，老图转 webp、补缩略图、
// 改写库引用、删原件。幂等，重复跑安全；store 没接上时回 503。
func (h *uploadHandler) convert(c *gin.Context) {
	var in convertUploadsInput
	_ = c.ShouldBindJSON(&in) // body 可选：裸 POST 就是真跑
	if h.store == nil {
		respondError(c, service.E(http.StatusInternalServerError, "internal", "上传服务未配置"))
		return
	}
	report, err := h.svc.ConvertUploads(h.store.UploadDir(), in.DryRun)
	if err != nil {
		respondError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": report})
}

// create 接收 multipart 的 file 字段并落盘。
//
// 用 MultipartReader 流式读取，而不是 c.FormFile / c.SaveUploadedFile：
// 后者会先把整个 part 缓冲进内存或临时文件，在这个链路上等于让攻击者免费多拿一份缓冲。
// upload.Store 自己按上限截断读取，所以这里只负责「找到 file 字段」。
func (h *uploadHandler) create(c *gin.Context) {
	// main 里 store 由配置构造；万一没接上，明确回 500 而不是 panic。
	if h.store == nil {
		respondError(c, service.E(http.StatusInternalServerError, "internal", "上传服务未配置"))
		return
	}

	kind := strings.TrimSpace(c.Query("kind"))
	if kind == "" {
		respondError(c, service.BadRequest("缺少上传类型参数 kind"))
		return
	}

	reader, err := c.Request.MultipartReader()
	if err != nil {
		// 不是 multipart/form-data：415 比 400 更准确，前端能据此换上传方式。
		respondError(c, service.E(http.StatusUnsupportedMediaType, "unsupported_media_type",
			"请使用 multipart/form-data 上传"))
		return
	}

	part, err := nextFilePart(reader)
	if err != nil {
		respondError(c, h.multipartError(err))
		return
	}
	if part == nil {
		respondError(c, service.BadRequest("缺少文件字段 file"))
		return
	}
	defer func() { _ = part.Close() }()

	res, err := h.store.Save(kind, part, part.FileName())
	if err != nil {
		respondError(c, h.mapError(err))
		return
	}

	// 审计旁路：记录谁传了什么、多大。Detail 里带上 URL，方便事后按时间点回溯文件。
	h.svc.RecordAudit(currentUser(c), "upload.create", "upload", path.Base(res.URL),
		fmt.Sprintf("%s %dx%d %dB", res.URL, res.Width, res.Height, res.Bytes))

	respondOK(c, http.StatusCreated, res)
}

// nextFilePart 在 multipart 流里找到名为 file 的字段。
// 其它字段直接 Close 丢弃（Part.Close 会消化掉剩余内容，不会卡住后续 part）。
func nextFilePart(r *multipart.Reader) (*multipart.Part, error) {
	for {
		part, err := r.NextPart()
		if errors.Is(err, io.EOF) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if part.FormName() == "file" {
			return part, nil
		}
		_ = part.Close()
	}
}

// multipartError 把「解析 multipart 失败」映射成 413 / 400。
// 外层 http.MaxBytesReader 触发时是 *http.MaxBytesError，必须回 413，
// 否则超限上传会被记成「格式错误」，前端提示会误导用户去改文件格式。
func (h *uploadHandler) multipartError(err error) error {
	var maxErr *http.MaxBytesError
	if errors.As(err, &maxErr) {
		return service.E(http.StatusRequestEntityTooLarge, "payload_too_large",
			"请求体超过 %d 字节上限", h.store.MaxBytes())
	}
	return service.BadRequest("上传请求格式不正确")
}

// mapError 把 upload 包的哨兵错误映射成统一错误信封：
// 413 超限 / 415 类型不支持 / 400 其余客户端问题 / 500 未知错误。
func (h *uploadHandler) mapError(err error) error {
	switch {
	case errors.Is(err, upload.ErrTooLarge):
		return service.E(http.StatusRequestEntityTooLarge, "payload_too_large",
			"图片超过 %d 字节上限", h.store.MaxBytes())
	case errors.Is(err, upload.ErrUnsupportedType):
		return service.E(http.StatusUnsupportedMediaType, "unsupported_media_type",
			"仅支持 JPEG/PNG 图片（SVG/GIF/WebP 不予接收）")
	case errors.Is(err, upload.ErrInvalidKind):
		return service.BadRequest("kind 只能是 avatar / team-logo / news-cover / rank-proof / history-rank / announce")
	case errors.Is(err, upload.ErrTooLargeDimension):
		return service.BadRequest("图片尺寸不能超过 %d×%d 像素", upload.MaxDimension, upload.MaxDimension)
	case errors.Is(err, upload.ErrInvalidImage):
		return service.BadRequest("图片内容无法解析，请重新导出后上传")
	default:
		// 未知错误（磁盘满、权限不足等）交给 respondError 记日志并回 500 信封，
		// 不把内部路径/系统错误原文暴露给客户端。
		return err
	}
}
