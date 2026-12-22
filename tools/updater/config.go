package main

import (
	"path/filepath"
	"time"
)

// Config 是 Updater 的全部运行配置，来源只有 /etc/apexnexus-updater/config.env
// （进程环境可覆盖，见 main.loadConfig）。字段语义照契约 §6.2。
type Config struct {
	// ComposeDir 是 compose 项目根目录（docker-compose.yml 与 .env 所在地）。
	ComposeDir string
	// ComposeFile 是 compose 文件的绝对路径（loadConfig 里已拼好）。
	ComposeFile string
	// ComposeBin 是 compose 入口二进制名（默认 "docker"，走 `docker compose` 插件形态；
	// 老机器写成 "docker-compose" 也支持，见 composeArgs 的分派）。
	ComposeBin string
	// SocketPath 是宿主侧 UDS 路径，契约 §3 由 compose 挂进 api 容器。
	SocketPath string
	// StateDir 是状态根目录：state.json / last_good.env / history/ / dumps/ / lock/。
	StateDir string

	// ManifestURL 指向 release.json（主位置 Release Asset 或备用 manifest 分支）。
	ManifestURL string
	// GHCRUser/GHCRToken 是只读凭据，两处消费：
	// ① docker login ghcr.io 的 --password-stdin（私有库拉镜像）；
	// ② manifest 拉取的 HTTP basic auth（私有 Release Asset 也吃它）。
	GHCRUser  string
	GHCRToken string
	// HMACSecret 与服务器 .env 的 UPDATE_HMAC_SECRET 必须一致；为空 → 全部拒绝
	// 签名请求（fail-closed，只信本机 CLI），契约 §5.2。
	HMACSecret string
	// APIHealthURL 是健康轮询目标（容器重建后新 api 的 /api/health）。
	APIHealthURL string
	// HealthTimeout 是 waiting_healthy / 回滚后再轮询的单次预算。
	HealthTimeout time.Duration
	// DumpKeep 是 dumps/ 目录保留的最近 pg_dump 份数。
	DumpKeep int

	// Canary 是灰度开关（P30b）：true 时一次更新拆成「api 先走 → 观察窗 → web 再走」，
	// false 时退回 P30 的一把 recreate（`up -d --no-deps api web`）。
	// 为什么 api 当灰度载体：全链路健康判定（healthcheck + 版本复核）都打在 api 身上，
	// web 只是静态壳；api 灰度失败时 web 还没被碰过，回滚半径只有 api 一个容器。
	Canary bool
	// CanaryStable 是 api 换完、判健康之后的观察窗时长：窗内每 5s 复查一次 api 健康，
	// 挂了就算灰度失败（回滚），过了才动 web。
	CanaryStable time.Duration
	// WebHealthURL 是 web 段的存在性探针（nginx 起来必有 HTTP 响应）。
	// 不复用 APIHealthURL 是因为它打在 api 容器上；web 没有 JSON 健康接口，
	// 只要求「有响应」，所以单独配一个根路径而不是从 .env 的 WEB_PORT 推导。
	WebHealthURL string
}

const (
	defaultHealthTimeout = 120 * time.Second
	// defaultCanaryStable 是观察窗缺省值：30s 够覆盖 api 冷启动后的首轮真实请求与
	// 连接池重建，又不至于让更新窗口拖成分钟级。
	defaultCanaryStable = 30 * time.Second
	// defaultWebHealthURL 缺省指 web 容器的宿主映射端口（docker-compose.yml 的
	// WEB_PORT:-48773）。部署改了 WEB_PORT 就在这里同步改，故做成配置项。
	defaultWebHealthURL = "http://127.0.0.1:48773/"
)

// ComposePath 拼出 compose 文件绝对路径的便捷视图（.env 改写、存在性检查用）。
func (c *Config) ComposePath() string { return c.ComposeFile }

// EnvPath 是 compose 读的那份 .env —— 契约 §0 不变量 2：它是唯一镜像指针真值。
func (c *Config) EnvPath() string { return filepath.Join(c.ComposeDir, ".env") }

// StatePaths 汇总 state 目录布局（契约 §6.1），各处不各自拼路径。
type StatePaths struct {
	Root      string
	StateJSON string
	LastGood  string
	History   string
	Dumps     string
	Lock      string
}

func (c *Config) Paths() StatePaths {
	return StatePaths{
		Root:      c.StateDir,
		StateJSON: filepath.Join(c.StateDir, "state.json"),
		LastGood:  filepath.Join(c.StateDir, "last_good.env"),
		History:   filepath.Join(c.StateDir, "history"),
		Dumps:     filepath.Join(c.StateDir, "dumps"),
		Lock:      filepath.Join(c.StateDir, "lock"),
	}
}
