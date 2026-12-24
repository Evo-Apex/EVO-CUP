// Package upload 负责把用户上传的图片安全地落盘成可公开访问的静态资源。
//
// 设计上只信任「解码后的像素」，不信任任何客户端提供的元信息：
//   - 扩展名 / Content-Type 都可能被伪造，所以用 http.DetectContentType + image.Decode 双重校验；
//   - 原文件里可能带 EXIF（GPS、设备序列号）或夹带脚本，所以一律重新编码后落盘；
//   - 文件名完全由服务端生成，客户端文件名不参与路径拼接，从根上避免路径穿越与覆盖。
package upload

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	// 解码器注册副作用：image.Decode / DecodeConfig 按注册表找解码器，
	// 没有这两行 blank import，PNG / JPEG 输入会直接「无法解析」。
	_ "image/jpeg"
	_ "image/png"

	"github.com/google/uuid"
)

const (
	// DefaultMaxBytes 是单文件默认上限（2 MB）。社区站的头像 / 队徽 / 封面
	// 在这个量级内足够清晰；再大只会拖慢首屏并给磁盘和带宽添压力。
	DefaultMaxBytes int64 = 2 << 20

	// MaxDimension 是解码后的单边像素上限。
	// 只限制字节数不够：几 KB 的 PNG 可以解出上亿像素（解压炸弹），
	// 解码内存约等于 宽 × 高 × 4 字节，所以必须在解码前先卡尺寸。
	MaxDimension = 4096

	// defaultPublicPrefix 是静态资源的对外路径前缀，与 nginx / 路由挂载保持一致。
	defaultPublicPrefix = "/uploads"

	// defaultDir 与 config 的默认值保持一致，方便单独使用本包时也能工作。
	defaultDir = "uploads"
)

// 允许的上传类型。白名单而非黑名单：新增类型必须显式改这里，
// 避免「传个任意 kind 就在磁盘上开任意子目录」。
var kindDirs = map[string]string{
	"avatar":     "avatar",     // 用户头像
	"team-logo":  "team-logo",  // 战队队徽
	"news-cover": "news-cover", // 资讯封面
	// 审核材料：上赛季排位图 / 历史段位图分开存，后台按目录归档、便于人工比对。
	"rank-proof":   "rank-proof",   // 上赛季排位数据图
	"history-rank": "history-rank", // 历史段位数据图
	"announce":     "announce",     // 公告正文粘贴图（波 O）
}

// 可被调用方用 errors.Is 判定的哨兵错误，httpapi 依赖它们做 413/400/415 映射。
var (
	ErrTooLarge          = errors.New("upload: 文件超过大小上限")
	ErrUnsupportedType   = errors.New("upload: 仅支持 JPEG/PNG 图片")
	ErrInvalidImage      = errors.New("upload: 图片内容无法解析")
	ErrTooLargeDimension = errors.New("upload: 图片尺寸超过上限")
	ErrInvalidKind       = errors.New("upload: 上传类型不在白名单内")
)

