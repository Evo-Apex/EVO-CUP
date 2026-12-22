// state.go 管 Updater 的持久化：state.json 原子写、last_good.env、history 快照、
// 日志环形缓冲与脱敏。
//
// 契约 §6.1 布局：
//
//	STATE_DIR/
//	  state.json      # 当前/最近 job 状态（tmp+rename 原子写）
//	  last_good.env   # 回滚锚点：API_IMAGE/WEB_IMAGE 两行
//	  history/        # 每个完成 job 一份快照
//	  dumps/          # pg_dump 快照
//	  lock/           # mkdir 式 job 锁
//
// 为什么 tmp+rename 而不是直接写：进程随时可能被 kill（升级把它自己也换掉、
// OOM、systemd stop），半截 JSON 会让下一次 status 解析炸掉。rename 在同一文件系统
// 内是原子的，读方要么看到旧文件要么看到新文件。
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// JobState 是 state.json / history 快照的完整结构，也是契约 §5.3 ③ status data 的落盘形态。
type JobState struct {
	JobID        string    `json:"job_id"`
	State        string    `json:"state"` // 契约 §5.4 状态机取值
	FailureClass *string   `json:"failure_class"`
	StartedAt    string    `json:"started_at"`
	UpdatedAt    string    `json:"updated_at"`
	DeadlineAt   string    `json:"deadline_at"`
	RolledBack   bool      `json:"rolled_back"`
	Target       JobImages `json:"target"`
	Previous     JobImages `json:"previous"`
	Logs         []LogLine `json:"logs"`
	// DumpPath 是本次 job 的 pg_dump 文件路径（rolling_back 后不清，供人工恢复）。
	DumpPath string `json:"dump_path,omitempty"`
	// CommitSHA 是目标 manifest 的 commit_short，进 job_id 后缀与日志。
	CommitSHA string `json:"commit_sha,omitempty"`

	// ── P30b：canary 阶段细节与 digest 审计留痕 ──
	//
	// PhaseDetail 是 state 之外的第二维：canary 模式下 recreating / waiting_healthy
	// 两个状态值会被「api 段」和「web 段」各用一次（刻意不新增枚举，前端映射表不用改），
	// 靠这个字段区分当下在哪一段。取值见 phase 常量组，空串 = 非 canary 或未进入分段。
	PhaseDetail string `json:"phase_detail,omitempty"`
	// AppliedAPIDigest / AppliedWebDigest 是 digest_verifying 通过后落定的两个镜像
	// digest（sha256:hex 全量）。为什么存全量而日志只截 19 位：state.json 是留痕载体
	// （审计要能回答「这台机器当时跑的是哪个不可变镜像」），日志是人读的、要短。
	AppliedAPIDigest string `json:"applied_api_digest,omitempty"`
	AppliedWebDigest string `json:"applied_web_digest,omitempty"`
}

// phase_detail 取值（契约 §14.1.1 冻结的五个值）。
//
// 为什么要有这一维：canary 模式下 recreating / waiting_healthy / version_checking
// 三个状态值会被 api 段和 web 段各用一次（刻意**不新增 state 枚举**，前端映射表不用改），
// 光看 state 分不清当下在哪一段。phase_detail 就是这个游标。
//
// 不变量：**state 集合不增、分段只看 phase_detail**；`CANARY=false` 时全程空字符串
// （P30b 之前的历史快照同理，向后兼容）。终态 healthy 时也清空。
const (
	// PhaseAPIRecreate：写 .env + `up -d --no-deps api`（web 还压着旧容器）。
	PhaseAPIRecreate = "api_recreate"
	// PhaseAPIHealthy：api 的健康轮询与 version 复核（契约表里 state 分别是
	// waiting_healthy / version_checking，phase 同值）。
	PhaseAPIHealthy = "api_healthy"
	// PhaseCanaryStable：观察窗，api 已在新版，每 5s 复查一次健康。
	PhaseCanaryStable = "canary_stable"
	// PhaseWebRecreate：web recreate + web 探针（⑦d/⑦e 同段）。
	PhaseWebRecreate = "web_recreate"
	// PhasePinned：⑦f 写 `# pinned-*-digest=` 审计注释行。
	PhasePinned = "pinned"
)

