package captcha

import (
	"fmt"
	"math/rand"
	"strings"
	"time"
)

// 验证码画布参数：190×64 是「5 位数字 + 留白」的舒服尺寸，
// 前端按 <img> 原尺寸渲染即可，不需要额外缩放。
const (
	svgWidth      = 190
	svgHeight     = 64
	glyphWidth    = 30
	glyphHeight   = 48
	glyphGap      = 4
	glyphMargin   = 6
	segmentWidth  = 6
	segmentRadius = 2
)

// 7 段数码管的段位定义：a 上 / b 右上 / c 右下 / d 下 / e 左下 / f 左上 / g 中。
// 用位掩码表达，digit 到段的映射见 digitSegments。
const (
	segA = 1 << iota
	segB
	segC
	segD
	segE
	segF
	segG
)

var digitSegments = [10]int{
	segA | segB | segC | segD | segE | segF,        // 0
	segB | segC,                                    // 1
	segA | segB | segD | segE | segG,               // 2
	segA | segB | segC | segD | segG,               // 3
	segB | segC | segF | segG,                      // 4
	segA | segC | segD | segF | segG,               // 5
	segA | segC | segD | segE | segF | segG,        // 6
	segA | segB | segC,                             // 7
	segA | segB | segC | segD | segE | segF | segG, // 8
	segA | segB | segC | segD | segF | segG,        // 9
}

// RenderSVG 把验证码渲染成一段自带噪点的 SVG。
//
// 每个字符单独一组 transform（旋转 + 位移），噪点与干扰线随机；
// 随机源每次新建（以纳秒时间播种），避免全局 rand 的锁竞争。
func RenderSVG(code string) string {
	rng := rand.New(rand.NewSource(time.Now().UnixNano()))

	var b strings.Builder
	b.Grow(4096)
	fmt.Fprintf(&b, `<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" role="img" aria-label="注册验证码">`,
		svgWidth, svgHeight, svgWidth, svgHeight)

	// 背景：深色底与站点暗色主题一致，避免白底在暗色页面上突兀。
	fmt.Fprintf(&b, `<rect width="%d" height="%d" fill="#0d1117"/>`, svgWidth, svgHeight)
	for i := 0; i < 6; i++ {
		fmt.Fprintf(&b, `<line x1="%d" y1="%d" x2="%d" y2="%d" stroke="#1c2431" stroke-width="1"/>`,
			rng.Intn(svgWidth), rng.Intn(svgHeight), rng.Intn(svgWidth), rng.Intn(svgHeight))
	}

	// 干扰线：横穿画面，颜色压得很暗，只提高机器分割难度，不抢数字的对比度。
	noiseColors := []string{"#39424f", "#2a3341", "#4b5563"}
	for i := 0; i < 4; i++ {
		color := noiseColors[rng.Intn(len(noiseColors))]
		x1 := rng.Intn(40) - 10
		y1 := rng.Intn(svgHeight)
		x2 := svgWidth - rng.Intn(40) + 10
		y2 := rng.Intn(svgHeight)
		fmt.Fprintf(&b, `<line x1="%d" y1="%d" x2="%d" y2="%d" stroke="%s" stroke-width="%.1f" opacity="0.55"/>`,
			x1, y1, x2, y2, color, 0.8+rng.Float64()*1.2)
	}

	runes := []rune(code)
	totalWidth := len(runes)*glyphWidth + (len(runes)-1)*glyphGap
	startX := (svgWidth - totalWidth) / 2
	baseY := (svgHeight - glyphHeight) / 2

	palette := []string{"#e8eaed", "#f2f4f8", "#ffd7c2", "#c9d7ff"}
	for i, ch := range runes {
		if ch < '0' || ch > '9' {
			continue
		}
		ox := startX + i*(glyphWidth+glyphGap)
		oy := baseY + rng.Intn(7) - 3
		angle := float64(rng.Intn(17) - 8)
		color := palette[(i+rng.Intn(len(palette)))%len(palette)]
		cx := float64(ox) + glyphWidth/2
		cy := float64(oy) + glyphHeight/2
		fmt.Fprintf(&b, `<g transform="translate(%d,%d) rotate(%.1f %.1f %.1f)">`,
			rng.Intn(5)-2, rng.Intn(7)-3, angle, cx, cy)
		drawGlyph(&b, ch, ox, oy, color)
		b.WriteString(`</g>`)
	}

	// 噪点：撒在数字之后，让「割裂感」覆盖整个画面。
	for i := 0; i < 60; i++ {
		x := rng.Intn(svgWidth)
		y := rng.Intn(svgHeight)
		opacity := 0.25 + rng.Float64()*0.45
		fmt.Fprintf(&b, `<rect x="%d" y="%d" width="%.1f" height="%.1f" fill="#8b95a5" opacity="%.2f"/>`,
			x, y, 0.8+rng.Float64()*1.4, 0.8+rng.Float64()*1.4, opacity)
	}

	b.WriteString(`</svg>`)
	return b.String()
}

// drawGlyph 按 7 段布局画一个数字。
func drawGlyph(b *strings.Builder, ch rune, ox, oy int, color string) {
	mask := digitSegments[int(ch-'0')]
	// 段与段之间留 1px 缝，视觉上更像数码管而不是实心块。
	horizontalLen := glyphWidth - 2*glyphMargin
	verticalLen := (glyphHeight-2*glyphMargin-segmentWidth)/2 - 1

	rect := func(x, y, w, h int) {
		fmt.Fprintf(b, `<rect x="%d" y="%d" width="%d" height="%d" rx="%d" fill="%s"/>`,
			x, y, w, h, segmentRadius, color)
	}

	if mask&segA != 0 {
		rect(ox+glyphMargin, oy+glyphMargin, horizontalLen, segmentWidth)
	}
	if mask&segG != 0 {
		rect(ox+glyphMargin, oy+(glyphHeight-segmentWidth)/2, horizontalLen, segmentWidth)
	}
	if mask&segD != 0 {
		rect(ox+glyphMargin, oy+glyphHeight-glyphMargin-segmentWidth, horizontalLen, segmentWidth)
	}
	if mask&segF != 0 {
		rect(ox+glyphMargin, oy+glyphMargin+segmentWidth, segmentWidth, verticalLen)
	}
	if mask&segB != 0 {
		rect(ox+glyphWidth-glyphMargin-segmentWidth, oy+glyphMargin+segmentWidth, segmentWidth, verticalLen)
	}
	if mask&segE != 0 {
		rect(ox+glyphMargin, oy+glyphHeight/2+segmentWidth/2+1, segmentWidth, verticalLen)
	}
	if mask&segC != 0 {
		rect(ox+glyphWidth-glyphMargin-segmentWidth, oy+glyphHeight/2+segmentWidth/2+1, segmentWidth, verticalLen)
	}
}
