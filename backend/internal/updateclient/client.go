// Package updateclient 是 api 进程内的 Updater 客户端（契约 §5 的发送方，
// 对端是宿主机 apexnexus-updater 守护进程）。
//
// # 协议摘要（docs/plans/AUTO_UPDATE_CONTRACT.md §5，v1 冻结）
//
//   - 传输：JSON-lines over Unix domain socket —— 一行一条 JSON、LF 结尾，
//     单条上限 64 KB；请求→响应严格 1:1，写完一行读一行即关连接。
//   - 签名（§5.2）：
//     sig = hex(HMAC_SHA256(secret, op + "\n" + (job_id || "-") + "\n" + ts + "\n" + nonce))
//     ts 为 Unix 毫秒（Updater 侧容差 ±60s），nonce 为 16 字节 hex
//     （Updater 侧 LRU 1024 条防重放）；secret 为空时 Updater fail-closed
//     拒绝所有签名请求，只信本机 CLI。
//   - 错误信封（§5.3）：{"ok":false,"op":"...","error":{"code":"E_BUSY","message":"..."}}；
//     解析成 *ClientError 后 Code 取 E_ 前缀去掉并小写
//     （E_BUSY→busy、E_CONFIRM_REQUIRED→confirm_required、E_BADSIG→badsig、
//     E_VERSION_MISMATCH→version_mismatch）。
//
// ※ 互指注释：本文件的签名函数（sign）与 Updater 侧 tools/updater/protocol.go
// 是**同契约的两份实现**——契约 §7.4 刻意选了「两份小函数」而不是共享包，
// 为的是 Updater 保持独立 go module、零第三方依赖、单二进制交叉编译即部署。
// 改签名拼接规则 / 字段顺序 / 大小写，必须两处同改。
//
// 连接实现纯 stdlib：net.Dial("unix", ...) 是 Go 原生能力（契约 §7.4 的结论），
// 零新增依赖。
package updateclient

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"
)

const (
	// maxLineBytes 是协议单条上限（契约 §5.1：64 KB）。Scanner 超限时直接报
	// bufio.ErrTooLong 而不是静默截断——截断的 JSON 解析出来只会更迷惑。
	maxLineBytes = 64 * 1024

	// dialTimeout 是所有 op 共同的连接上限：UDS 是内核内存里的对端，
	// 10 秒连不上说明 socket 没了或权限断了，不是「慢」。
	dialTimeout = 10 * time.Second

	// readTimeout 是 apply / status / rollback 的读上限：这三个 op 在 Updater 侧
	// 都应当场返回（apply 落盘 job 就回，执行在异步 goroutine 里）。
	readTimeout = 10 * time.Second

	// checkReadTimeout 只给 check 用（契约 §7.4：check 给 30s）：
	// Updater 侧 manifest 缓存未命中时要拉一次远端 release.json，
	// 网络往返 + 可能的 GH 慢响应，10s 太紧。
	checkReadTimeout = 30 * time.Second
)

// Client 连接 Updater 的 Unix socket。构造后不可变，可并发使用
// （每次调用独立建连，无共享状态）。
type Client struct {
	socketPath string
	secret     string
}

// New 构造客户端。socketPath 是容器内挂载路径（cfg.UpdaterSocket），
// secret 与 Updater 侧 config.env 的 UPDATE_HMAC_SECRET 一致（空串 = 未配置，
// Updater 会 fail-closed 拒绝，调用方应尽早发现而不是等 500）。
func New(socketPath, secret string) *Client {
	return &Client{socketPath: socketPath, secret: secret}
}

// CheckResult 对应 op=check 响应的 data（契约 §5.3 ①，json tag 逐字段对齐）。
type CheckResult struct {
	CurrentVersion    string   `json:"current_version"`
	CurrentCommit     string   `json:"current_commit"`
	LatestVersion     string   `json:"latest_version"`
	HasUpdate         bool     `json:"has_update"`
	Changelog         string   `json:"changelog"`
	RequiresDBMigrate bool     `json:"requires_db_migrate"`
	MigrationsAdded   []string `json:"migrations_added"`
	PublishedAt       string   `json:"published_at"`
	TargetAPIImage    string   `json:"target_api_image"`
	TargetWebImage    string   `json:"target_web_image"`
	ManifestCachedAt  string   `json:"manifest_cached_at"`
}

// JobTarget 是 status 里 target / previous 的镜像指针（契约 §5.3 ③）。
type JobTarget struct {
	APIImage string `json:"api_image"`
	WebImage string `json:"web_image"`
	Version  string `json:"version"`
}

// JobLogEntry 是 job 日志一行（Updater 侧已脱敏：只记操作语义与镜像引用，
// digest 截前 19 位，契约 §5.4）。
type JobLogEntry struct {
	Ts    string `json:"ts"`
	Level string `json:"level"`
	Msg   string `json:"msg"`
}

