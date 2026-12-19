package service

// 已存储图片的回填转化（波 M）：上传包从写入那天起落 webp + 缩略图，
// 但更早落盘的老文件（png / jpeg 原件，以及有缩略图之前的 webp）
// 要追平同一标准，否则磁盘上两套格式混着、列表永远在读全图。
//
// 约定与 upload 包完全一致：
//   - 非 webp 原件重编码为 webp（同基名换扩展名），DB 引用同步改写，原件删除；
//   - 缺缩略图的文件补一张 480 长边的 <name>-thumb.webp；
//   - 幂等：webp 且已有缩略图的文件跳过，重复跑安全。
//
// 入口是后台端点 POST /api/admin/uploads/convert（dryRun 只报账不落盘），
// 不走启动钩子：转化要动库与盘，放在运营手里按一次才放心。

import (
	"bytes"
	"image"
	"os"
	"path/filepath"
	"strings"

	"github.com/deepteams/webp"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/upload"
)

// UploadConvertReport 是回填转化器一轮的账目。
type UploadConvertReport struct {
	Scanned    int `json:"scanned"`
	Converted  int `json:"converted"`
	ThumbAdded int `json:"thumbAdded"`
	Deleted    int `json:"deleted"`
	Rewrites   int `json:"rewrites"`
	Skipped    int `json:"skipped"`
	// Verified 是解码复核通过数：新 webp 与缩略图落盘后再解一次、
	// 宽高与原图（或缩放目标）一致才记账，复核不过不改写不删原件。
	Verified int      `json:"verified"`
	Failed   []string `json:"failed"`
}

// uploadConvertColumns 是引用上传 URL 的列清单：转化改文件名后按这张表改写。
// registrations 的 jsonb（roster / seasonBadges）单独走一段，不在表里。
var uploadConvertColumns = []struct{ table, column string }{
	{"users", "avatar_url"},
	{"users", "rank_screenshot_url"},
	{"users", "history_rank_screenshot_url"},
	{"teams", "logo_url"},
	{"tournaments", "cover_url"},
	{"news_posts", "cover_url"},
	{"hall_posts", "cover_url"},
	{"hall_posts", "media_url"},
	{"registrations", "last_rank_screenshot_url"},
}

