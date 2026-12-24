package upload

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/deepteams/webp"
)

// makePNG 生成一张渐变 PNG，作为「合法图片」基线。
// 渐变而不是纯色：纯色图会被 PNG 压到极小，测不出大小上限的行为。
func makePNG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 180, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("生成测试 PNG 失败: %v", err)
	}
	return buf.Bytes()
}

// makeJPEG 生成一张合法 JPEG，用于验证 JPEG 分支与「重编码剥元数据」。
func makeJPEG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x % 256), G: 90, B: uint8(y % 256), A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatalf("生成测试 JPEG 失败: %v", err)
	}
	return buf.Bytes()
}

func TestNewStoreDefaults(t *testing.T) {
	s := NewStore("", 0)
	if s.UploadDir() != defaultDir {
		t.Errorf("默认目录 = %q，期望 %q", s.UploadDir(), defaultDir)
	}
	if s.MaxBytes() != DefaultMaxBytes {
		t.Errorf("默认上限 = %d，期望 %d", s.MaxBytes(), DefaultMaxBytes)
	}

	custom := NewStore("  /tmp/custom  ", 1024)
	if custom.UploadDir() != filepath.Clean("/tmp/custom") {
		t.Errorf("自定义目录未归一化: %q", custom.UploadDir())
	}
	if custom.MaxBytes() != 1024 {
		t.Errorf("自定义上限 = %d，期望 1024", custom.MaxBytes())
	}
}

func TestSavePNG(t *testing.T) {
	dir := t.TempDir()
	s := NewStore(dir, DefaultMaxBytes)

	res, err := s.Save("avatar", bytes.NewReader(makePNG(t, 32, 24)), "avatar.png")
	if err != nil {
		t.Fatalf("合法 PNG 应保存成功: %v", err)
	}
	if res.Width != 32 || res.Height != 24 {
		t.Errorf("尺寸 = %dx%d，期望 32x24", res.Width, res.Height)
	}
	if res.Bytes <= 0 {
		t.Errorf("落盘字节数应 > 0，实际 %d", res.Bytes)
	}
	// URL 前缀是前端拼 <img src> 的依据，必须是 /uploads/<kind>/<name>。
	if !strings.HasPrefix(res.URL, "/uploads/avatar/") {
		t.Errorf("URL = %q，缺少 /uploads/avatar/ 前缀", res.URL)
	}
	if !strings.HasSuffix(res.URL, ".webp") {
		t.Errorf("URL = %q，期望 .webp 扩展名", res.URL)
	}

	name := filepath.Base(res.URL)
	if !strings.HasPrefix(name, "avatar-") {
		t.Errorf("文件名 = %q，缺少 kind 前缀", name)
	}
	// uuid 是 36 字符（含 4 个连字符），前缀 + "-" + uuid + ".png"。
	if len(name) != len("avatar-")+36+len(".webp") {
		t.Errorf("文件名 %q 长度异常，期望 UUID 命名", name)
	}

	full := filepath.Join(dir, "avatar", name)
	info, err := os.Stat(full)
	if err != nil {
		t.Fatalf("落盘文件不存在: %v", err)
	}
	if info.Size() != res.Bytes {
		t.Errorf("落盘大小 %d 与返回值 %d 不一致", info.Size(), res.Bytes)
	}

	// 落盘内容必须仍是可解码 WebP（服务端重编码过）。
	f, err := os.Open(full)
	if err != nil {
		t.Fatalf("打开落盘文件失败: %v", err)
	}
	defer f.Close()
	cfg, format, err := image.DecodeConfig(f)
	if err != nil {
		t.Fatalf("落盘文件无法解码: %v", err)
	}
	if format != "webp" || cfg.Width != 32 || cfg.Height != 24 {
		t.Errorf("落盘图片 = %s %dx%d，期望 webp 32x24", format, cfg.Width, cfg.Height)
	}
}

func TestSaveJPEG(t *testing.T) {
	dir := t.TempDir()
	s := NewStore(dir, DefaultMaxBytes)

	res, err := s.Save("news-cover", bytes.NewReader(makeJPEG(t, 40, 20)), "cover.jpg")
	if err != nil {
		t.Fatalf("合法 JPEG 应保存成功: %v", err)
	}
	if res.Width != 40 || res.Height != 20 {
		t.Errorf("尺寸 = %dx%d，期望 40x20", res.Width, res.Height)
	}
	if !strings.HasPrefix(res.URL, "/uploads/news-cover/") {
		t.Errorf("URL = %q，缺少 /uploads/news-cover/ 前缀", res.URL)
	}
	if !strings.HasSuffix(res.URL, ".webp") {
		t.Errorf("URL = %q，期望 .webp 扩展名", res.URL)
	}
}

