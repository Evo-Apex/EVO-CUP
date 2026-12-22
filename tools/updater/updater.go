// updater.go 是核心 Runner：check / apply 流水线 / status / 手动回滚，
// 加 compose 子进程封装。契约 §6.3 的执行序在这里逐行落地。
//
// 设计要点（为什么这么写）：
//   - apply 是**两段式**：同步段拿锁、锚 last_good、生成 job_id、落盘 queued，
//     然后**立即返回 job_id**；异步段在 goroutine 里跑 pull→…→healthy。
//     这样 api 容器在「被自己 recreate」之前已经把 job_id 交回浏览器（契约 §0 不变量 4）。
//   - 锁用 mkdir（O_EXCL 语义）而不是 flock：锁目录本身就在 STATE_DIR 下，
//     进程崩了留个空目录比留个 flock 好判断——启动时看 lock/ 里有没有 job 文件即可。
//   - .env 改写走 tmp+rename：与 state.json 同一套原子纪律，避免 compose 读到半截。
//   - 日志只记语义与镜像引用、digest 截 19 位（契约 §5.4）。
package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Runner 是四个 op 的执行体。SocketServer 持有它，socket 层只做传输与验签。
type Runner struct {
	cfg   *Config
	paths StatePaths
	store *StateStore

	manifestCache manifestCache
	// manifestHTTP 单独构造（15s 超时），健康轮询另用一个（短超时高频打）。
	manifestHTTP http.Client

	// applyMu 保证同一进程内只有一个 apply/rollback 流水线在跑（进程级串行，
	// mkdir 锁是跨重启的持久化版；两者叠加防同进程 goroutine 竞态）。
	applyMu sync.Mutex
}

func NewRunner(cfg *Config) (*Runner, error) {
	paths := cfg.Paths()
	// 状态目录布局一次性建齐：history/dumps 是流水线要写的，socket 目录在 listen 里建。
	for _, d := range []string{paths.Root, paths.History, paths.Dumps} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return nil, fmt.Errorf("创建状态目录 %s: %w", d, err)
		}
	}
	r := &Runner{
		cfg:   cfg,
		paths: paths,
		store: newStateStore(paths),
	}
	r.manifestHTTP = http.Client{Timeout: 15 * time.Second}
	return r, nil
}

// ───────────────────────── op: check ─────────────────────────

// Check 拉 manifest（5 分钟缓存）对比 .env 当前 API_IMAGE 的 tag 与远端 version。
// current_version 从 .env 的 tag 段取（去 v 前缀）；tag 缺失时退化为 "unknown"。
func (r *Runner) Check() (CheckData, error) {
	m, cachedAt, err := r.fetchManifest()
	if err != nil {
		return CheckData{}, err
	}

	// current_version 从 .env 的 API_IMAGE tag 段取（去 v 前缀）；
	// curWeb 不参与判定，只作日志/排错参考留痕。
	curAPI, curWeb := r.readEnvImages()
	curVersion := tagOf(curAPI)
	if curVersion == "" {
		curVersion = "unknown"
	}

	data := CheckData{
		CurrentVersion:    curVersion,
		CurrentCommit:     r.envValue("GIT_SHA"),
		LatestVersion:     m.Version,
		HasUpdate:         curVersion != m.Version && VersionLess(curVersion, m.Version),
		Changelog:         m.Changelog,
		RequiresDBMigrate: m.RequiresDBMigrate,
		MigrationsAdded:   m.MigrationsAdded,
		PublishedAt:       m.PublishedAt,
		TargetAPIImage:    m.APIRef(),
		TargetWebImage:    m.WebRef(),
		ManifestCachedAt:  cachedAt.UTC().Format(time.RFC3339),
	}
	if data.MigrationsAdded == nil {
		data.MigrationsAdded = []string{}
	}
	_ = curWeb // web 镜像不参与版本判定，留作排错参考
	return data, nil
}