// ConvertUploads 走一遍上传目录：老图转 webp、补缩略图、改写库引用、删原件。
// dryRun 只算账：不写文件、不改库、不删原件，报告里数字照记。
func (s *Service) ConvertUploads(dir string, dryRun bool) (*UploadConvertReport, error) {
	report := &UploadConvertReport{Failed: []string{}}
	rewrites := make(map[string]string) // 旧公开 URL → 新公开 URL
	// unsafe：库引用改写中途失败的旧 URL。删原件只删「全部引用都改成功」的，
	// 任何一列 UPDATE 或 jsonb 回写失败就按住不删，宁可留原件也不留死链。
	unsafe := make(map[string]bool)
	root := filepath.Clean(dir)

	for _, subdir := range upload.KindSubDirs() {
		subDirPath := filepath.Join(root, subdir)
		entries, err := os.ReadDir(subDirPath)
		if err != nil {
			if os.IsNotExist(err) {
				continue
			}
			report.Failed = append(report.Failed, subdir+": "+err.Error())
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			name := entry.Name()
			// 原子写的临时文件与隐藏杂物不碰。
			if strings.HasPrefix(name, ".") {
				continue
			}
			// 缩略图不再给缩略图再配缩略图（波 M 第一版漏了这条，
			// 每颗缩略图会被再套一层 -thumb-thumb）。
			if strings.HasSuffix(name, "-thumb.webp") {
				continue
			}
			ext := strings.ToLower(filepath.Ext(name))
			if ext != ".png" && ext != ".jpg" && ext != ".jpeg" && ext != ".webp" {
				continue
			}
			report.Scanned++
			fullPath := filepath.Join(subDirPath, name)
			thumbPath := filepath.Join(subDirPath, upload.ThumbName(name))
			_, thumbStatErr := os.Stat(thumbPath)
			needFull := ext != ".webp"
			needThumb := os.IsNotExist(thumbStatErr)
			if !needFull && !needThumb {
				report.Skipped++
				continue
			}
			raw, readErr := os.ReadFile(fullPath)
			if readErr != nil {
				report.Failed = append(report.Failed, name+": "+readErr.Error())
				continue
			}
			img, decodeErr := decodeUploadImage(raw, ext)
			if decodeErr != nil {
				report.Failed = append(report.Failed, name+": 无法解析")
				continue
			}
			if needFull {
				encoded, encodeErr := upload.EncodeWebP(img, upload.FullQuality)
				if encodeErr != nil {
					report.Failed = append(report.Failed, name+": 编码失败")
					continue
				}
				newName := strings.TrimSuffix(name, ext) + ".webp"
				if !dryRun {
					if err := os.WriteFile(filepath.Join(subDirPath, newName), encoded, 0o644); err != nil {
						report.Failed = append(report.Failed, newName+": "+err.Error())
						continue
					}
				}
				// 解码复核：对外发的像素必须是解出来的像素——宽高对不上
				// 说明编码器或写盘坏了，不登记改写、原件也不删。
				checked, verifyErr := webp.Decode(bytes.NewReader(encoded))
				if verifyErr != nil ||
					checked.Bounds().Dx() != img.Bounds().Dx() ||
					checked.Bounds().Dy() != img.Bounds().Dy() {
					report.Failed = append(report.Failed, newName+": 全图复核失败")
					continue
				}
				report.Verified++
				rewrites[uploadPublicURL(subdir, name)] = uploadPublicURL(subdir, newName)
				report.Converted++
			}
			if needThumb {
				thumbImg := upload.ScaleMaxDimension(img, upload.ThumbMaxDimension)
				thumbData, thumbErr := upload.EncodeWebP(thumbImg, upload.ThumbQuality)
				if thumbErr != nil {
					report.Failed = append(report.Failed, name+": 缩略图编码失败")
					continue
				}
				if !dryRun {
					if err := os.WriteFile(thumbPath, thumbData, 0o644); err != nil {
						report.Failed = append(report.Failed, upload.ThumbName(name)+": "+err.Error())
						continue
					}
					// 缩略图同样复核：落盘的必须能解、尺寸必须等于缩放目标。
					thumbChecked, thumbVerifyErr := webp.Decode(bytes.NewReader(thumbData))
					if thumbVerifyErr != nil ||
						thumbChecked.Bounds().Dx() != thumbImg.Bounds().Dx() ||
						thumbChecked.Bounds().Dy() != thumbImg.Bounds().Dy() {
						report.Failed = append(report.Failed, upload.ThumbName(name)+": 缩略图复核失败")
						continue
					}
				}
				report.ThumbAdded++
			}
		}
	}

	// 标量列改写：逐列 SELECT id + 值，命中 rewrites 的行 UPDATE。
	for _, target := range uploadConvertColumns {
		var rows []struct {
			ID  string `gorm:"column:id"`
			URL string `gorm:"column:url"`
		}
		if err := s.DB.Table(target.table).
			Select("id", target.column+" AS url").
			Where(target.column + " LIKE '/uploads/%'").
			Scan(&rows).Error; err != nil {
			report.Failed = append(report.Failed, target.table+"."+target.column+": "+err.Error())
			continue
		}
		for _, row := range rows {
			newURL, ok := rewrites[row.URL]
			if !ok || newURL == row.URL {
				continue
			}
			if !dryRun {
				if err := s.DB.Table(target.table).
					Where("id = ?", row.ID).
					Update(target.column, newURL).Error; err != nil {
					report.Failed = append(report.Failed, target.table+"."+target.column+": "+err.Error())
					unsafe[row.URL] = true
					continue
				}
			}
			report.Rewrites++
		}
	}

	// registrations 的 jsonb：last_rank_screenshot_url 标量列上面已改，
	// roster[].rankScreenshotUrl 与 seasonBadges[] 藏在 jsonb 里，捞出来改字符串再存。
	var regs []model.Registration
	if err := s.DB.Find(&regs).Error; err != nil {
		report.Failed = append(report.Failed, "registrations: "+err.Error())
		// jsonb 整段没改成：所有改写过的 URL 都按住不删，等下一轮。
		for oldURL := range rewrites {
			unsafe[oldURL] = true
		}
	}
	for i := range regs {
		changed := false
		if newURL, ok := rewrites[regs[i].LastRankScreenshotURL]; ok && newURL != regs[i].LastRankScreenshotURL {
			regs[i].LastRankScreenshotURL = newURL
			changed = true
		}
		for j := range regs[i].Roster {
			if newURL, ok := rewrites[regs[i].Roster[j].RankScreenshotURL]; ok && newURL != regs[i].Roster[j].RankScreenshotURL {
				regs[i].Roster[j].RankScreenshotURL = newURL
				changed = true
			}
		}
		for j := range regs[i].SeasonBadges {
			if newURL, ok := rewrites[regs[i].SeasonBadges[j]]; ok && newURL != regs[i].SeasonBadges[j] {
				regs[i].SeasonBadges[j] = newURL
				changed = true
			}
		}
		if !changed {
			continue
		}
		if !dryRun {
			if err := s.DB.Model(&model.Registration{}).
				Where("id = ?", regs[i].ID).
				Updates(map[string]any{
					"last_rank_screenshot_url": regs[i].LastRankScreenshotURL,
					"roster":                   regs[i].Roster,
					"season_badges":            regs[i].SeasonBadges,
				}).Error; err != nil {
				report.Failed = append(report.Failed, "registrations.jsonb: "+err.Error())
				for _, held := range []string{regs[i].LastRankScreenshotURL} {
					if _, marked := rewrites[held]; marked {
						unsafe[held] = true
					}
				}
				for j := range regs[i].Roster {
					if _, marked := rewrites[regs[i].Roster[j].RankScreenshotURL]; marked {
						unsafe[regs[i].Roster[j].RankScreenshotURL] = true
					}
				}
				for j := range regs[i].SeasonBadges {
					if _, marked := rewrites[regs[i].SeasonBadges[j]]; marked {
						unsafe[regs[i].SeasonBadges[j]] = true
					}
				}
				continue
			}
		}
		report.Rewrites++
	}

	// 删原件：webp 新文件与缩略图都落好、复核通过、库引用改好之后才删；
	// 任何一列改写失败按住的那个 URL 留在盘上等下一轮。
	for oldURL, newURL := range rewrites {
		if newURL == oldURL {
			continue
		}
		if unsafe[oldURL] {
			continue
		}
		oldPath := filepath.Join(root, strings.TrimPrefix(oldURL, "/uploads/"))
		if _, err := os.Stat(oldPath); err != nil {
			continue
		}
		if !dryRun {
			if err := os.Remove(oldPath); err != nil {
				report.Failed = append(report.Failed, oldPath+": 删除失败")
				continue
			}
		}
		report.Deleted++
	}
	return report, nil
}

// decodeUploadImage 按扩展名选解码器：webp 走 webp 包，png / jpeg 走标准注册表。
func decodeUploadImage(raw []byte, ext string) (image.Image, error) {
	if ext == ".webp" {
		return webp.Decode(bytes.NewReader(raw))
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	return img, err
}

// uploadPublicURL 拼上传文件的公开路径，与 upload.Store 的 publicPrefix 口径一致。
func uploadPublicURL(subdir, name string) string {
	return "/uploads/" + subdir + "/" + name
}