// TestSaveRejectsForgedExtension 覆盖最常见的绕过：文件名叫 .png，内容却是文本 / 别的格式。
func TestSaveRejectsForgedExtension(t *testing.T) {
	s := NewStore(t.TempDir(), DefaultMaxBytes)

	_, err := s.Save("avatar", strings.NewReader("<?php echo 1; ?>"), "shell.png")
	if !errors.Is(err, ErrUnsupportedType) {
		t.Fatalf("文本冒充 PNG 应返回 ErrUnsupportedType，实际: %v", err)
	}

	// 只有合法 PNG 魔数、没有完整像素数据：能过 DetectContentType，但过不了解码。
	corrupt := append([]byte("\x89PNG\r\n\x1a\n"), []byte("not-a-real-png-body")...)
	_, err = s.Save("avatar", bytes.NewReader(corrupt), "broken.png")
	if !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("伪造 PNG 文件头应返回 ErrInvalidImage，实际: %v", err)
	}
}

func TestSaveRejectsOversizedFile(t *testing.T) {
	// 上限压到 32 字节：任何合法 PNG 光是文件结构就超过这个数，行为稳定可复现。
	s := NewStore(t.TempDir(), 32)

	_, err := s.Save("avatar", bytes.NewReader(makePNG(t, 64, 64)), "big.png")
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("超过字节上限应返回 ErrTooLarge，实际: %v", err)
	}
}

func TestSaveRejectsOversizedDimensions(t *testing.T) {
	s := NewStore(t.TempDir(), DefaultMaxBytes)

	// 4097×1：字节数很小，但单边超过 4096，必须在解码前被挡下。
	_, err := s.Save("avatar", bytes.NewReader(makePNG(t, MaxDimension+1, 1)), "wide.png")
	if !errors.Is(err, ErrTooLargeDimension) {
		t.Fatalf("尺寸越界应返回 ErrTooLargeDimension，实际: %v", err)
	}
}

func TestSaveRejectsUnknownKind(t *testing.T) {
	s := NewStore(t.TempDir(), DefaultMaxBytes)
	pngData := makePNG(t, 8, 8)

	for _, kind := range []string{"", "avatar/../../etc", "../avatar", "video", "AVATAR"} {
		if _, err := s.Save(kind, bytes.NewReader(pngData), "x.png"); !errors.Is(err, ErrInvalidKind) {
			t.Errorf("kind=%q 应返回 ErrInvalidKind，实际: %v", kind, err)
		}
	}
}

