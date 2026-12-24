package httpapi

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

/* ------------------------------------------------------------------
 * 更新记录（波 P48）
 *
 * 后台「版本更新」页只有「当前版本 / 最新版本 / 点更新」——运营想知道
 * 「这版更新了啥」只能去翻 git。本波把手写 changelog（docs/CHANGELOG.md，
 * CI manifest job 随 release.json 同步进 manifest 分支）接进后台：
 *
 *   前端 GET /api/admin/update/history
 *     → 后端拉 manifest 分支的 CHANGELOG.md（5 分钟内存缓存）
 *     → 解析 "## vX.Y.Z — 标题（日期）" + "- " 要点
 *     → 结构化 entries 回包。
 *
 * 三个工程口径：
 *   1. 拉取失败不 500——有旧缓存就回旧缓存（stale-while-error），
 *      连缓存都没有才报错。GitHub raw 抖一下不该让整页空掉。
 *   2. URL 可被 CHANGELOG_RAW_URL 环境变量覆盖（开发/私有镜像）。
 *   3. 解析器只认约定格式：## 开头切版本、- 开头收要点，别的行忽略——
 *      changelog 写飞了顶多丢几条，不炸。
 * ------------------------------------------------------------------ */

const defaultChangelogURL = "https://raw.githubusercontent.com/YtMour/ApexNexus/manifest/CHANGELOG.md"

// changelogURL 拉取地址（环境变量可覆盖）。
func changelogURL() string {
	if v := os.Getenv("CHANGELOG_RAW_URL"); v != "" {
		return v
	}
	return defaultChangelogURL
}

// historyEntry 一个版本一条：版本号 + 标题 + 日期 + 要点列表。
type historyEntry struct {
	Version string   `json:"version"`
	Title   string   `json:"title"`
	Date    string   `json:"date"`
	Items   []string `json:"items"`
}

// parseChangelog 解析约定格式的 changelog markdown。
// 只认 "## " 版本头与 "- " 要点，其余行忽略——格式写飞不炸。
func parseChangelog(md string) []historyEntry {
	entries := make([]historyEntry, 0, 16)
	cur := -1
	for _, raw := range strings.Split(md, "\n") {
		line := strings.TrimSpace(strings.TrimPrefix(raw, "\r"))
		if strings.HasPrefix(line, "## ") {
			head := strings.TrimSpace(strings.TrimPrefix(line, "## "))
			version, rest, _ := strings.Cut(head, " ")
			rest = strings.TrimSpace(rest)
			// 结尾「（日期）」拆出来；标题尾部的破折号顺手清掉。
			date := ""
			if i := strings.LastIndex(rest, "（"); i >= 0 && strings.HasSuffix(rest, "）") {
				date = strings.TrimSuffix(strings.TrimSpace(rest[i+len("（"):]), "）")
				rest = strings.TrimSpace(rest[:i])
			}
			// 版本头「v35.9.0 — 标题」切完剩余以破折号开头，两端都清。
			rest = strings.Trim(strings.TrimSpace(rest), "—- ")
			entries = append(entries, historyEntry{Version: version, Title: rest, Date: date})
			cur = len(entries) - 1
			continue
		}
		if cur >= 0 && strings.HasPrefix(line, "- ") {
			entries[cur].Items = append(entries[cur].Items, strings.TrimSpace(line[2:]))
		}
	}
	return entries
}

// fetchChangelog 拉 + 解析。10s 超时，非 200 当错误。
func fetchChangelog(url string) ([]historyEntry, error) {
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		return nil, fmt.Errorf("拉取 changelog: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("拉取 changelog: HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, fmt.Errorf("读 changelog: %w", err)
	}
	return parseChangelog(string(body)), nil
}
