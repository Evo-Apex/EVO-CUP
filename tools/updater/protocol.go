// protocol.go 定义 Updater 与后端 updateclient 之间的 socket 信封与验签规则。
//
// 契约互指：本文件的签名/信封与 backend/internal/updateclient/client.go 是**两份实现**
// （契约 §7.4 刻意各留一份小函数，避免抽共享包把 Updater 拖进后端 module 树），
// 改任何一边都必须同改另一边并对照 docs/plans/AUTO_UPDATE_CONTRACT.md §5。
//
// 传输：JSON-lines over UDS，一行一条 JSON、LF 结尾，单条 ≤64KB（契约 §5.1）。
// 签名（契约 §5.2）：
//
//	sig = hex(HMAC_SHA256(secret, op + "\n" + (job_id||"-") + "\n" + ts + "\n" + nonce))
//
//	ts 为 Unix 毫秒，±60s 容差；nonce 16 字节 hex，Updater 侧 LRU 防重放。
//	secret 为空 → Updater 拒绝所有签名请求（fail-closed），只信本机 CLI。
package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"
)

// ───────────────────────── 请求信封 ─────────────────────────

// Request 是四个 op 的请求共用信封（契约 §5.2/§5.3）。
// op 必填；ts/nonce/sig 验签三件套；JobID 仅 status 用（可空=最近 job）；
// ConfirmMigration 仅 apply 用；TargetVersion 仅 apply 用（可空=用缓存 manifest 的 latest）。
type Request struct {
	Op               string `json:"op"`
	JobID            string `json:"job_id,omitempty"`
	TargetVersion    string `json:"target_version,omitempty"`
	ConfirmMigration bool   `json:"confirm_migration,omitempty"`
	TS               int64  `json:"ts"`
	Nonce            string `json:"nonce"`
	Sig              string `json:"sig"`
}

// ───────────────────────── 响应信封 ─────────────────────────

// Response 是统一响应信封。成功：ok=true + (data | job_id)；
// 失败：ok=false + error{code,message}（契约 §5.3 错误信封）。
// Data 用 json.RawMessage 转发：socket 层不关心语义，Runner 组装什么就吐什么。
type Response struct {
	OK    bool            `json:"ok"`
	Op    string          `json:"op,omitempty"`
	JobID string          `json:"job_id,omitempty"`
	Data  json.RawMessage `json:"data,omitempty"`
	Error *ResponseError  `json:"error,omitempty"`
	// Truncated 由 socket 层置位：日志/响应超 64KB 被截尾时告知对端（契约写入方要求）。
	Truncated bool `json:"truncated,omitempty"`
}

// ResponseError 的 code 取值：E_BUSY / E_CONFIRM_REQUIRED / E_VERSION_MISMATCH /
// E_BADSIG / E_BADREQUEST / E_NOTFOUND / E_INTERNAL。
type ResponseError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// 常用错误构造（socket.go 分发用）。
func errResponse(op, code, format string, a ...any) Response {
	return Response{
		OK:    false,
		Op:    op,
		Error: &ResponseError{Code: code, Message: fmt.Sprintf(format, a...)},
	}
}

// ───────────────────────── data 结构（契约 §5.3 全量） ─────────────────────────

// CheckData 是 op=check 的响应 data（契约 §5.3 ①）。
type CheckData struct {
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

// StatusData 是 op=status 的响应 data（契约 §5.3 ③）。
type StatusData struct {
	JobID        string    `json:"job_id"`
	State        string    `json:"state"`
	FailureClass *string   `json:"failure_class"`
	StartedAt    string    `json:"started_at"`
	UpdatedAt    string    `json:"updated_at"`
	DeadlineAt   string    `json:"deadline_at"`
	RolledBack   bool      `json:"rolled_back"`
	Target       JobImages `json:"target"`
	Previous     JobImages `json:"previous"`
	Logs         []LogLine `json:"logs"`

	// ── P30b 新增（全部 omitempty：老 Updater 不带、新后端解不出就忽略，向后兼容） ──
	//
	// PhaseDetail 让前端在 canary 模式的两段 recreate 里分清当下是哪一段
	// （契约 §14.1.1 五值：api_recreate / api_healthy / canary_stable /
	// web_recreate / pinned），state 枚举本身不变；CANARY=false 与旧快照为空串。
	PhaseDetail string `json:"phase_detail,omitempty"`
	// AppliedAPIDigest / AppliedWebDigest 是本次 job 实际校验通过的镜像 digest，
	// 供前端/运维回答「这次到底上了哪个不可变镜像」。
	AppliedAPIDigest string `json:"applied_api_digest,omitempty"`
	AppliedWebDigest string `json:"applied_web_digest,omitempty"`
}

// JobImages 是 target / previous 里的镜像引用对。
type JobImages struct {
	APIImage string `json:"api_image"`
	WebImage string `json:"web_image"`
	Version  string `json:"version"`
}

// ───────────────────────── failure_class 全量清单（契约 §5.4 七选一） ─────────────────────────
//
// 这里刻意做成常量表 + 校验函数而不是散落七个字面量：P30b 加了第七类 web_unhealthy
// （web 段起不来）之后，「哪一处在用哪一类」需要一眼能查。校验函数目前只被
// 自测与 README 示例引用，但它是新增 failure_class 时的唯一清单——
// 加类时改这里，编译器帮你找齐所有 switch。
const (
	ClassManifestError   = "manifest_error"   // 拉不到 / 解析不了 release.json
	ClassPullFailed      = "pull_failed"      // docker compose pull 非 0 或 login 失败
	ClassDigestMismatch  = "digest_mismatch"  // RepoDigests 与 manifest digest 不符
	ClassHealthTimeout   = "health_timeout"   // waiting_healthy / 回滚后轮询超时
	ClassVersionMismatch = "version_mismatch" // /api/health 的 version != manifest.version
	ClassComposeError    = "compose_error"    // 写 .env 或 compose up 失败
	ClassWebUnhealthy    = "web_unhealthy"    // P30b：canary web 段——nginx 30s 内没给任何 HTTP 响应
)

// FailureClasses 是全部合法 failure_class，顺序与契约 §5.4 列举顺序一致。
func FailureClasses() []string {
	return []string{
		ClassManifestError,
		ClassPullFailed,
		ClassDigestMismatch,
		ClassHealthTimeout,
		ClassVersionMismatch,
		ClassComposeError,
		ClassWebUnhealthy,
	}
}

// ValidFailureClass 判定一个 failure_class 是否在清单内。
// 空串算合法（未置位 = 没有失败类别），这样调用方不必先判空。
func ValidFailureClass(class string) bool {
	if class == "" {
		return true
	}
	for _, c := range FailureClasses() {
		if c == class {
			return true
		}
	}
	return false
}

// LogLine 是日志条目（契约 §5.4 脱敏规则：只记语义与镜像引用，不 dump .env 全文）。
type LogLine struct {
	TS    string `json:"ts"`
	Level string `json:"level"` // info | warn | error
	Msg   string `json:"msg"`
}

// ───────────────────────── 签名与验签 ─────────────────────────

// CanonicalString 拼规范化串：op + "\n" + (job_id||"-") + "\n" + ts + "\n" + nonce。
// 抽成独立函数是为了后端 updateclient 抄写时逐字节对得上（契约 §7.4 互指要求）。
func CanonicalString(op, jobID string, ts int64, nonce string) string {
	jid := jobID
	if jid == "" {
		jid = "-"
	}
	return op + "\n" + jid + "\n" + fmt.Sprintf("%d", ts) + "\n" + nonce
}

// SignRequest 按 secret 给已填好 op/job_id/ts/nonce 的请求补 Sig 字段。
// 生产路径只有验签（Updater 是服务端）；签名单边留着是为了 README 的
// openssl/python 手动测试示例与后端实现互为镜像参照。
func SignRequest(r *Request, secret string) {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(CanonicalString(r.Op, r.JobID, r.TS, r.Nonce)))
	r.Sig = hex.EncodeToString(mac.Sum(nil))
}