// TestSaveRejectsNonAllowedFormats 明确锁住 SVG / GIF 两类被产品要求拒绝的格式。
// 波 P44 起 WebP 进白名单：伪造 RIFF 头改为断言「过类型闸、死在解码闸」
// （ErrInvalidImage），真 WebP 的正例见 TestSaveAcceptsWebP。
func TestSaveRejectsNonAllowedFormats(t *testing.T) {
	s := NewStore(t.TempDir(), DefaultMaxBytes)
	cases := map[string][]byte{
		"svg": []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`),
		"gif": []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"),
	}
	for name, data := range cases {
		if _, err := s.Save("avatar", bytes.NewReader(data), name+"."+name); !errors.Is(err, ErrUnsupportedType) {
			t.Errorf("%s 应被拒绝（ErrUnsupportedType），实际: %v", name, err)
		}
	}
	fakeWebP := []byte("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x30\x01\x00\x09\x00\x00\x02\x00\x34\x00")
	if _, err := s.Save("avatar", bytes.NewReader(fakeWebP), "webp.webp"); !errors.Is(err, ErrInvalidImage) {
		t.Errorf("伪造 WebP 应死在解码闸（ErrInvalidImage），实际: %v", err)
	}
}

// TestSaveMalformedWebPNoPanic 波 P44：98 字节截断 RIFF 头曾把进程打崩
// （deepteams/webp 解码器 panic，gin recovery 都没接住）。护栏后一律 400。
func TestSaveMalformedWebPNoPanic(t *testing.T) {
	s := NewStore(t.TempDir(), DefaultMaxBytes)
	malformed := []byte("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x30\x01\x00\x09\x00\x00\x02\x00\x34\x00")
	if _, err := s.Save("avatar", bytes.NewReader(malformed), "bad.webp"); err == nil {
		t.Error("畸形 WebP 应被拒绝")
	}
}

// TestSaveAcceptsWebP 波 P44：真 WebP 进白名单——解码、重编码、落盘 .webp 全通。
func TestSaveAcceptsWebP(t *testing.T) {
	s := NewStore(t.TempDir(), DefaultMaxBytes)
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	for y := 0; y < 16; y++ {
		for x := 0; x < 16; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x * 16), G: uint8(y * 16), B: 128, A: 255})
		}
	}
	enc, err := EncodeWebP(img, 88)
	if err != nil {
		t.Fatalf("测试数据编码失败: %v", err)
	}
	res, err := s.Save("avatar", bytes.NewReader(enc), "t.webp")
	if err != nil {
		t.Fatalf("真 WebP 应被接受，实际: %v", err)
	}
	if res.Width != 16 || res.Height != 16 {
		t.Errorf("尺寸应 16x16，实际 %dx%d", res.Width, res.Height)
	}
	if !strings.HasSuffix(res.URL, ".webp") {
		t.Errorf("落盘应为 .webp，实际: %s", res.URL)
	}
}

// TestSaveStripsEmbeddedMetadata 验证「重新编码」真的发生：
// 在 JPEG 的 COM 段塞一段标记，落盘文件里必须找不到它。
func TestSaveStripsEmbeddedMetadata(t *testing.T) {
	dir := t.TempDir()
	s := NewStore(dir, DefaultMaxBytes)

	raw := makeJPEG(t, 16, 16)
	payload := []byte("SECRET-EXIF")
	segment := []byte{0xFF, 0xFE, 0x00, 0x00}
	binary.BigEndian.PutUint16(segment[2:], uint16(len(payload)+2))
	segment = append(segment, payload...)

	// JPEG 以 SOI(FFD8) 开头，COM 段紧跟在后面即可被解码器跳过。
	injected := append([]byte{0xFF, 0xD8}, append(segment, raw[2:]...)...)
	if !bytes.Contains(injected, payload) {
		t.Fatal("测试数据注入失败")
	}

	res, err := s.Save("team-logo", bytes.NewReader(injected), "logo.jpg")
	if err != nil {
		t.Fatalf("带 COM 段的 JPEG 应保存成功: %v", err)
	}

	out, err := os.ReadFile(filepath.Join(dir, "team-logo", filepath.Base(res.URL)))
	if err != nil {
		t.Fatalf("读取落盘文件失败: %v", err)
	}
	if bytes.Contains(out, payload) {
		t.Error("落盘文件仍含注入的元数据，说明没有重新编码")
	}
	if _, err := webp.Decode(bytes.NewReader(out)); err != nil {
		t.Errorf("重编码后的 WebP 无法解码: %v", err)
	}
}

// TestSaveStaysInsideRoot 确认所有落盘路径都在上传根目录内，
// 即使调用方用了带分隔符的 kind（已被白名单挡住，这里验证兜底）。
// TestSaveWritesThumb 波 M：Save 除全图外还落一张 480 长边缩略图，
// URL 走 -thumb 约定路径；长边 < 480 的小图缩略图与原图同尺寸。
func TestSaveWritesThumb(t *testing.T) {
	dir := t.TempDir()
	s := NewStore(dir, 0)

	res, err := s.Save("avatar", bytes.NewReader(makePNG(t, 960, 480)), "avatar.png")
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if res.ThumbURL == "" {
		t.Fatal("ThumbURL 为空")
	}
	if !strings.HasSuffix(res.ThumbURL, "-thumb.webp") {
		t.Fatalf("ThumbURL 没走 -thumb 约定: %s", res.ThumbURL)
	}
	thumbData, err := os.ReadFile(filepath.Join(dir, "avatar", ThumbName(filepath.Base(res.URL))))
	if err != nil {
		t.Fatalf("缩略图没落盘: %v", err)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(thumbData))
	if err != nil {
		t.Fatalf("缩略图解码: %v", err)
	}
	if cfg.Width != ThumbMaxDimension || cfg.Height != ThumbMaxDimension/2 {
		t.Fatalf("缩略图尺寸 %dx%d，期望 %dx%d", cfg.Width, cfg.Height, ThumbMaxDimension, ThumbMaxDimension/2)
	}

	// 小图：长边不到 480，缩略图原尺寸落盘，不放大。
	small, err := s.Save("team-logo", bytes.NewReader(makePNG(t, 64, 64)), "logo.png")
	if err != nil {
		t.Fatalf("Save small: %v", err)
	}
	smallData, err := os.ReadFile(filepath.Join(dir, "team-logo", ThumbName(filepath.Base(small.URL))))
	if err != nil {
		t.Fatalf("小图缩略图没落盘: %v", err)
	}
	cfg, _, err = image.DecodeConfig(bytes.NewReader(smallData))
	if err != nil {
		t.Fatalf("小图缩略图解码: %v", err)
	}
	if cfg.Width != 64 || cfg.Height != 64 {
		t.Fatalf("小图缩略图被放大了: %dx%d", cfg.Width, cfg.Height)
	}
}

func TestSaveStaysInsideRoot(t *testing.T) {
	dir := t.TempDir()
	s := NewStore(dir, DefaultMaxBytes)

	res, err := s.Save("team-logo", bytes.NewReader(makePNG(t, 8, 8)), "logo.png")
	if err != nil {
		t.Fatalf("保存失败: %v", err)
	}
	full := filepath.Join(dir, "team-logo", filepath.Base(res.URL))
	rel, err := filepath.Rel(dir, full)
	if err != nil {
		t.Fatalf("计算相对路径失败: %v", err)
	}
	if strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		t.Errorf("落盘路径逃出了上传根目录: %q", rel)
	}
}