// ───────────────────────── op: apply（同步段） ─────────────────────────

// Apply 是异步 job 的同步段：拿锁 → 锚 last_good → 生成 job_id → 落盘 queued → 起 goroutine。
// 返回 (jobID, errCode, err)：errCode 非空表示是协议级拒绝（E_BUSY / E_CONFIRM_REQUIRED /
// E_VERSION_MISMATCH），err 为空时 jobID 有意义。
func (r *Runner) Apply(targetVersion string, confirmMigration bool) (string, string, error) {
	r.applyMu.Lock()
	defer r.applyMu.Unlock()

	// ① 先拉 manifest（要 version / digest / confirm 判定都从这里来）
	m, _, err := r.fetchManifest()
	if err != nil {
		return "", "", err
	}

	// target_version 缺省用缓存 manifest 的 latest；带了但与 manifest 不符 → E_VERSION_MISMATCH。
	if targetVersion != "" && targetVersion != m.Version {
		return "", "E_VERSION_MISMATCH", fmt.Errorf("请求 target_version=%s 与 manifest %s 不符", targetVersion, m.Version)
	}
	targetVersion = m.Version

	// requires_db_migrate=true 且没确认 → E_CONFIRM_REQUIRED（Updater 也挡一层，后端挡更早）。
	if m.RequiresDBMigrate && !confirmMigration {
		return "", "E_CONFIRM_REQUIRED", fmt.Errorf("需要迁移确认（migrations_added=%d 条）", len(m.MigrationsAdded))
	}

	// ② 拿锁：mkdir 已存在即 E_BUSY（O_EXCL 语义）
	if err := r.acquireLock(targetVersion); err != nil {
		return "", "E_BUSY", err
	}

	// ③ 锚 last_good：先读 .env 当前两行写进 last_good.env（动手前先有退路）
	curAPI, curWeb := r.readEnvImages()
	if err := WriteLastGood(r.paths, curAPI, curWeb); err != nil {
		r.releaseLock()
		return "", "", fmt.Errorf("写 last_good.env: %w", err)
	}

	// ④ 生成 job_id 与初始状态
	jobID := newJobID(m.CommitShort)
	st := &JobState{
		JobID:     jobID,
		State:     "queued",
		StartedAt: time.Now().UTC().Format(time.RFC3339),
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		CommitSHA: m.CommitShort,
		Target:    JobImages{APIImage: m.APIRef(), WebImage: m.WebRef(), Version: m.Version},
		Previous:  JobImages{APIImage: curAPI, WebImage: curWeb, Version: tagOf(curAPI)},
	}
	appendLog(st, "info", fmt.Sprintf("job 创建：目标 %s（commit %s），当前 %s",
		m.Version, m.CommitShort, tagOf(curAPI)))
	if err := r.store.Save(st); err != nil {
		r.releaseLock()
		return "", "", fmt.Errorf("落盘 state.json: %w", err)
	}
	// 锁目录里记 job_id，崩溃后人工能看出是谁占着
	_ = os.WriteFile(filepath.Join(r.paths.Lock, "job_id"), []byte(jobID), 0o644)

	// ⑤ 同步返回 job_id；流水线进 goroutine
	go r.runPipeline(st, m)
	return jobID, "", nil
}

// ───────────────────────── 流水线（异步段） ─────────────────────────