// JobState 对应 op=status 响应的 data（契约 §5.3 ③ + §5.4 状态机）。
// State 取值见 §5.4：queued → pulling → … → healthy（终态）。
// FailureClass 六选一（manifest_error / pull_failed / digest_mismatch /
// health_timeout / version_mismatch / compose_error），未置位时 Updater 发
// null，解码为空串。
type JobState struct {
	JobID        string        `json:"job_id"`
	State        string        `json:"state"`
	FailureClass string        `json:"failure_class"`
	StartedAt    string        `json:"started_at"`
	UpdatedAt    string        `json:"updated_at"`
	DeadlineAt   string        `json:"deadline_at"`
	Target       JobTarget     `json:"target"`
	Previous     JobTarget     `json:"previous"`
	Logs         []JobLogEntry `json:"logs"`
	// RolledBack 在「失败 → rolling_back → healthy」的终态里为 true（§5.4）：
	// 更新回滚成功了，前端据此显示红色横幅而不是绿色完成。
	RolledBack bool `json:"rolled_back"`

	// PhaseDetail 是 P30b canary 灰度的分段游标（契约 §14.1.1）：
	// api_recreate / api_healthy / canary_stable / web_recreate / pinned，终态清空。
	// state 枚举不随灰度增加，前端分段展示只看这个字段；空串 = 非灰度路径或终态。
	PhaseDetail string `json:"phase_detail,omitempty"`
	// AppliedAPIDigest / AppliedWebDigest 是 digest_verifying 步校验通过并落地的
	// 完整 digest（sha256:...），healthy 后随 pinned-* 注释写进 .env（§14.1.2 审计留痕）。
	AppliedAPIDigest string `json:"applied_api_digest,omitempty"`
	AppliedWebDigest string `json:"applied_web_digest,omitempty"`
}

// ClientError 是从 Updater 错误信封解析出的错误。Code 已去 E_ 前缀并小写
// （见包注释）。用 errors.As 从调用链里取。
type ClientError struct {
	Code    string
	Message string
}

func (e *ClientError) Error() string {
	return fmt.Sprintf("updater %s: %s", e.Code, e.Message)
}

// 常用错误码常量（去 E_ 前缀小写后的形态），配 IsClientError 匹配用。
const (
	ErrCodeBusy            = "busy"
	ErrCodeConfirmRequired = "confirm_required"
	ErrCodeBadSig          = "badsig"
	ErrCodeVersionMismatch = "version_mismatch"
)

// IsClientError 判断 err 链上是否有 *ClientError 且 Code 等于给定值。
func IsClientError(err error, code string) bool {
	var ce *ClientError
	if errors.As(err, &ce) {
		return ce.Code == code
	}
	return false
}