// StateStore 封装 state.json 读写 + 日志环形。Runner 持有一个。
type StateStore struct {
	mu      sync.Mutex
	paths   StatePaths
	current *JobState // 内存镜像：写盘前先过这里，避免每步 transition 都读盘
}

func newStateStore(paths StatePaths) *StateStore {
	return &StateStore{paths: paths}
}

// Load 从磁盘读 state.json；不存在返回 nil（首次运行/清理后）。
func (s *StateStore) Load() (*JobState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := os.ReadFile(s.paths.StateJSON)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var st JobState
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, fmt.Errorf("解析 state.json: %w", err)
	}
	s.current = &st
	return &st, nil
}

// Get 返回当前 job 的内存镜像（无则 nil）。
func (s *StateStore) Get() *JobState {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current == nil {
		return nil
	}
	cp := *s.current
	return &cp
}

// Save 原子写 state.json（tmp 同目录 + rename）。日志条数在写盘时截到 200 条环形。
func (s *StateStore) Save(st *JobState) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.current = st
	return writeStateJSON(s.paths.StateJSON, st)
}

// Transition 改状态并追加一条日志，落盘。level 默认 info。
func (s *StateStore) Transition(st *JobState, newState, level, msg string) {
	s.mu.Lock()
	st.State = newState
	st.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	appendLog(st, level, msg)
	s.current = st
	_ = writeStateJSON(s.paths.StateJSON, st) // 调用方在 goroutine 里，失败不追杀
	s.mu.Unlock()
}

// appendLog 追加日志并做环形截断（保留最近 200 条，契约 §6 要求）。
func appendLog(st *JobState, level, msg string) {
	if st.Logs == nil {
		st.Logs = make([]LogLine, 0, 8)
	}
	st.Logs = append(st.Logs, LogLine{
		TS:    time.Now().UTC().Format(time.RFC3339),
		Level: level,
		Msg:   msg,
	})
	if len(st.Logs) > 200 {
		st.Logs = st.Logs[len(st.Logs)-200:]
	}
}

// writeStateJSON 是 tmp+rename 原子写。同目录 tmp 保证 rename 不跨文件系统。
func writeStateJSON(path string, st *JobState) error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// ───────────────────────── last_good.env ─────────────────────────

// WriteLastGood 把「当前 .env 里的两行镜像指针」写进 last_good.env。
// 只写 API_IMAGE/WEB_IMAGE 两行——契约 §6.3 步骤 2：先锚点后动手。
// 格式与 .env 一致（KEY=VALUE），恢复时整行替换回去。
func WriteLastGood(paths StatePaths, apiImage, webImage string) error {
	body := fmt.Sprintf("API_IMAGE=%s\nWEB_IMAGE=%s\n", apiImage, webImage)
	tmp := paths.LastGood + ".tmp"
	if err := os.WriteFile(tmp, []byte(body), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, paths.LastGood)
}

// ReadLastGood 解析 last_good.env 回两行镜像。文件缺失/缺行返回错误，
// 调用方（rolling_back）据此判断「没有锚点可回」直接 failed。
func ReadLastGood(paths StatePaths) (apiImage, webImage string, err error) {
	raw, err := os.ReadFile(paths.LastGood)
	if err != nil {
		return "", "", fmt.Errorf("读 last_good.env: %w", err)
	}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if v, ok := strings.CutPrefix(line, "API_IMAGE="); ok {
			apiImage = strings.TrimSpace(v)
		} else if v, ok := strings.CutPrefix(line, "WEB_IMAGE="); ok {
			webImage = strings.TrimSpace(v)
		}
	}
	if apiImage == "" || webImage == "" {
		return apiImage, webImage, fmt.Errorf("last_good.env 缺少 API_IMAGE/WEB_IMAGE 行")
	}
	return apiImage, webImage, nil
}

// ───────────────────────── history ─────────────────────────

// ArchiveHistory 把 state.json 快照挪进 history/<job_id>.json（契约 §6.3 步骤 10）。
// 挪完 state.json 留在原地供 status 查询；history 是只增不改的历史。
func ArchiveHistory(paths StatePaths, st *JobState) error {
	if err := os.MkdirAll(paths.History, 0o755); err != nil {
		return err
	}
	dst := filepath.Join(paths.History, sanitizeJobID(st.JobID)+".json")
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(dst, raw, 0o644)
}