const (
	// sigTolerance 是 ts 容差 ±60s（契约 §5.2）：后端容器与宿主时钟漂移 + 网络延迟的余量。
	sigTolerance = 60 * time.Second
	// nonceLRUCap 是防重放缓存容量（契约 §5.2：1024 条）。
	nonceLRUCap = 1024
)

// VerifyRequest 校验一条请求：ts 容差 → nonce 重放 → HMAC 恒等比较。
// secret 为空时 **不看 ts 直接拒**（fail-closed，契约 §5.2）——所以调用方
// 在 secret 为空时仍可走本机 CLI 通道（socket.go 里由 CLI 侧不经此函数）。
func VerifyRequest(r *Request, secret string) error {
	if r.TS <= 0 || r.Nonce == "" || r.Sig == "" {
		return fmt.Errorf("缺少 ts/nonce/sig 之一")
	}
	// 先挡时钟偏差再进 LRU：超窗的重放没必要占缓存位。
	skew := time.Since(time.UnixMilli(r.TS))
	if skew < 0 {
		skew = -skew
	}
	if skew > sigTolerance {
		return fmt.Errorf("ts 超出 ±60s 容差（偏差 %v）", skew)
	}
	// fail-closed：secret 没配 → 任何签名都不可信。
	if secret == "" {
		return fmt.Errorf("UPDATE_HMAC_SECRET 未配置（fail-closed）")
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(CanonicalString(r.Op, r.JobID, r.TS, r.Nonce)))
	// 必须 hex 编码后再比：r.Sig 是 64 字符 ASCII hex，mac.Sum 是 32 字节裸摘要。
	// 铺设日实锤——这里少了 EncodeToString 时 hmac.Equal 拿 64 字节对 32 字节，
	// 恒等比较永假 = 逢签必拒（后端/secret/socket 全部无辜），而既有测试没有
	// Sign→Verify 全链路回环，对称盲区放过了它。golden 向量测试补防。
	if !hmac.Equal([]byte(strings.ToLower(r.Sig)), []byte(hex.EncodeToString(mac.Sum(nil)))) {
		return fmt.Errorf("HMAC 不匹配")
	}
	// HMAC 过了才记 nonce：防的是「合法签名重发」，伪造者过不了上一关。
	return noteNonce(r.Nonce)
}

// nonceLRU 是 map + 双链表风格的环形淘汰（此处用 slice 当 FIFO 队列，
// 容量 1024 下 append+copy 的开销可忽略，换来无指针、无 panic 面）。
type nonceLRU struct {
	mu    sync.Mutex
	set   map[string]struct{}
	queue []string
}

var globalNonce = &nonceLRU{set: make(map[string]struct{}, nonceLRUCap)}

// noteNonce 记录 nonce 并做 LRU 淘汰；已存在则返回重放错误。
func noteNonce(nonce string) error {
	globalNonce.mu.Lock()
	defer globalNonce.mu.Unlock()
	if _, dup := globalNonce.set[nonce]; dup {
		return fmt.Errorf("nonce 重放: %.16s…", nonce)
	}
	globalNonce.set[nonce] = struct{}{}
	globalNonce.queue = append(globalNonce.queue, nonce)
	if len(globalNonce.queue) > nonceLRUCap {
		evict := globalNonce.queue[0]
		globalNonce.queue = globalNonce.queue[1:]
		delete(globalNonce.set, evict)
	}
	return nil
}