// envelope 是响应侧统一 JSON 框（契约 §5.3）：ok / op / job_id / data / error。
// data 用 RawMessage 收着，具体形状由调用方按 op 再解。
type envelope struct {
	OK    bool            `json:"ok"`
	Op    string          `json:"op"`
	JobID string          `json:"job_id"`
	Data  json.RawMessage `json:"data"`
	Error *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// request 是请求侧 JSON 框：op / ts / nonce / sig 由 do 统一填，
// op 专属字段由调用方给。ConfirmMigration 用指针 + omitempty：
// 只有 apply 带这个字段，false 也要显式发出去（Updater 判 confirm_migration≠true）。
type request struct {
	Op               string `json:"op"`
	TS               int64  `json:"ts"`
	Nonce            string `json:"nonce"`
	Sig              string `json:"sig"`
	JobID            string `json:"job_id,omitempty"`
	TargetVersion    string `json:"target_version,omitempty"`
	ConfirmMigration *bool  `json:"confirm_migration,omitempty"`
}

// Check 发 op=check（契约 §5.3 ①）：Updater 拉 manifest、对比 .env 当前 tag
// 与远端 version。读上限 30s——缓存冷时会拉一次远端清单（§7.4）。
func (c *Client) Check(ctx context.Context) (CheckResult, error) {
	env, err := c.do(ctx, "check", request{Op: "check"}, checkReadTimeout)
	if err != nil {
		return CheckResult{}, err
	}
	var out CheckResult
	if err := json.Unmarshal(env.Data, &out); err != nil {
		return CheckResult{}, fmt.Errorf("updateclient: check 响应 data 解析失败: %w", err)
	}
	return out, nil
}

// Apply 发 op=apply（契约 §5.3 ②）：异步 job，Updater 落盘 job 后立即返回，
// 不等执行——api 这边必须赶在自己被 recreate 之前把 job_id 交回浏览器（契约 §0 不变量 4）。
// targetVersion 为可选校验位（与 Updater 缓存 manifest 不符时回 E_VERSION_MISMATCH），可传空串；
// confirm 在 requires_db_migrate 的版本上必须为 true，否则 Updater 回 E_CONFIRM_REQUIRED。
func (c *Client) Apply(ctx context.Context, targetVersion string, confirm bool) (string, error) {
	env, err := c.do(ctx, "apply", request{
		Op:               "apply",
		TargetVersion:    targetVersion,
		ConfirmMigration: &confirm,
	}, readTimeout)
	if err != nil {
		return "", err
	}
	return env.JobID, nil
}

// Rollback 发 op=rollback（契约 §5.3 ④）：恢复 last_good.env 并重建，
// 同样返回一个 job_id，后续用 Status 轮询。
func (c *Client) Rollback(ctx context.Context) (string, error) {
	env, err := c.do(ctx, "rollback", request{Op: "rollback"}, readTimeout)
	if err != nil {
		return "", err
	}
	return env.JobID, nil
}

// Status 发 op=status（契约 §5.3 ③）：幂等、随时可查；jobID 传空串时
// Updater 返回最近一个 job。
func (c *Client) Status(ctx context.Context, jobID string) (JobState, error) {
	env, err := c.do(ctx, "status", request{Op: "status", JobID: jobID}, readTimeout)
	if err != nil {
		return JobState{}, err
	}
	var out JobState
	if err := json.Unmarshal(env.Data, &out); err != nil {
		return JobState{}, fmt.Errorf("updateclient: status 响应 data 解析失败: %w", err)
	}
	return out, nil
}

// do 是唯一的收发出口：组请求框（ts / nonce / sig）→ 连 UDS → 写一行 →
// 读一行 → 关。dial 恒用 dialTimeout，读相位用传入的 readTimeout；
// 调用方 ctx 更早到期时以 ctx 为准（DialContext 直接吃 ctx，读相位取二者较早者做
// read deadline——Scanner 的读没有 ctx 入口，deadline 是它的等价物）。
func (c *Client) do(ctx context.Context, op string, req request, readTimeout time.Duration) (*envelope, error) {
	nonce, err := newNonce()
	if err != nil {
		return nil, fmt.Errorf("updateclient: 生成 nonce 失败: %w", err)
	}
	req.TS = time.Now().UnixMilli()
	req.Nonce = nonce
	// 签名串 = op + "\n" + (job_id || "-") + "\n" + ts + "\n" + nonce（契约 §5.2）。
	// ※ tools/updater/protocol.go 是同一份逻辑，改这里必改那边。
	req.Sig = sign(c.secret, op, req.JobID, req.TS, nonce)

	line, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("updateclient: 请求序列化失败: %w", err)
	}
	line = append(line, '\n')

	conn, err := (&net.Dialer{Timeout: dialTimeout}).DialContext(ctx, "unix", c.socketPath)
	if err != nil {
		return nil, fmt.Errorf("updateclient: socket 连接失败（%s）: %w", c.socketPath, err)
	}
	defer conn.Close()

	deadline := time.Now().Add(readTimeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	if err := conn.SetReadDeadline(deadline); err != nil {
		return nil, fmt.Errorf("updateclient: 设置读超时失败（op=%s）: %w", op, err)
	}

	scanner := bufio.NewScanner(conn)
	scanner.Buffer(make([]byte, 0, maxLineBytes), maxLineBytes)
	if _, err := conn.Write(line); err != nil {
		return nil, fmt.Errorf("updateclient: 写入请求失败（op=%s）: %w", op, err)
	}
	if !scanner.Scan() {
		if err := scanner.Err(); err != nil {
			return nil, fmt.Errorf("updateclient: 读取响应失败（op=%s）: %w", op, err)
		}
		return nil, fmt.Errorf("updateclient: 响应为空（op=%s）：Updater 未回话即关闭连接", op)
	}

	var env envelope
	if err := json.Unmarshal(scanner.Bytes(), &env); err != nil {
		return nil, fmt.Errorf("updateclient: 响应 JSON 解析失败（op=%s）: %w", op, err)
	}
	if !env.OK {
		code, message := "unknown", "Updater 返回未知错误"
		if env.Error != nil {
			if env.Error.Code != "" {
				code = normalizeCode(env.Error.Code)
			}
			if env.Error.Message != "" {
				message = env.Error.Message
			}
		}
		return nil, &ClientError{Code: code, Message: message}
	}
	return &env, nil
}

// normalizeCode 把 Updater 的 E_* 错误码归一成包内形态：去 "E_" 前缀再小写
// （E_BUSY→busy、E_CONFIRM_REQUIRED→confirm_required、E_BADSIG→badsig）。
// 没有前缀的码（理论上不该出现）只小写、不报错——错误信封解析不该比业务更脆。
func normalizeCode(code string) string {
	return strings.TrimPrefix(strings.ToLower(strings.TrimSpace(code)), "e_")
}

// sign 按契约 §5.2 计算 HMAC-SHA256 签名的十六进制串。
// ※ tools/updater/protocol.go 是同契约另一份实现，改这里必改那边。
func sign(secret, op, jobID string, ts int64, nonce string) string {
	jobField := jobID
	if jobField == "" {
		// 契约：job_id 缺省时以字面 "-" 参与签名串。
		jobField = "-"
	}
	payload := op + "\n" + jobField + "\n" + strconv.FormatInt(ts, 10) + "\n" + nonce
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil))
}

// newNonce 生成 16 字节随机 nonce 的 hex 串（契约 §5.2；Updater 侧 LRU 防重放）。
func newNonce() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}