// runPipeline 是契约 §6.3 的 4-10 步 + 失败回滚分支。
func (r *Runner) runPipeline(st *JobState, m *Manifest) {
	r.applyMu.Lock() // 与同步段共用，保证进程内串行（同步段 return 后这里接着拿）
	defer r.applyMu.Unlock()

	finish := func(state, class string, rolledBack bool, msg string) {
		st.RolledBack = rolledBack
		if class != "" {
			c := class
			st.FailureClass = &c
		}
		appendLog(st, levelOf(state), msg)
		st.State = state
		st.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		_ = r.store.Save(st)
		_ = ArchiveHistory(r.paths, st)
		r.pruneDumps()
		r.releaseLock()
	}

	// ④ pulling：先 docker login（配了凭据才登），再 compose pull api web
	r.store.Transition(st, "pulling", "info", "docker compose pull api web 开始")
	if err := r.ghcrLogin(); err != nil {
		st.FailureClass = strPtr("pull_failed")
		r.rollbackOrFail(st, m, "pull_failed", err.Error())
		return
	}
	if code, out := r.composeRun(nil, "pull", "api", "web"); code != 0 {
		r.logTail(st, out)
		st.FailureClass = strPtr("pull_failed")
		r.rollbackOrFail(st, m, "pull_failed", fmt.Sprintf("compose pull 退出码 %d", code))
		return
	}
	r.store.Transition(st, "pulling", "info", "docker compose pull api web 完成")

	// ⑤ digest_verifying：inspect RepoDigests 与 manifest digest 比对
	if _, _, err := r.inspectDigests(m); err != nil {
		st.FailureClass = strPtr("digest_mismatch")
		r.rollbackOrFail(st, m, "digest_mismatch", err.Error())
		return
	}
	r.store.Transition(st, "digest_verifying", "info", fmt.Sprintf(
		"digest 校验通过：api %s / web %s", shortDigest(m.APIDigest), shortDigest(m.WebDigest)))

	// ⑥ dumping：pg_dump -Fc 到 dumps/<job>.dump；失败仅 warn 不中断
	st.DumpPath = filepath.Join(r.paths.Dumps, st.JobID+".dump")
	r.store.Transition(st, "dumping", "info", "pg_dump 升级前快照")
	if err := r.dumpPostgres(st); err != nil {
		r.logTail(st, err.Error())
		st.FailureClass = nil // warn 不置位
		appendLog(st, "warn", "pg_dump 失败（继续升级）: "+err.Error())
		_ = r.store.Save(st)
	} else {
		appendLog(st, "info", "pg_dump 完成: "+filepath.Base(st.DumpPath))
		_ = r.store.Save(st)
	}

	// ⑦ recreating：改 .env 两行（tmp+rename）→ compose up -d --no-deps api web
	r.store.Transition(st, "recreating", "info", fmt.Sprintf(
		"改写 .env 镜像指针 → %s / %s", m.APIRef(), m.WebRef()))
	if err := r.writeEnvImages(m.APIRef(), m.WebRef()); err != nil {
		st.FailureClass = strPtr("compose_error")
		r.rollbackOrFail(st, m, "compose_error", err.Error())
		return
	}
	if code, out := r.composeRun(nil, "up", "-d", "--no-deps", "api", "web"); code != 0 {
		r.logTail(st, out)
		st.FailureClass = strPtr("compose_error")
		r.rollbackOrFail(st, m, "compose_error", fmt.Sprintf("compose up 退出码 %d", code))
		return
	}
	r.store.Transition(st, "recreating", "info", "docker compose up -d --no-deps api web 完成")

	// ⑧ waiting_healthy：轮询至 deadline
	deadline := time.Now().Add(r.cfg.HealthTimeout)
	st.DeadlineAt = deadline.UTC().Format(time.RFC3339)
	_ = r.store.Save(st)
	r.store.Transition(st, "waiting_healthy", "info", "轮询 "+r.cfg.APIHealthURL)
	health, err := r.waitHealthy(deadline)
	if err != nil {
		st.FailureClass = strPtr("health_timeout")
		r.rollbackOrFail(st, m, "health_timeout", err.Error())
		return
	}
	r.store.Transition(st, "waiting_healthy", "info", "健康检查通过")

	// ⑨ version_checking：health.version == manifest.version
	r.store.Transition(st, "version_checking", "info", "复核 /api/health 的 version 字段")
	gotVersion := health.Data.Version
	if gotVersion != m.Version {
		st.FailureClass = strPtr("version_mismatch")
		r.rollbackOrFail(st, m, "version_mismatch", fmt.Sprintf(
			"version 复核失败：期望 %s 实得 %s", m.Version, gotVersion))
		return
	}

	// ⑩ healthy：归档 + 清 dump + 释放锁
	finish("healthy", "", false, fmt.Sprintf("更新完成：%s（%s）", m.Version, m.CommitShort))
}