// LoadHistory 按 job_id 从 history/ 读快照。status 空 job_id 之外的回查路径。
func LoadHistory(paths StatePaths, jobID string) (*JobState, error) {
	dst := filepath.Join(paths.History, sanitizeJobID(jobID)+".json")
	raw, err := os.ReadFile(dst)
	if err != nil {
		return nil, err
	}
	var st JobState
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

// ───────────────────────── dumps 清理 ─────────────────────────

// PruneDumps 按 DUMP_KEEP 清旧 dump：列出 dumps/*.dump 按 mtime 降序，
// 保留最新 N 份，其余删。失败（权限/并发）只 warn 不中断升级。
func PruneDumps(paths StatePaths, keep int) error {
	if keep <= 0 {
		return nil
	}
	entries, err := os.ReadDir(paths.Dumps)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	type dump struct {
		name string
		mod  time.Time
	}
	var dumps []dump
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".dump") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		dumps = append(dumps, dump{e.Name(), info.ModTime()})
	}
	sort.Slice(dumps, func(i, j int) bool { return dumps[i].mod.After(dumps[j].mod) })
	for _, d := range dumps[min(keep, len(dumps)):] {
		_ = os.Remove(filepath.Join(paths.Dumps, d.name))
	}
	return nil
}

// sanitizeJobID 把 job_id 里可能出现的 '/' 等干掉（防御性：job_id 由我方生成，
// 但 history 回查时 job_id 来自请求，必须防路径穿越 —— filepath.Join 会吃掉 ../）。
func sanitizeJobID(id string) string {
	return strings.NewReplacer("/", "_", "\\", "_", "..", "_").Replace(id)
}

// ───────────────────────── 日志脱敏 ─────────────────────────

// shortDigest 把 "sha256:abcdef0123..." 截前 19 位（契约 §5.4：digest 截前 19 位）。
// "sha256:" 前缀 7 位 + 12 位 hex 足够定位一层层镜像，日志里不留全量 hash。
// 入参容忍完整 RepoDigest 形态（"repo@sha256:..."，docker inspect RepoDigests
// 的原样输出）：先取 @ 后的 digest 段再截——铺设日日志打出 "ghcr.io/ytmour/apex"
// 就是这个没剥壳。
func shortDigest(digest string) string {
	if i := strings.Index(digest, "@"); i >= 0 {
		digest = digest[i+1:]
	}
	if len(digest) <= 19 {
		return digest
	}
	return digest[:19]
}

// secretEnvKeys 是 .env 里的敏感键名单（契约 §4 敏感项原则）：
// 子进程输出（compose pull/up、image inspect）里万一整段转储了环境或 .env，
// 这几个键的值必须打码 —— 它们是全系统仅有的「永不入库」凭据。
var secretEnvKeys = []string{
	"POSTGRES_PASSWORD",
	"JWT_SECRET",
	"BOOTSTRAP_ADMIN_PASSWORD",
	"UPDATE_HMAC_SECRET",
	"GHCR_TOKEN",
}

// maskSecretsInOutput 逐行扫子进程输出：KEY 命中敏感名单 → 值换成 ***。
// 只打码名单内的键，镜像引用（API_IMAGE 等）保留 —— 日志要能看出在拉什么。
//
// 与 E2 的 digest 注释行确认过不打架：pin 注释形如 `# pinned-api-digest=sha256:...`，
// 它 (a) 以 # 开头，命中不了任何 `KEY=` 前缀比较；(b) 即便把 # 剥掉，键名
// "pinned-api-digest" 也不在 secretEnvKeys 名单里；(c) 它本来就不是敏感项——
// digest 是公开可查的镜像内容哈希，写进 .env 与 state.json 正是留痕的目的。
// 名单里那五个才是「永不入库」凭据，两者互不干涉。
func maskSecretsInOutput(text string) string {
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		for _, key := range secretEnvKeys {
			if strings.HasPrefix(trimmed, key+"=") {
				lines[i] = key + "=***"
				break
			}
		}
	}
	return strings.Join(lines, "\n")
}
