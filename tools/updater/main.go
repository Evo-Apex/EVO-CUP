// Package main 是 ApexNexus 宿主机 Updater 守护进程的入口。
//
// 为什么是独立进程而不是后端的一部分：契约 §12.6 —— docker.sock / GHCR token /
// compose 权限全部只留在宿主 Updater 上，api 容器只拿到一个只读 socket。
// 交叉编译一个二进制丢上服务器就能跑，因此本 module 刻意**零第三方依赖**（纯 stdlib）。
//
// 职责（契约 §5/§6）：
//   - 监听 UDS，收后端 updateclient 发来的 JSON-lines 请求（check/apply/status/rollback）；
//   - 拉 release.json 清单对比版本；
//   - 跑「pull → digest 校验 → pg_dump → recreate → 健康轮询 → 版本复核」流水线，
//     任一环节失败自动回滚到 last_good.env。
//
// 版本注入：构建时用 -ldflags "-X main.buildVersion=1.0.0" 传进来（CI 的 release.yml
// 与手动构建都可以带）；不传就是 "dev"。
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// buildVersion 是构建期注入的版本号（契约 §1 的 ldflags 惯例，与后端同款做法）。
var buildVersion = "dev"

// buildSHA 是构建期注入的 git 短哈希，仅用于日志标识，可选。
var buildSHA = "unknown"

const defaultConfigPath = "/etc/apexnexus-updater/config.env"

func main() {
	configPath := flag.String("config", defaultConfigPath, "config.env 路径（KEY=VALUE 行格式）")
	showVersion := flag.Bool("version", false, "打印构建版本后退出（不要求 config 存在）")
	flag.Parse()

	if *showVersion {
		sha := buildSHA
		if sha == "" {
			sha = "unknown"
		}
		fmt.Printf("apexnexus-updater %s (%s)\n", buildVersion, sha)
		return
	}

	cfg, err := loadConfig(*configPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "updater: 读取配置失败: %v\n", err)
		os.Exit(1)
	}

	runner, err := NewRunner(cfg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "updater: 初始化失败: %v\n", err)
		os.Exit(1)
	}

	srv, err := NewSocketServer(cfg, runner)
	if err != nil {
		fmt.Fprintf(os.Stderr, "updater: socket 初始化失败: %v\n", err)
		os.Exit(1)
	}

	fmt.Printf("apexnexus-updater %s 启动: socket=%s state=%s compose=%s\n",
		buildVersion, cfg.SocketPath, cfg.StateDir, cfg.ComposePath())

	// 优雅退出：SIGINT/SIGTERM → Close listener 摘 socket 文件 → 等连接 goroutine 收尾。
	// signal.NotifyContext 是 stdlib：systemd stop 发 SIGTERM，主循环立刻关 listener。
	ctx, _ := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	if err := srv.Serve(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "updater: socket 服务退出: %v\n", err)
		os.Exit(1)
	}
	fmt.Println("updater: 已停止")
}