// rollbackOrFail 是 4-9 任一失败的公共分支：恢复 last_good.env → up → 再轮询健康。
// 回滚后健康 → healthy 且 rolled_back=true；回滚也挂 → failed。
// failure_class 已在调用处置好（记录「为什么升级失败」），回滚成功不改写它。
func (r *Runner) rollbackOrFail(st *JobState, m *Manifest, class, reason string) {
	appendLog(st, "error", fmt.Sprintf("%s → 回滚（%s）", class, reason))
	r.store.Transition(st, "rolling_back", "info", "恢复 last_good.env 并重建")

	lgAPI, lgWeb, err := ReadLastGood(r.paths)
	if err != nil {
		appendLog(st, "error", "无 last_good 锚点，无法回滚: "+err.Error())
		st.RolledBack = false
		failedFinish(r, st, class)
		return
	}
	if err := r.writeEnvImages(lgAPI, lgWeb); err != nil {
		appendLog(st, "error", "回滚写 .env 失败: "+err.Error())
		failedFinish(r, st, class)
		return
	}
	if code, out := r.composeRun(nil, "up", "-d", "--no-deps", "api", "web"); code != 0 {
		r.logTail(st, out)
		appendLog(st, "error", fmt.Sprintf("回滚 compose up 退出码 %d", code))
		failedFinish(r, st, class)
		return
	}

	deadline := time.Now().Add(r.cfg.HealthTimeout)
	st.DeadlineAt = deadline.UTC().Format(time.RFC3339)
	if _, err := r.waitHealthy(deadline); err != nil {
		appendLog(st, "error", "回滚后健康检查仍失败: "+err.Error())
		failedFinish(r, st, class)
		return
	}
	appendLog(st, "info", fmt.Sprintf("回滚完成：回到 %s / %s", lgAPI, lgWeb))
	st.RolledBack = true
	st.Previous = JobImages{APIImage: lgAPI, WebImage: lgWeb, Version: tagOf(lgAPI)}
	st.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	st.State = "healthy"
	_ = r.store.Save(st)
	_ = ArchiveHistory(r.paths, st)
	r.pruneDumps()
	r.releaseLock()
}

// failedFinish 是回滚也失败的终态。
func failedFinish(r *Runner, st *JobState, class string) {
	st.State = "failed"
	st.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_ = r.store.Save(st)
	_ = ArchiveHistory(r.paths, st)
	r.pruneDumps()
	r.releaseLock()
}

// ───────────────────────── op: status ─────────────────────────

// Status 查 job 状态：空 jobID 读 state.json；否则 state.json 优先、history/ 兜底。
func (r *Runner) Status(jobID string) (StatusData, error) {
	var st *JobState
	var err error
	if jobID == "" {
		st, err = r.store.Load()
	} else {
		st, err = r.store.Load()
		// state.json 里没有这个 job（或 state.json 都没了）→ 翻 history/
		if err != nil || st == nil || st.JobID != jobID {
			var hs *JobState
			hs, err = LoadHistory(r.paths, jobID)
			if hs != nil {
				st = hs
			}
		}
	}
	if err != nil {
		return StatusData{}, err
	}
	if st == nil {
		return StatusData{}, fmt.Errorf("没有 job 记录")
	}
	return StatusData{
		JobID:        st.JobID,
		State:        st.State,
		FailureClass: st.FailureClass,
		StartedAt:    st.StartedAt,
		UpdatedAt:    st.UpdatedAt,
		DeadlineAt:   st.DeadlineAt,
		RolledBack:   st.RolledBack,
		Target:       st.Target,
		Previous:     st.Previous,
		Logs:         st.Logs,
	}, nil
}