// Result 是上传成功后的落地信息，直接作为接口响应体。
type Result struct {
	URL    string `json:"url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Bytes  int64  `json:"bytes"`
	// ThumbURL 是 480 长边缩略图的公开路径（波 M）；缩略图写失败时为空串，
	// 前端按约定路径回退全图，不致裂图。
	ThumbURL string `json:"thumbUrl"`
}

// Store 把图片写到 dir 下的 kind 子目录，并返回可公开访问的 URL。
//
// dir 是上传根目录（容器里通常是挂载卷），maxBytes 是单个文件的字节上限。
type Store struct {
	dir          string
	maxBytes     int64
	publicPrefix string
}

// NewStore 构造上传存储。dir 为空、maxBytes <= 0 时回落到默认值，
// 这样 main 里少写分支，也不会因为一个空环境变量把上传功能整体打挂。
func NewStore(dir string, maxBytes int64) *Store {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		dir = defaultDir
	}
	if maxBytes <= 0 {
		maxBytes = DefaultMaxBytes
	}
	return &Store{
		dir:          filepath.Clean(dir),
		maxBytes:     maxBytes,
		publicPrefix: defaultPublicPrefix,
	}
}

// UploadDir 返回上传根目录，供 main 建目录 / 路由挂静态文件时使用。
func (s *Store) UploadDir() string { return s.dir }

// MaxBytes 返回单文件字节上限，供 HTTP 层做前置 Content-Length 检查与文档展示。
func (s *Store) MaxBytes() int64 { return s.maxBytes }

// Save 校验并保存一张图片。
//
// filename 只用于日志/审计语义，绝不参与路径拼接：真正的文件名是
// 「kind 前缀 + UUID + 按解码结果决定的扩展名」，保证不可预测、不可覆盖。
//
// 流程刻意分成「读 → 嗅探 → 解码头 → 整图解码 → 重编码」五步，
// 任何一步都不信任上一步的字符串结论：客户端可以同时伪造扩展名和 Content-Type，
// 但伪造不了能被 image.Decode 解出来的像素。
func (s *Store) Save(kind string, r io.Reader, filename string) (result Result, err error) {
	// 波 P44 护栏：第三方 webp 解码器对畸形输入会 panic（98 字节截断
	// RIFF 头直接打崩进程）。上传路径的 panic 不该是 500 更不该是重启——
	// 一律按「无效图片」400 处理。命名返回值给 recover 一条退路。
	defer func() {
		if recovered := recover(); recovered != nil {
			result = Result{}
			err = ErrInvalidImage
		}
	}()
	subdir, ok := kindDirs[kind]
	if !ok {
		return Result{}, ErrInvalidKind
	}
	_ = filename // 明确不使用：保留参数是为了调用方语义清晰与后续审计扩展。

	// 多读 1 字节用来区分「刚好等于上限」和「超限」；
	// LimitReader 同时保证即使对方无限灌流，这里的内存占用也只到 maxBytes+1。
	raw, err := io.ReadAll(io.LimitReader(r, s.maxBytes+1))
	if err != nil {
		// 外层 http.MaxBytesReader 会更早触发：同样按「文件过大」返回 413，
		// 而不是把客户端的超限请求记成服务端 500。
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return Result{}, ErrTooLarge
		}
		return Result{}, fmt.Errorf("读取上传内容: %w", err)
	}
	if int64(len(raw)) > s.maxBytes {
		return Result{}, ErrTooLarge
	}
	if len(raw) == 0 {
		return Result{}, ErrInvalidImage
	}

	// 第一道：按魔数判断真实类型。JPEG/PNG/WebP 能过；
	// SVG（可带脚本）、GIF（动图无压缩收益）一律拒绝。
	// WebP（波 P44）：deepteams/webp 在 init 里 image.RegisterFormat，
	// 下面 DecodeConfig/Decode 走标准注册表自动认它，白名单放行即可。
	sniffed := http.DetectContentType(raw)
	if sniffed != "image/png" && sniffed != "image/jpeg" && sniffed != "image/webp" {
		return Result{}, ErrUnsupportedType
	}
	// WebP 预检（波 P44）：第三方解码器对畸形输入会 fatal throw——
	// recover 接不住，gin 中间件也接不住，进程直接重启。
	// 先手工走一遍 RIFF 尺寸 / chunk 边界 / 内帧帧头，把这一类挡在解码前。
	if sniffed == "image/webp" && !webpStructurallyOK(raw) {
		return Result{}, ErrInvalidImage
	}

	// 第二道：先只解头拿尺寸。解压炸弹的典型形态是「文件很小、像素巨大」，
	// 先看宽高再决定要不要整图解码，能把内存风险挡在分配之前。
	cfg, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return Result{}, ErrInvalidImage
	}
	if format != "png" && format != "jpeg" && format != "webp" {
		return Result{}, ErrUnsupportedType
	}
	if cfg.Width <= 0 || cfg.Height <= 0 {
		return Result{}, ErrInvalidImage
	}
	if cfg.Width > MaxDimension || cfg.Height > MaxDimension {
		return Result{}, ErrTooLargeDimension
	}

	// 第三道：真正解码。只有解码成功才能说明像素数据完整，不是只有合法文件头。
	img, decodedFormat, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return Result{}, ErrInvalidImage
	}
	// 文件头骗不了 DecodeConfig，但两者不一致说明文件被拼接/篡改过，直接拒绝。
	if decodedFormat != format {
		return Result{}, ErrInvalidImage
	}
	bounds := img.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	// 解码头之后再审一次：以实际解码出的尺寸为准，不依赖头部声明。
	if width > MaxDimension || height > MaxDimension {
		return Result{}, ErrTooLargeDimension
	}

	// 重新编码：只保留像素，EXIF/GPS/ICC 之外的夹带数据（以及图片尾部的附加内容）
	// 全部被丢掉，再统一压成 WebP——同画质下体积只有 PNG 的零头、JPEG 的七八成，
	// 头像 / 队徽 / 审核截图这类小图收益最大；质量 88 肉眼几乎无损。
	// 落盘扩展名一律 .webp（老文件不动，静态服务按原扩展名照发）。
	encoded, err := EncodeWebP(img, FullQuality)
	if err != nil {
		return Result{}, fmt.Errorf("重新编码 WebP: %w", err)
	}
	ext := ".webp"

	// 文件名完全服务端生成：UUID 不可猜测（防止遍历他人上传），
	// 前缀按 kind 区分（便于运维按类型清理与统计）。
	name := kind + "-" + uuid.NewString() + ext

	dir := filepath.Join(s.dir, subdir)
	// 白名单已经挡住了绝大多数穿越输入，这里再校验一次最终路径仍在根目录内：
	// 纵深防御，避免以后有人把 kindDirs 改成可配置后引入漏洞。
	if err := ensureWithin(s.dir, dir); err != nil {
		return Result{}, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Result{}, fmt.Errorf("创建上传目录: %w", err)
	}
	if err := writeFileAtomic(dir, name, encoded); err != nil {
		return Result{}, err
	}

	// 缩略图（波 M）：480 长边、质量 82、同目录 <name>-thumb.webp。
	// 列表与审核行读它，放大看图读全图；写失败不连累整次上传——
	// 全图已经落盘，缩略图缺了前端按约定回退全图即可。
	thumbURL := ""
	thumbData, thumbErr := EncodeWebP(ScaleMaxDimension(img, ThumbMaxDimension), ThumbQuality)
	if thumbErr == nil {
		thumbErr = writeFileAtomic(dir, ThumbName(name), thumbData)
	}
	if thumbErr == nil {
		thumbURL = s.publicPrefix + "/" + subdir + "/" + ThumbName(name)
	}

	return Result{
		URL:      s.publicPrefix + "/" + subdir + "/" + name,
		Width:    width,
		Height:   height,
		Bytes:    int64(len(encoded)),
		ThumbURL: thumbURL,
	}, nil
}

// webpStructurallyOK 手工校验 WebP 容器：RIFF 尺寸一致、每个 chunk 不越界、
// 内帧帧头合法（VP8 起始码 9D 01 2A / VP8L 签名 2F）。
// 存在的理由：deepteams/webp 解码器对畸形输入会 panic 到 runtime.throw
// （98 字节截断 RIFF 头实测打崩进程），recover 兜不住，只能事前验。
func webpStructurallyOK(raw []byte) bool {
	if len(raw) < 12 {
		return false
	}
	if string(raw[0:4]) != "RIFF" || string(raw[8:12]) != "WEBP" {
		return false
	}
	declared := int(binary.LittleEndian.Uint32(raw[4:8])) + 8
	if declared < 12 || declared > len(raw) {
		return false
	}
	pos := 12
	for pos+8 <= declared {
		fourcc := string(raw[pos : pos+4])
		size := int(binary.LittleEndian.Uint32(raw[pos+4 : pos+8]))
		if fourcc == "VP8X" {
			// 扩展格式：尺寸是 24 位小端（第 4-6 字节），第 7 字节是 flags。
			size = int(raw[pos+4]) | int(raw[pos+5])<<8 | int(raw[pos+6])<<16
		}
		data := pos + 8
		if data+size > len(raw) {
			return false
		}
		switch fourcc {
		case "VP8 ":
			// 有损帧：帧标记 9D 01 2A。注意不保证在 data[0]——deepteams
			// 编码器会在前面垫 3 字节前缀（实测标记落在 data[3]），
			// 所以在前 8 字节窗口内找。畸形文件（截断 RIFF / 乱码 chunk）
			// 窗口内没有标记，照样拦下。
			if size < 7 {
				return false
			}
			window := size - 3
			if window > 8 {
				window = 8
			}
			found := false
			for i := 0; i <= window-3; i++ {
				if raw[data+i] == 0x9D && raw[data+i+1] == 0x01 && raw[data+i+2] == 0x2A {
					found = true
					break
				}
			}
			if !found {
				return false
			}
		case "VP8L":
			// 无损帧：签名字节 0x2F。
			if size < 5 || raw[data] != 0x2F {
				return false
			}
		case "VP8X", "ANIM", "ALPH", "ICCP":
			// 容器 / 辅助 chunk：继续走。
		default:
			// 不认识的 chunk 类型：不赌解码器的容错。
			return false
		}
		pos = data + size
		if size%2 == 1 {
			pos++ // chunk 按偶数字节补齐。
		}
	}
	return true
}

// ensureWithin 判断 target 是否确实位于 root 内（含等于 root）。
// 用 filepath.Rel 而不是字符串前缀：前缀比较会把 /uploads-evil 误判成 /uploads 的子路径。
func ensureWithin(root, target string) error {
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return fmt.Errorf("解析上传根目录: %w", err)
	}
	absTarget, err := filepath.Abs(target)
	if err != nil {
		return fmt.Errorf("解析上传子目录: %w", err)
	}
	rel, err := filepath.Rel(absRoot, absTarget)
	if err != nil {
		return fmt.Errorf("校验上传路径: %w", err)
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || filepath.IsAbs(rel) {
		return fmt.Errorf("upload: 非法上传路径 %q", target)
	}
	return nil
}

// writeFileAtomic 先写临时文件再 rename。
//
// 为什么要多这一步：静态目录可能被 nginx / 反向代理直接读取，
// 直接写目标文件会让并发读者看到「只写了一半」的图片；rename 在同一文件系统内是原子的。
func writeFileAtomic(dir, name string, data []byte) error {
	tmp, err := os.CreateTemp(dir, ".upload-*")
	if err != nil {
		return fmt.Errorf("创建临时文件: %w", err)
	}
	tmpName := tmp.Name()
	// 失败路径统一清理；成功 rename 后把 tmp 置空，避免删掉已经发布出去的文件。
	committed := false
	defer func() {
		if !committed {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		return fmt.Errorf("写入临时文件: %w", err)
	}
	// CreateTemp 默认 0600；静态文件要给同机其它进程（备份/清理脚本）可读。
	if err := tmp.Chmod(0o644); err != nil {
		return fmt.Errorf("设置文件权限: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("关闭临时文件: %w", err)
	}
	if err := os.Rename(tmpName, filepath.Join(dir, name)); err != nil {
		return fmt.Errorf("发布上传文件: %w", err)
	}
	committed = true
	return nil
}
