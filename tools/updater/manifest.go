// manifest.go 负责拉 release.json（契约 §2 schema）并得出「有没有新版本」。
//
// 两条硬规矩：
//  1. **5 分钟内存缓存**（契约 §5.3 ①）：管理后台每次进页面都 check，
//     没有缓存就是每次点击都打 GitHub —— 撞 rate limit 且慢。
//  2. **凭据走 basic auth**：私有仓库的 Release Asset 下载与 packages 拉取
//     吃的是同一枚 PAT（GHCR_USER/GHCR_TOKEN），所以 HTTP 层直接挂 basic auth，
//     公开仓库时凭据无效也无妨（GH 会忽略）。
//
// HTTP 客户端 15s 超时（契约 §6 要求）；纯 stdlib（net/http）。
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Manifest 是 release.json 的完整解析（契约 §2）。字段照抄 schema 注释，
// 大小写与 json tag 对齐即可，多余字段（未来加的）被忽略。
type Manifest struct {
	Schema            int      `json:"schema"`
	Version           string   `json:"version"` // 不含 v 前缀
	Tag               string   `json:"tag"`
	Commit            string   `json:"commit"`
	CommitShort       string   `json:"commit_short"`
	PublishedAt       string   `json:"published_at"`
	APIImage          string   `json:"api_image"`
	WebImage          string   `json:"web_image"`
	APITag            string   `json:"api_tag"` // 与 APIImage 拼成完整引用
	WebTag            string   `json:"web_tag"`
	APIDigest         string   `json:"api_digest"`
	WebDigest         string   `json:"web_digest"`
	RequiresDBMigrate bool     `json:"requires_db_migrate"`
	MigrationsAdded   []string `json:"migrations_added"`
	Changelog         string   `json:"changelog"`
}

// APIRef 拼出 api 完整镜像引用（仓库:tag）；WebRef 同理。
func (m *Manifest) APIRef() string { return ref(m.APIImage, m.APITag) }
func (m *Manifest) WebRef() string { return ref(m.WebImage, m.WebTag) }

func ref(image, tag string) string {
	if image == "" {
		return ""
	}
	if tag == "" {
		return image
	}
	return image + ":" + tag
}

// manifestCache 是 5 分钟 TTL 的单槽缓存。单槽就够：全系统只有一个 RELEASE_MANIFEST_URL。
type manifestCache struct {
	mu       sync.Mutex
	manifest *Manifest
	fetched  time.Time
}

const manifestTTL = 5 * time.Minute

// fetch 命中缓存直接返回；过期或未取过则重新拉。fetchedAt 一并回给前端展示
// （契约 §5.3 的 manifest_cached_at 字段），避免「刚更新完又立刻 check」拿到旧缓存。
func (r *Runner) fetchManifest() (*Manifest, time.Time, error) {
	r.manifestCache.mu.Lock()
	defer r.manifestCache.mu.Unlock()

	now := time.Now()
	if r.manifestCache.manifest != nil && now.Sub(r.manifestCache.fetched) < manifestTTL {
		return r.manifestCache.manifest, r.manifestCache.fetched, nil
	}

	m, err := r.downloadManifest()
	if err != nil {
		// 拉取失败但有旧缓存：宁可回旧数据（顶多晚一轮发现新版本），也别让 check 500。
		// 没缓存才真报错。
		if r.manifestCache.manifest != nil {
			return r.manifestCache.manifest, r.manifestCache.fetched, nil
		}
		return nil, time.Time{}, err
	}

	r.manifestCache.manifest = m
	r.manifestCache.fetched = now
	return m, now, nil
}

// downloadManifest 是一次真实的 HTTP GET：15s 超时 + basic auth + JSON 解析。
func (r *Runner) downloadManifest() (*Manifest, error) {
	url := r.cfg.ManifestURL
	if url == "" {
		return nil, fmt.Errorf("RELEASE_MANIFEST_URL 未配置")
	}

	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("构造 manifest 请求: %w", err)
	}
	if r.cfg.GHCRUser != "" && r.cfg.GHCRToken != "" {
		req.SetBasicAuth(r.cfg.GHCRUser, r.cfg.GHCRToken)
	}

	resp, err := r.manifestHTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("拉取 manifest %s: %w", url, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("拉取 manifest %s: HTTP %d", url, resp.StatusCode)
	}

	// 上限 1MB：release.json 带整段 changelog 也就几十 KB，1MB 是防跑飞。
	// io.LimitReader 兜底 + json 解析，比手写 Read 循环干净。
	body := io.LimitReader(resp.Body, 1<<20)
	raw, err := io.ReadAll(body)
	if err != nil {
		return nil, fmt.Errorf("读 manifest 响应: %w", err)
	}

	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, fmt.Errorf("解析 manifest JSON: %w", err)
	}
	if m.Version == "" {
		return nil, fmt.Errorf("manifest 缺 version 字段（schema=%d）", m.Schema)
	}
	return &m, nil
}

// VersionLess 是简易 semver 比较：按 '.' 切段，数字段按数值比，非数字段按字符串比。
// 只用于「当前 < 远端 → 有更新」这一处判定，不做完整 semver 预发布序（-rc1 之类
// 在 v1 契约里没出现；出现了也退化为字符串比较，方向大体正确）。
func VersionLess(a, b string) bool {
	as := strings.Split(strings.TrimPrefix(a, "v"), ".")
	bs := strings.Split(strings.TrimPrefix(b, "v"), ".")
	n := len(as)
	if len(bs) > n {
		n = len(bs)
	}
	for i := 0; i < n; i++ {
		var sa, sb string
		if i < len(as) {
			sa = as[i]
		}
		if i < len(bs) {
			sb = bs[i]
		}
		if sa == sb {
			continue
		}
		na, errA := strconv.Atoi(sa)
		nb, errB := strconv.Atoi(sb)
		if errA == nil && errB == nil {
			return na < nb
		}
		// 混合情形（一边数字段、一边非数字段）：统一规定「非数字段排在数字段之前」，
		// 两个方向都走同一条规则，偏序才是全序。
		//
		// 为什么 P30b 把这里从 `return sa < sb` 改成显式两个分支：老写法只有
		// 「sa 非数字」那一支特殊处理，反向落进字典序比较——于是
		// VersionLess("1.4.rc","1.4.0") 与 VersionLess("1.4.0","1.4.rc") **同时为真**，
		// check 的 has_update 会跟着方向抖：更到 rc 之后可能反复判定「还有更新」。
		// 现在 rc 类段一律视为比正式版旧（符合直觉），unknown（.env 没 tag）
		// 一律视为最旧——fresh install 正好落在「unknown → 可升级」这一侧。
		if errA != nil && errB == nil {
			return true // "1.4.rc" < "1.4.0"
		}
		if errA == nil && errB != nil {
			return false // "1.4.0" > "1.4.rc"：上一支的反向，必须显式写死
		}
		return sa < sb
	}
	return false
}