// ───────────────────────── op: rollback（手动路径） ─────────────────────────

// ManualRollback 是契约 §5.3 ④ 手动回滚：回到 last_good.env 并重建，
// 走的是与自动分支同一个 rolling_back 逻辑，只是 job_id 新开一个。
func (r *Runner) ManualRollback() (string, string, error) {
	r.applyMu.Lock()
	defer r.applyMu.Unlock()

	lgAPI, lgWeb, err := ReadLastGood(r.paths)
	if err != nil {
		return "", "E_NOTFOUND", fmt.Errorf("手动回滚缺 last_good.env: %w", err)
	}
	// 目标版本已经是 last_good 了还回滚个啥
	curAPI, _ := r.readEnvImages()
	if curAPI == lgAPI {
		return "", "E_VERSION_MISMATCH", fmt.Errorf("当前 %s 已是 last_good，无需回滚", curAPI)
	}

	if err := r.acquireLock("rollback:" + lgAPI); err != nil {
		return "", "E_BUSY", err
	}

	jobID := newJobID("rb")
	st := &JobState{
		JobID:     jobID,
		State:     "queued",
		StartedAt: time.Now().UTC().Format(time.RFC3339),
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		Target:    JobImages{APIImage: lgAPI, WebImage: lgWeb, Version: tagOf(lgAPI)},
		Previous:  JobImages{APIImage: curAPI, WebImage: r.envImage("WEB_IMAGE"), Version: tagOf(curAPI)},
	}
	appendLog(st, "info", fmt.Sprintf("手动回滚：%s → %s", curAPI, lgAPI))
	if err := r.store.Save(st); err != nil {
		r.releaseLock()
		return "", "", err
	}
	_ = os.WriteFile(filepath.Join(r.paths.Lock, "job_id"), []byte(jobID), 0o644)

	go func() {
		r.applyMu.Lock()
		defer r.applyMu.Unlock()

		r.store.Transition(st, "rolling_back", "info", "恢复 last_good.env 并重建")
		if err := r.writeEnvImages(lgAPI, lgWeb); err != nil {
			appendLog(st, "error", "回滚写 .env 失败: "+err.Error())
			failedFinish(r, st, "compose_error")
			return
		}
		if code, out := r.composeRun(nil, "up", "-d", "--no-deps", "api", "web"); code != 0 {
			r.logTail(st, out)
			appendLog(st, "error", fmt.Sprintf("回滚 compose up 退出码 %d", code))
			failedFinish(r, st, "compose_error")
			return
		}
		deadline := time.Now().Add(r.cfg.HealthTimeout)
		st.DeadlineAt = deadline.UTC().Format(time.RFC3339)
		if _, err := r.waitHealthy(deadline); err != nil {
			appendLog(st, "error", "回滚后健康检查仍失败: "+err.Error())
			failedFinish(r, st, "health_timeout")
			return
		}
		appendLog(st, "info", "手动回滚完成")
		st.RolledBack = true
		st.State = "healthy"
		st.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		_ = r.store.Save(st)
		_ = ArchiveHistory(r.paths, st)
		r.pruneDumps()
		r.releaseLock()
	}()
	return jobID, "", nil
}

// ───────────────────────── exec 封装 ─────────────────────────

