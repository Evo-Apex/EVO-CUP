package upload

// WebP 重编码与缩略图缩放：Save 与回填转化器（service.ConvertUploads）共用。
//
// 为什么单独一个文件：回填器要复用 Save 同一套缩放与画质约定，
// 两处各写一份 sooner or later 会在画质与尺寸上漂移。

import (
	"bytes"
	"image"
	"image/color"
	"path/filepath"
	"sort"
	"strings"

	"github.com/deepteams/webp"
)

const (
	// FullQuality 是全图 WebP 质量：88 肉眼几乎无损。
	FullQuality = 88
	// ThumbQuality 是缩略图 WebP 质量：比全图低一档，再省一点字节。
	ThumbQuality = 82
	// ThumbMaxDimension 是缩略图长边上限：480 够列表缩略与审核行看，
	// 放大看图走全图。
	ThumbMaxDimension = 480
	// thumbSuffix 是缩略图文件名后缀：<name>.webp → <name>-thumb.webp。
	thumbSuffix = "-thumb"
)

// EncodeWebP 把像素按给定质量重编码成 WebP（quality 是 webp 包的 float32 口径）。
func EncodeWebP(img image.Image, quality float32) ([]byte, error) {
	var buf bytes.Buffer
	if err := webp.Encode(&buf, img, &webp.EncoderOptions{Quality: quality}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// ThumbName 返回一张图片的缩略图文件名：avatar-x.webp → avatar-x-thumb.webp；
// 非 webp 原件（回填场景）先换掉扩展名再拼后缀。
func ThumbName(name string) string {
	base := strings.TrimSuffix(name, filepath.Ext(name))
	return base + thumbSuffix + ".webp"
}

// KindSubDirs 按字典序返回 kindDirs 的子目录名：回填器按它走目录，
// 字典序保证每次跑的报告顺序稳定、可对比。
func KindSubDirs() []string {
	names := make([]string, 0, len(kindDirs))
	for kind := range kindDirs {
		names = append(names, kind)
	}
	sort.Strings(names)
	return names
}

// ScaleMaxDimension 等比缩到长边不超过 maxDim；已经够小或 maxDim<=0 原样返回。
// 面积平均采样（box filter）：下采样比双线性稳，截图类图不闪边，也不引新依赖。
func ScaleMaxDimension(img image.Image, maxDim int) image.Image {
	bounds := img.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width <= 0 || height <= 0 || maxDim <= 0 {
		return img
	}
	longest := width
	if height > longest {
		longest = height
	}
	if longest <= maxDim {
		return img
	}
	scale := float64(maxDim) / float64(longest)
	tw := int(float64(width) * scale)
	th := int(float64(height) * scale)
	if tw < 1 {
		tw = 1
	}
	if th < 1 {
		th = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, tw, th))
	for ty := 0; ty < th; ty++ {
		sy0 := bounds.Min.Y + ty*height/th
		sy1 := bounds.Min.Y + (ty+1)*height/th
		if sy1 <= sy0 {
			sy1 = sy0 + 1
		}
		for tx := 0; tx < tw; tx++ {
			sx0 := bounds.Min.X + tx*width/tw
			sx1 := bounds.Min.X + (tx+1)*width/tw
			if sx1 <= sx0 {
				sx1 = sx0 + 1
			}
			var sumR, sumG, sumB, sumA uint64
			for y := sy0; y < sy1; y++ {
				for x := sx0; x < sx1; x++ {
					r, g, b, a := img.At(x, y).RGBA()
					sumR += uint64(r >> 8)
					sumG += uint64(g >> 8)
					sumB += uint64(b >> 8)
					sumA += uint64(a >> 8)
				}
			}
			area := uint64((sx1 - sx0) * (sy1 - sy0))
			if area == 0 {
				area = 1
			}
			dst.SetRGBA(tx, ty, color.RGBA{
				R: uint8(sumR / area),
				G: uint8(sumG / area),
				B: uint8(sumB / area),
				A: uint8(sumA / area),
			})
		}
	}
	return dst
}