// loadConfig 读 config.env：KEY=VALUE 行格式，支持 # 注释与 export 前缀。
// 为什么自己写解析器而不 source：systemd EnvironmentFile 已经吃过一遍（unit 里
// EnvironmentFile=），进程内再读一遍是为了裸跑 `./apexnexus-updater -config ...`
// 调试时行为一致；20 行解析器换来零依赖 + 两个入口语义统一。
// 环境变量覆盖：KEY 已在进程环境里时以进程环境为准（方便 systemd drop-in 临时覆盖）。
func loadConfig(path string) (*Config, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	env := parseEnvLines(string(raw))

	// 进程环境优先于文件：systemd drop-in / 手工 export 的临时值要能盖住文件默认。
	lookup := func(key string) string {
		if v, ok := os.LookupEnv(key); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
		return env[key]
	}

	cfg := &Config{}
	cfg.ComposeDir = orDefault(lookup("COMPOSE_DIR"), "/opt/apexnexus")
	cfg.ComposeFile = orDefault(lookup("COMPOSE_FILE"), "docker-compose.yml")
	cfg.ComposeBin = orDefault(lookup("COMPOSE_BIN"), "docker")
	cfg.SocketPath = orDefault(lookup("SOCKET_PATH"), "/run/apexnexus-updater/updater.sock")
	cfg.StateDir = orDefault(lookup("STATE_DIR"), "/var/lib/apexnexus-updater")
	cfg.ManifestURL = lookup("RELEASE_MANIFEST_URL")
	cfg.HMACSecret = lookup("UPDATE_HMAC_SECRET")
	cfg.GHCRUser = lookup("GHCR_USER")
	cfg.GHCRToken = lookup("GHCR_TOKEN")
	cfg.APIHealthURL = orDefault(lookup("API_HEALTH_URL"), "http://127.0.0.1:48880/api/health")

	if v := lookup("HEALTH_TIMEOUT"); v != "" {
		d, err := parseDurationLoose(v)
		if err != nil {
			return nil, fmt.Errorf("HEALTH_TIMEOUT=%q: %w", v, err)
		}
		cfg.HealthTimeout = d
	} else {
		cfg.HealthTimeout = defaultHealthTimeout
	}

	cfg.DumpKeep = 3
	if v := lookup("DUMP_KEEP"); v != "" {
		n := 0
		if _, err := fmt.Sscanf(v, "%d", &n); err != nil || n < 0 {
			return nil, fmt.Errorf("DUMP_KEEP=%q: 需要非负整数", v)
		}
		cfg.DumpKeep = n
	}

	// P30b：canary 灰度三件套（契约 §14.1.1）。
	// CANARY 缺省 true —— 新装机器与老机器都吃到灰度保护（老机器只多等一个观察窗，
	// 换来的是「web 没被碰过就能回滚」的安全半径）。
	// 解析刻意**宽容**：只有 `false` 能关掉它，其余一律当 true（契约 §14.1.1 的口径，
	// 与 HEALTH_TIMEOUT 的宽容风格一致）。代价写在这儿：`CANARY=no` 手滑不报错、
	// 只是没关掉——判断依据是「关灰度是少一层保护，不是少一层功能」，
	// 猜错的两个方向里，多灰度一次比默默不灰度更安全。
	cfg.Canary = parseCanaryFlag(lookup("CANARY"))
	cfg.WebHealthURL = orDefault(lookup("WEB_HEALTH_URL"), defaultWebHealthURL)

	if v := lookup("CANARY_STABLE"); v != "" {
		d, err := parseDurationLoose(v)
		if err != nil {
			return nil, fmt.Errorf("CANARY_STABLE=%q: %w", v, err)
		}
		cfg.CanaryStable = d
	} else {
		cfg.CanaryStable = defaultCanaryStable
	}

	// COMPOSE_FILE 给相对路径时以 COMPOSE_DIR 为根拼绝对路径——compose 子进程
	// 虽然会带 --project-directory，但 .env 改写与路径校验都在宿主侧做，绝对化最省心。
	if !filepath.IsAbs(cfg.ComposeFile) {
		cfg.ComposeFile = filepath.Join(cfg.ComposeDir, cfg.ComposeFile)
	}
	return cfg, nil
}

// parseEnvLines 极简 KEY=VALUE 解析：跳过空行与 # 注释行，剥 export 前缀，
// 剥值两侧空白与成对引号。不做变量展开（config.env 里不需要）。
func parseEnvLines(text string) map[string]string {
	out := make(map[string]string)
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		i := strings.Index(line, "=")
		if i <= 0 {
			continue // 没有 = 的行当垃圾丢掉，不报错：模板文件里混注释行是常态
		}
		key := strings.TrimSpace(line[:i])
		val := strings.TrimSpace(line[i+1:])
		if len(val) >= 2 {
			if (val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'') {
				val = val[1 : len(val)-1]
			}
		}
		out[key] = val
	}
	return out
}

func orDefault(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return strings.TrimSpace(v)
}

// parseCanaryFlag 解析 CANARY：空串（没配）→ true；只有 "false" 能关掉；其余一律 true。
// 为什么不做严格 true/false 校验（契约 §14.1.1 明确选了宽容）：config.env 是人在 vim 里
// 改的，为一个开关让进程拒绝启动不划算。真正的风险方向是不对称的——
// 「以为关了其实没关」只是多等 30s 观察窗，「以为开了其实关了」是发版时少一层保护
// 而没人知道；两种手滑里前者可接受，所以统一偏向 true，且不报错。
func parseCanaryFlag(v string) bool {
	return strings.ToLower(strings.TrimSpace(v)) != "false"
}

// parseDurationLoose 先按 time.ParseDuration（"120s"），失败再裸数字按秒算（"120"）。
// config.env 是运维手写的，两种写法都得容忍。
func parseDurationLoose(s string) (time.Duration, error) {
	if d, err := time.ParseDuration(s); err == nil {
		return d, nil
	}
	var sec float64
	if _, err := fmt.Sscanf(s, "%f", &sec); err == nil && sec > 0 {
		return time.Duration(sec * float64(time.Second)), nil
	}
	return 0, fmt.Errorf("无法解析时长 %q（如 120s / 2m）", s)
}