// composeRun 拼 `COMPOSE_BIN -f COMPOSE_FILE --project-directory COMPOSE_DIR <子命令>`，
// stdout+stderr 合并返回 (exitCode, output)。env 透传 os.Environ + COMPOSE_PROJECT_DIR
// （compose 认这个定位 .env）。输出由调用方 logTail 截 4KB 进日志。
// stdin 非 nil 时喂给子进程（pg_dump 的重定向、docker login 的 --password-stdin 用）。
func (r *Runner) composeRun(stdin []byte, args ...string) (int, string) {
	full := append([]string{"-f", r.cfg.ComposeFile, "--project-directory", r.cfg.ComposeDir}, args...)
	cmd := exec.Command(r.cfg.ComposeBin, full...)
	cmd.Dir = r.cfg.ComposeDir
	cmd.Env = append(os.Environ(), "COMPOSE_PROJECT_DIR="+r.cfg.ComposeDir)
	if stdin != nil {
		cmd.Stdin = strings.NewReader(string(stdin))
	}
	out, err := cmd.CombinedOutput() // 退出码在 err（*exec.ExitError）里
	return exitCodeOf(err), string(out)
}

// exitCodeOf 从 CombinedOutput 的 err 里取退出码：非 ExitError（进程没起起来）
// 回 -1，好让日志里区分「命令本身失败」与「命令跑完但退出码非 0」。
func exitCodeOf(err error) int {
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode()
	}
	if err != nil {
		return -1
	}
	return 0
}

// ───────────────────────── compose 子步骤 ─────────────────────────

// ghcrLogin 把 GHCR_TOKEN 经 stdin 传给 `docker login ghcr.io -u USER --password-stdin`。
// --password-stdin 而非 --password：token 不进 ps 的命令行（防同机 ls 偷看）。
// 没配凭据（公开仓库）直接跳过。
func (r *Runner) ghcrLogin() error {
	if r.cfg.GHCRToken == "" || r.cfg.GHCRUser == "" {
		return nil // 公开仓库，免登录
	}
	cmd := exec.Command(r.cfg.ComposeBin, "login", "ghcr.io", "-u", r.cfg.GHCRUser, "--password-stdin")
	cmd.Stdin = strings.NewReader(r.cfg.GHCRToken)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("docker login ghcr.io: %w: %s", err, tail(string(out), 512))
	}
	return nil
}

// inspectDigests 对两个镜像跑 `docker image inspect --format '{{index .RepoDigests 0}}'`，
// 与 manifest 的 api_digest/web_digest 比对（去 @ 前缀比 sha256:hex 段）。
// 任一缺失或不匹配 → digest_mismatch。
func (r *Runner) inspectDigests(m *Manifest) (string, string, error) {
	apiDigest, err := r.imageRepoDigest(m.APIRef())
	if err != nil {
		return "", "", fmt.Errorf("api 镜像 %s: %w", m.APIRef(), err)
	}
	webDigest, err := r.imageRepoDigest(m.WebRef())
	if err != nil {
		return "", "", fmt.Errorf("web 镜像 %s: %w", m.WebRef(), err)
	}
	if !digestEqual(apiDigest, m.APIDigest) {
		return apiDigest, webDigest, fmt.Errorf("api digest 不匹配：实得 %s 期望 %s",
			shortDigest(apiDigest), shortDigest(m.APIDigest))
	}
	if !digestEqual(webDigest, m.WebDigest) {
		return apiDigest, webDigest, fmt.Errorf("web digest 不匹配：实得 %s 期望 %s",
			shortDigest(webDigest), shortDigest(m.WebDigest))
	}
	return apiDigest, webDigest, nil
}

// imageRepoDigest 取单个镜像的 RepoDigests[0]。空输出视为「没拉到」。
func (r *Runner) imageRepoDigest(imageRef string) (string, error) {
	cmd := exec.Command(r.bin(), "image", "inspect", "--format", "{{index .RepoDigests 0}}", imageRef)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("image inspect: %w: %s", err, tail(string(out), 256))
	}
	d := strings.TrimSpace(string(out))
	if d == "" {
		return "", fmt.Errorf("image inspect 无 RepoDigests（镜像未 pull 到本地？）")
	}
	return d, nil
}

// digestEqual 只比 sha256 hex 段（两边都可能带 repo@ 前缀或裸 digest）。
func digestEqual(a, b string) bool {
	return normalizeDigest(a) == normalizeDigest(b)
}

func normalizeDigest(d string) string {
	if i := strings.LastIndex(d, "@"); i >= 0 {
		d = d[i+1:]
	}
	return strings.TrimSpace(d)
}

// dumpPostgres 跑 `compose exec -T postgres pg_dump -U apex -d apexnexus -Fc`，
// stdout 重定向到 dumps/<job>.dump。pg_dump 是二进制格式（-Fc），所以 stdout 直写文件。
func (r *Runner) dumpPostgres(st *JobState) error {
	os.MkdirAll(r.paths.Dumps, 0o755)
	outPath := st.DumpPath
	f, err := os.Create(outPath)
	if err != nil {
		return err
	}
	defer f.Close()

	args := []string{"-f", r.cfg.ComposeFile, "--project-directory", r.cfg.ComposeDir,
		"exec", "-T", "postgres", "pg_dump", "-U", "apex", "-d", "apexnexus", "-Fc"}
	cmd := exec.Command(r.cfg.ComposeBin, args...)
	cmd.Dir = r.cfg.ComposeDir
	cmd.Env = append(os.Environ(), "COMPOSE_PROJECT_DIR="+r.cfg.ComposeDir)
	cmd.Stdout = f
	cmd.Stderr = f // pg_dump 的进度/warn 也进 dump 文件尾，人工排查用
	if err := cmd.Run(); err != nil {
		_ = os.Remove(outPath) // 半截 dump 留着误导恢复
		return fmt.Errorf("pg_dump: %w", err)
	}
	return nil
}

// ───────────────────────── 健康轮询 ─────────────────────────

// healthResp 是 /api/health 的响应（契约 §1.4：data 里带 version）。
type healthResp struct {
	Data struct {
		Status  string `json:"status"`
		Version string `json:"version"`
	} `json:"data"`
}

// waitHealthy 每 3s 打一次 API_HEALTH_URL 直到 deadline；HTTP 200 且 status=ok 即通过。
// 返回最后一次拿到的 health 体（version_checking 步骤复用）。
func (r *Runner) waitHealthy(deadline time.Time) (healthResp, error) {
	client := &http.Client{Timeout: 5 * time.Second}
	var last healthResp
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		last = r.probeHealth(client)
		if last.Data.Status == "ok" && last.Data.Version != "" {
			return last, nil
		}
		if time.Now().After(deadline) {
			return last, fmt.Errorf("健康检查超时（%v），最后 status=%q version=%q",
				r.cfg.HealthTimeout, last.Data.Status, last.Data.Version)
		}
		<-ticker.C
	}
}

func (r *Runner) probeHealth(client *http.Client) healthResp {
	var out healthResp
	resp, err := client.Get(r.cfg.APIHealthURL)
	if err != nil {
		return out
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return out
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	_ = json.Unmarshal(body, &out)
	return out
}

// ───────────────────────── .env 读写 ─────────────────────────

// readEnvImages 从 compose 的 .env 读 API_IMAGE / WEB_IMAGE。
func (r *Runner) readEnvImages() (apiImage, webImage string) {
	return r.envImage("API_IMAGE"), r.envImage("WEB_IMAGE")
}

func (r *Runner) envImage(key string) string {
	raw, err := os.ReadFile(r.cfg.EnvPath())
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), key+"="); ok {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

// envValue 是 .env 单键读取（GIT_SHA 之类展示用）。
func (r *Runner) envValue(key string) string { return r.envImage(key) }

// writeEnvImages 改写 .env 的 API_IMAGE/WEB_IMAGE 两行（tmp+rename 原子写）。
// 行存在就替换，不存在就在文件尾追加——.env 是人工维护的，键序不保证。
// PREV_API_IMAGE/PREV_WEB_IMAGE 顺手写旧值（契约 §4：仅回滚参考，Updater 维护）。
func (r *Runner) writeEnvImages(apiRef, webRef string) error {
	path := r.cfg.EnvPath()
	raw, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("读 .env: %w", err)
	}
	oldAPI := r.envImage("API_IMAGE")
	oldWeb := r.envImage("WEB_IMAGE")

	lines := strings.Split(strings.TrimRight(string(raw), "\n"), "\n")
	setKey := func(lines []string, key, val string) []string {
		found := false
		for i, l := range lines {
			if strings.HasPrefix(strings.TrimSpace(l), key+"=") {
				lines[i] = key + "=" + val
				found = true
			}
		}
		if !found {
			lines = append(lines, key+"="+val)
		}
		return lines
	}
	// 先记旧值再改（PREV_* 参考用）
	_ = setKey(lines, "PREV_API_IMAGE", oldAPI)
	_ = setKey(lines, "PREV_WEB_IMAGE", oldWeb)
	lines = setKey(lines, "API_IMAGE", apiRef)
	lines = setKey(lines, "WEB_IMAGE", webRef)

	body := strings.Join(lines, "\n") + "\n"
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(body), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// ───────────────────────── 锁与杂项 ─────────────────────────

// acquireLock 是 mkdir 式锁：目录已存在即 E_BUSY。
func (r *Runner) acquireLock(_ string) error {
	if err := os.Mkdir(r.paths.Lock, 0o755); err != nil {
		if os.IsExist(err) {
			return fmt.Errorf("已有 job 在跑（锁目录 %s 存在）", r.paths.Lock)
		}
		return err
	}
	return nil
}

func (r *Runner) releaseLock() {
	_ = os.Remove(filepath.Join(r.paths.Lock, "job_id"))
	_ = os.Remove(r.paths.Lock)
}

func (r *Runner) pruneDumps() {
	if err := PruneDumps(r.paths, r.cfg.DumpKeep); err != nil {
		appendLogToStore(r.store, "warn", "清理旧 dump 失败: "+err.Error())
	}
}

// logTail 把子进程输出记进日志：先脱敏（secret 键打码）再截尾 4KB。
// 脱敏在截尾之前做，防止「截断把 KEY= 行拦腰砍掉一半」漏过打码。
func (r *Runner) logTail(st *JobState, out string) {
	appendLog(st, "info", tail(maskSecretsInOutput(out), 4096))
}

// newJobID 生成 "20060102-150405-<sha6或随机6>"。
func newJobID(commitShort string) string {
	suffix := "??????"
	if commitShort != "" {
		s := commitShort
		if len(s) > 6 {
			s = s[:6]
		}
		if len(s) < 6 {
			s = s + randHex(6-len(s))
		}
		suffix = s
	} else {
		suffix = randHex(6)
	}
	return time.Now().Format("20060102-150405") + "-" + suffix
}

func randHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "000000"[:n]
	}
	return hex.EncodeToString(b)[:n]
}

func tagOf(imageRef string) string {
	if i := strings.LastIndex(imageRef, ":"); i >= 0 {
		return imageRef[i+1:]
	}
	return ""
}

func strPtr(s string) *string { return &s }

func levelOf(state string) string {
	if state == "failed" {
		return "error"
	}
	return "info"
}

// tail 取字符串尾部 n 字节（日志截断：保留最新的输出）。
func tail(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return "…" + s[len(s)-n:]
}

// appendLogToStore 给无 job 上下文的杂项日志（dump 清理失败）用：挂在当前 state 上。
func appendLogToStore(s *StateStore, level, msg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current == nil {
		return
	}
	appendLog(s.current, level, msg)
	_ = writeStateJSON(s.paths.StateJSON, s.current)
}

// bin 是 docker CLI 名（image inspect / login 用，与 compose 同一个二进制）。
func (r *Runner) bin() string { return r.cfg.ComposeBin }
