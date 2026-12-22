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
//   - 日志只记语义与镜像引用、digest 截 19 位（契约 §5.4）；全量 digest 只落 state.json。
//
// P30b 两处扩展：
//   - **canary 灰度**（canaryRollingUpdate）：一次更新拆成 api 先走 → 观察窗 → web 再走。
//     api 是全链路健康判定的载体（healthcheck + 版本复核都打在它身上），web 只是静态壳；
//     api 灰度失败时 web 还没被碰，回滚半径只有 api 一个容器。CANARY=false 退回一把 recreate。
//   - **digest 审计留痕**：digest_verifying 通过后把两个 digest 记进 job 状态，
//     healthy 后以 pin 注释形式回写进 compose .env（与镜像行同一次原子写）。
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
	//    两镜像一起 pull：灰度不省这一步——web 的镜像也要在动 web 之前就位，
	//    否则第二段 recreate 会现场去 GHCR 拉，把「灰度」变成「二次赌博」。
	//
	//    ⚠️ pin 必须先于 pull 落笔（铺设日 job 20261222-113750 实锤）：
	//    compose pull 的目标 tag 来自 .env——旧顺序「pull → 校验 → 写 pin」里
	//    pull 读到的还是 .env 里的旧 tag（34.0.0，本地已有 7 秒空转），回头
	//    inspect 目标 tag（34.0.4）自然 "No such image" → digest_mismatch 回滚。
	//    改成「写 pin → pull → 校验」：失败时 rollbackOrFail 照旧恢复
	//    last_good.env 并 up -d（锚点在 ③ 已写，容器还是旧镜像在跑，
	//    .env 短暂指向新 tag 无副作用——重建只会发生在回滚或 ⑦ 的 up 里）。
	//    pin 注释行仍按契约 §14.1.1 留在 ⑦f（digest 审计盖章），这次只提前
	//    两行镜像指针本身。
	r.store.Transition(st, "recreating", "info", fmt.Sprintf(
		"改写 .env 镜像指针 → %s / %s（先于 pull，compose 才拉得到目标 tag）", m.APIRef(), m.WebRef()))
	if err := r.writeEnvImages(m.APIRef(), m.WebRef(), "", ""); err != nil {
		st.FailureClass = strPtr(ClassComposeError)
		r.rollbackOrFail(st, m, ClassComposeError, err.Error())
		return
	}

	r.store.Transition(st, "pulling", "info", "docker compose pull api web 开始")
	if err := r.ghcrLogin(); err != nil {
		st.FailureClass = strPtr(ClassPullFailed)
		r.rollbackOrFail(st, m, ClassPullFailed, err.Error())
		return
	}
	if code, out := r.composeRun(nil, "pull", "api", "web"); code != 0 {
		r.logTail(st, out)
		st.FailureClass = strPtr(ClassPullFailed)
		r.rollbackOrFail(st, m, ClassPullFailed, fmt.Sprintf("compose pull 退出码 %d", code))
		return
	}
	r.store.Transition(st, "pulling", "info", "docker compose pull api web 完成")

	// ⑤ digest_verifying：inspect RepoDigests 与 manifest digest 比对。
	//    通过后顺手把两个 digest 记进 job 状态（P30b E2 审计留痕）：
	//    日志只截 19 位给人看，state.json / history 留全量——「这台机器跑过哪个
	//    不可变镜像」只能靠它回答，tag 是会被重新推的。
	apiDigest, webDigest, err := r.inspectDigests(m)
	if err != nil {
		st.FailureClass = strPtr(ClassDigestMismatch)
		r.rollbackOrFail(st, m, ClassDigestMismatch, err.Error())
		return
	}
	st.AppliedAPIDigest = apiDigest
	st.AppliedWebDigest = webDigest
	r.store.Transition(st, "digest_verifying", "info", fmt.Sprintf(
		"digest 校验通过：api %s / web %s", shortDigest(apiDigest), shortDigest(webDigest)))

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

	// ⑦ recreating：.env 两行镜像指针已在 pull 之前改写（见 ④ 的注释——
	//    compose pull 读 .env 定目标 tag，pin 必须走在 pull 前面）。
	//    这里补的是「镜像已就位、pull 已通过」的确认节拍；canary 段的
	//    PhaseDetail 从这里起算。
	//    pin 注释这一步**先剥不写**：契约 §14.1.1 把写 pin 放在 ⑦f（⑦e 探针通过之后），
	//    此刻新版还没跑起来，pin 上去就等于给没验过的镜像盖章。
	//    失败进 ⑦f 之前旧 pin 已被剥掉是预期形态（宁可暂时没有，也不要一条陈旧的）。
	r.store.Transition(st, "recreating", "info", "镜像就位，重建 api / web")
	if r.cfg.Canary {
		st.PhaseDetail = PhaseAPIRecreate
	}
	if err := r.writeEnvImages(m.APIRef(), m.WebRef(), "", ""); err != nil {
		st.FailureClass = strPtr(ClassComposeError)
		r.rollbackOrFail(st, m, ClassComposeError, err.Error())
		return
	}

	if r.cfg.Canary {
		// ⑦′ canary：api 先走 → 观察窗 → web 再走 → ⑦f 补 pin。
		// failure_class 由 canary 段自己判定（四类都可能：compose_error /
		// health_timeout / version_mismatch / web_unhealthy），统一在这里进回滚分支。
		class, reason, ok := r.canaryRollingUpdate(st, m)
		if !ok {
			st.FailureClass = strPtr(class)
			r.rollbackOrFail(st, m, class, reason)
			return
		}
	} else {
		// ⑦″ 非 canary：P30 原样一把 recreate
		if code, out := r.composeRun(nil, "up", "-d", "--no-deps", "api", "web"); code != 0 {
			r.logTail(st, out)
			st.FailureClass = strPtr(ClassComposeError)
			r.rollbackOrFail(st, m, ClassComposeError, fmt.Sprintf("compose up 退出码 %d", code))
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
			st.FailureClass = strPtr(ClassHealthTimeout)
			r.rollbackOrFail(st, m, ClassHealthTimeout, err.Error())
			return
		}
		r.store.Transition(st, "waiting_healthy", "info", "健康检查通过")

		// ⑨ version_checking：health.version == manifest.version
		r.store.Transition(st, "version_checking", "info", "复核 /api/health 的 version 字段")
		gotVersion := health.Data.Version
		if gotVersion != m.Version {
			st.FailureClass = strPtr(ClassVersionMismatch)
			r.rollbackOrFail(st, m, ClassVersionMismatch, fmt.Sprintf(
				"version 复核失败：期望 %s 实得 %s", m.Version, gotVersion))
			return
		}
	}

	// ⑦f 写 pinned-* 审计注释行（契约 §14.1.2）：新版已经跑起来、digest 也对上了，
	//     此刻才给这两个 digest 盖章。灰度与否都走这一步——审计留痕不该依赖灰度开关。
	//     与 ⑦ 共用同一个 writeEnvImages（内核 renderEnvFile），只是这次带 digest。
	r.store.Transition(st, "version_checking", "info", "写 .env 的 pinned-*-digest 审计注释行")
	st.PhaseDetail = PhasePinned
	if err := r.writeEnvImages(m.APIRef(), m.WebRef(), apiDigest, webDigest); err != nil {
		// pin 写失败不该把一次成功的升级拖成回滚：镜像已经在新版上健康跑了，
		// 丢的只是一行给人看的注释。warn 进日志、state 里留痕，继续归档。
		appendLog(st, "warn", "写 pinned 注释行失败（不影响本次升级）: "+err.Error())
		_ = r.store.Save(st)
	} else {
		appendLog(st, "info", fmt.Sprintf("pinned 注释行已写入 .env：api %s / web %s",
			shortDigest(apiDigest), shortDigest(webDigest)))
		_ = r.store.Save(st)
	}

	// ⑩ healthy：归档 + 清 dump + 释放锁。
	// phase_detail 清空：契约 §14.1.1 的终态口径是「state=healthy → phase 空」，
	// 分段游标只在执行期有意义。
	st.PhaseDetail = ""
	finish("healthy", "", false, fmt.Sprintf("更新完成：%s（%s）%s",
		m.Version, m.CommitShort, canarySuffix(r.cfg.Canary)))
}

// canarySuffix 给终态日志加一句「这次是灰度上的」，让人 grep history 时一眼分组。
func canarySuffix(canary bool) string {
	if canary {
		return "（canary 两段式：api → 观察窗 → web）"
	}
	return "（一把 recreate）"
}

// ───────────────────────── canary 两段式 recreate ─────────────────────────
//
// 为什么这么切：api 是全链路健康判定的载体——healthcheck 打它、版本复核打它、
// 业务流量也走它；web 只是 nginx 静态壳，起不起来跟数据面无关。于是
// 「api 换新 → 观察窗内它稳不稳 → 稳了再动 web」把风险最高的那一跳单独隔离：
// api 出问题回滚时 web 还压着旧容器，用户看到的仍是「旧 web + 旧 api」的旧世界。
//
// 代价是更新窗口多一个观察窗（CANARY_STABLE，默认 30s），且 .env 在
// 「api 新 / web 旧」的窗口期里描述的是未来状态——这个窗口是刻意的：
// compose 只在 up 那一刻读 .env，web 没被 up 就还是旧容器在跑。
//
// 返回 (failure_class, reason, ok)：ok=false 时 class 必非空，
// 调用方据此置 st.FailureClass 并进 rollbackOrFail（回滚不分段，api web 一把回）。
func (r *Runner) canaryRollingUpdate(st *JobState, m *Manifest) (string, string, bool) {
	// ── ⑦a 第一段：api ──（phase 已由调用方置 api_recreate）
	r.store.Transition(st, "recreating", "info",
		"canary api：docker compose up -d --no-deps api（web 暂不动）")
	if code, out := r.composeRun(nil, "up", "-d", "--no-deps", "api"); code != 0 {
		r.logTail(st, out)
		return ClassComposeError, fmt.Sprintf("canary api compose up 退出码 %d", code), false
	}
	r.store.Transition(st, "recreating", "info", "docker compose up -d --no-deps api 完成")

	// ── ⑦b api 健康轮询 + version 复核（都打在 api 上，同 §6.3 第 8-9 步） ──
	st.PhaseDetail = PhaseAPIHealthy
	deadline := time.Now().Add(r.cfg.HealthTimeout)
	st.DeadlineAt = deadline.UTC().Format(time.RFC3339)
	_ = r.store.Save(st)
	r.store.Transition(st, "waiting_healthy", "info", "canary api：轮询 "+r.cfg.APIHealthURL)
	health, err := r.waitHealthy(deadline)
	if err != nil {
		return ClassHealthTimeout, "canary api " + err.Error(), false
	}
	r.store.Transition(st, "waiting_healthy", "info", "canary api 健康检查通过")

	r.store.Transition(st, "version_checking", "info", "canary api：复核 /api/health 的 version 字段")
	if gotVersion := health.Data.Version; gotVersion != m.Version {
		return ClassVersionMismatch, fmt.Sprintf(
			"canary api version 复核失败：期望 %s 实得 %s", m.Version, gotVersion), false
	}
	r.store.Transition(st, "version_checking", "info",
		fmt.Sprintf("canary api 复核通过（%s），准备进入观察窗", m.Version))

	// ── ⑦c 观察窗 ──
	// 窗长是 CANARY_STABLE 自己算的，不复用 ⑦b 的健康 deadline：后者是「api 多久
	// 该起来」，前者是「起来之后再看多久」，两件事挤一个 deadline 会让窗随
	// HEALTH_TIMEOUT 摆动（配了 120s 就白等 120s）。
	st.PhaseDetail = PhaseCanaryStable
	r.store.Transition(st, "waiting_healthy", "info", fmt.Sprintf(
		"canary 观察窗 %v：api 已在新版稳定运行（每 %v 复查一次健康，窗内挂掉即灰度失败）",
		r.cfg.CanaryStable, canaryProbeInterval))
	if err := r.observeCanary(time.Now().Add(r.cfg.CanaryStable)); err != nil {
		return ClassHealthTimeout, "canary 观察窗内 api 不健康: " + err.Error(), false
	}
	r.store.Transition(st, "waiting_healthy", "info", fmt.Sprintf(
		"canary 观察窗 %v 通过：api 已在新版稳定运行，放行 web", r.cfg.CanaryStable))

	// ── ⑦d web recreate + ⑦e web 探针 ──
	st.PhaseDetail = PhaseWebRecreate
	r.store.Transition(st, "recreating", "info", "canary web：docker compose up -d --no-deps web")
	if code, out := r.composeRun(nil, "up", "-d", "--no-deps", "web"); code != 0 {
		r.logTail(st, out)
		return ClassComposeError, fmt.Sprintf("canary web compose up 退出码 %d", code), false
	}
	r.store.Transition(st, "recreating", "info", "docker compose up -d --no-deps web 完成")

	r.store.Transition(st, "recreating", "info", fmt.Sprintf(
		"canary web 探针 %s，最长 %v（nginx 起来必有 HTTP 响应，状态码不挑）",
		r.cfg.WebHealthURL, canaryWebProbeTimeout))
	if err := r.waitWebHealthy(time.Now().Add(canaryWebProbeTimeout)); err != nil {
		return ClassWebUnhealthy, err.Error(), false
	}
	r.store.Transition(st, "recreating", "info", "canary web 探针有响应，web 段通过")

	return "", "", true
}

// rollbackOrFail 是 4-9 任一失败的公共分支：恢复 last_good.env → up → 再轮询健康。
// 回滚后健康 → healthy 且 rolled_back=true；回滚也挂 → failed。
// failure_class 已在调用处置好（记录「为什么升级失败」），回滚成功不改写它。
func (r *Runner) rollbackOrFail(st *JobState, m *Manifest, class, reason string) {
	appendLog(st, "error", fmt.Sprintf("%s → 回滚（%s）", class, reason))
	// 回滚不分段：无论灰度死在哪一段，都是一把 up api web 全量回旧世界。
	// phase_detail 此刻**保留原值**（能看出死在 canary_stable 还是 web_recreate），
	// 由 failedFinish / 回滚成功那两条终态路径清空——契约的「终态 phase 空」口径
	// 落在终态上，执行期留着游标反而有用。
	r.store.Transition(st, "rolling_back", "info",
		"恢复 last_good.env 并重建（回滚不分段：api web 一把 up -d --no-deps）")

	lgAPI, lgWeb, err := ReadLastGood(r.paths)
	if err != nil {
		appendLog(st, "error", "无 last_good 锚点，无法回滚: "+err.Error())
		st.RolledBack = false
		failedFinish(r, st, class)
		return
	}
	// 两个 digest 传空：.env 指回旧 tag，而「旧 tag 对应哪个 digest」要翻
	// history 才知道，pin 注释此刻说不清就宁可剥掉（见 writeEnvImages 注释）。
	if err := r.writeEnvImages(lgAPI, lgWeb, "", ""); err != nil {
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
	// 回滚成功也不清 AppliedAPIDigest：它是「这次 job 尝试并校验过的镜像」的留痕，
	// 抹掉反而丢信息——RolledBack=true 已经说明它没跑成。
	// phase_detail 要清：终态口径是 phase 空（分段游标只在执行期有意义）。
	st.PhaseDetail = ""
	st.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	st.State = "healthy"
	_ = r.store.Save(st)
	_ = ArchiveHistory(r.paths, st)
	r.pruneDumps()
	r.releaseLock()
}

// failedFinish 是回滚也失败的终态。phase_detail 同样清空——
// 「死在哪一段」这件事已经写在 failure_class 与最后几条日志里了。
func failedFinish(r *Runner, st *JobState, class string) {
	st.State = "failed"
	st.PhaseDetail = ""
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
		// P30b：canary 分段细节 + digest 审计，随 status 原样带出（omitempty，
		// 老 job 快照里没这两个字段就是空串，前端按空处理）。
		PhaseDetail:      st.PhaseDetail,
		AppliedAPIDigest: st.AppliedAPIDigest,
		AppliedWebDigest: st.AppliedWebDigest,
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

		// 手动回滚同样不分段、也不带 pin：与自动回滚一致（digest 走空 → 剥注释）。
		// 回滚成功后 .env 指回旧 tag，此刻没人知道旧 tag 对应哪个 digest，
		// 留一条说不清出处的注释比没有更误导人。
		st.PhaseDetail = ""
		r.store.Transition(st, "rolling_back", "info", "恢复 last_good.env 并重建")
		if err := r.writeEnvImages(lgAPI, lgWeb, "", ""); err != nil {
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
		st.PhaseDetail = ""
		st.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		_ = r.store.Save(st)
		_ = ArchiveHistory(r.paths, st)
		r.pruneDumps()
		r.releaseLock()
	}()
	return jobID, "", nil
}

// ───────────────────────── exec 封装 ─────────────────────────

// composeRun 拼 `<COMPOSE_BIN [compose] -f COMPOSE_FILE --project-directory COMPOSE_DIR <子命令>>`，
// stdout+stderr 合并返回 (exitCode, output)。env 透传 os.Environ + COMPOSE_PROJECT_DIR
// （compose 认这个定位 .env）。输出由调用方 logTail 截 4KB 进日志。
// stdin 非 nil 时喂给子进程（pg_dump 的重定向、docker login 的 --password-stdin 用）。
//
// 铺设日实锤（job 20261222-111257）：COMPOSE_BIN=docker（插件形态）时必须补
// `compose` 子命令 token，否则拼出 `docker -f ... pull` 撞 docker 自己的 flag
// 解析器 → "unknown shorthand flag: 'f' in -f" 退出码 125。独立二进制形态
// （docker-compose）反之不补。判据用 basename：docker → 插件形态。
func (r *Runner) composeRun(stdin []byte, args ...string) (int, string) {
	head := []string{"-f", r.cfg.ComposeFile, "--project-directory", r.cfg.ComposeDir}
	if filepath.Base(r.cfg.ComposeBin) == "docker" {
		head = append([]string{"compose"}, head...)
	}
	full := append(head, args...)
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

	// 手动拼 args（composeRun 帮不了：Stdout 要重定向到 dump 文件）。
	// compose token 必须与 composeRun 同款按 basename 补——铺设日 v34.0.5 的
	// pg_dump exit 125 就是这里绕开 composeRun 后把「缺 compose」的病又带了一遍。
	head := []string{"-f", r.cfg.ComposeFile, "--project-directory", r.cfg.ComposeDir}
	if filepath.Base(r.cfg.ComposeBin) == "docker" {
		head = append([]string{"compose"}, head...)
	}
	args := append(head, "exec", "-T", "postgres", "pg_dump", "-U", "apex", "-d", "apexnexus", "-Fc")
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

// ───────────────────────── canary 观察窗与 web 探针 ─────────────────────────

const (
	// canaryProbeInterval 是观察窗内的健康复查间隔（契约语义：每 5s 一次）。
	canaryProbeInterval = 5 * time.Second
	// canaryProbeTimeout 是单次观察探测的 HTTP 超时：健康接口是本地回环，
	// 5s 还没答就是没答（不跟 waitHealthy 的 5s 抢语义，这里是「窗内掉线判定」）。
	canaryProbeTimeout = 5 * time.Second
	// canaryWebProbeTimeout 是 web 段的总预算：nginx 起来是毫秒级的事，
	// 30s 拿不到任何响应只能是端口没映射或容器起崩了。
	canaryWebProbeTimeout = 30 * time.Second
	// canaryWebProbeInterval 是 web 探针的重试间隔（容器创建 + nginx 冷启动约 1-3s）。
	canaryWebProbeInterval = 3 * time.Second
)

// observeCanary 在观察窗内每 canaryProbeInterval 复查一次 api 健康，
// 任意一次探测失败即返回错误（= 灰度失败）。
//
// 为什么「一拍失败就判死」而不给重试余量：能走到这里说明 api 已经过了
// waitHealthy 与版本复核两道，观察窗里再掉一次是「新版本上线后偶发 500 /
// OOM 重启」的典型形态——正是灰度要抓的东西，容忍它等于把窗口白扔。
// 探测超时另有一个上限（canaryProbeTimeout），不会让窗口的最后一次探测拖过 deadline。
func (r *Runner) observeCanary(deadline time.Time) error {
	client := &http.Client{Timeout: canaryProbeTimeout}
	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil // 窗满且全程没掉线：灰度通过
		}
		// 窗尾不足一个间隔时只睡到 deadline，别多睡一拍把观察窗拖长。
		sleep := canaryProbeInterval
		if sleep > remaining {
			sleep = remaining
		}
		time.Sleep(sleep)
		if err := r.probeAPIAlive(client); err != nil {
			return err
		}
	}
}

// probeAPIAlive 是观察窗的单次探测：只要求 HTTP 200 且 status=ok。
// version 不重复比——它刚在 version_checking 比过，窗内要抓的是「掉了/歪了」，
// 不是「又变了」（后者是另一次更新的事，不归这一段管）。
func (r *Runner) probeAPIAlive(client *http.Client) error {
	resp, err := client.Get(r.cfg.APIHealthURL)
	if err != nil {
		return fmt.Errorf("GET %s: %w", r.cfg.APIHealthURL, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: HTTP %d", r.cfg.APIHealthURL, resp.StatusCode)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	var out healthResp
	if err := json.Unmarshal(body, &out); err != nil {
		return fmt.Errorf("健康响应不是合法 JSON: %w", err)
	}
	if out.Data.Status != "ok" {
		return fmt.Errorf("status=%q（非 ok）", out.Data.Status)
	}
	return nil
}

// waitWebHealthy 轮询 WEB_HEALTH_URL 到 deadline，期望拿到**任意 HTTP 响应**
// （2xx/3xx/404 都算通：nginx 只要活着就会回，探的是「端口有人应」而不是业务语义）。
// 判定细节：5xx 算「还在挣扎」继续轮询——web 容器起来时后端反代可能先回 502，
// 那不是 web 不健康；连接层错误（拒绝/超时）同理继续等；只有 deadline 到点才算
// web_unhealthy。最后一次判定依据留在错误消息里，日志能直接看出卡在哪。
func (r *Runner) waitWebHealthy(deadline time.Time) error {
	client := &http.Client{Timeout: canaryProbeTimeout}
	last := "尚无响应"
	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return fmt.Errorf("web 探针 %s 在 %v 内没拿到可用响应（最后一次：%s）",
				r.cfg.WebHealthURL, canaryWebProbeTimeout, last)
		}
		code, err := probeWebStatus(client, r.cfg.WebHealthURL)
		switch {
		case err != nil:
			last = fmt.Sprintf("连接失败: %v", err)
		case code < http.StatusInternalServerError:
			return nil // 2xx/3xx/404/499…：nginx 应答了，web 段通过
		default:
			last = fmt.Sprintf("HTTP %d", code)
		}
		sleep := canaryWebProbeInterval
		if sleep > remaining {
			sleep = remaining
		}
		time.Sleep(sleep)
	}
}

// probeWebStatus 只取状态码，响应体丢掉（nginx 首页几十 KB 没必要读）。
func probeWebStatus(client *http.Client, url string) (int, error) {
	resp, err := client.Get(url)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	return resp.StatusCode, nil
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

// pin 注释前缀：digest 审计留痕在 .env 里的形态（P30b E2）。
// 写成注释而不是键，是因为 compose 读 .env 时注释无意义、不会被当成变量，
// 而运维打开 .env 一眼就能看到「这两个 tag 此刻钉在哪个 digest 上」。
const (
	pinAPICommentPrefix = "# pinned-api-digest="
	pinWebCommentPrefix = "# pinned-web-digest="
)

// writeEnvImages 改写 .env 的 API_IMAGE/WEB_IMAGE 两行（tmp+rename 原子写），
// 并顺带维护紧跟其后的 pin 注释。行存在就替换，不存在就在文件尾追加——
// .env 是人工维护的，键序不保证。PREV_API_IMAGE/PREV_WEB_IMAGE 顺手写旧值
// （契约 §4：仅回滚参考，Updater 维护）。
//
// apiDigest/webDigest 传空串 = 本次不写 pin、并剥掉旧的：回滚路径正是这种情况——
// .env 指回了旧 tag，而「旧 tag 对应哪个 digest」得翻 history 才知道，
// 留一条说不清出处的注释比没有更误导人。
//
// 为什么 pin 注释必须和镜像行共用这一个函数（而不是再写一个 writeEnvPins）：
// 两者要在**同一次原子写**里落地。分成两个函数就存在「.env 已是新镜像、pin 还是
// 上一版」的中间态，而 compose 读 .env 不看注释、只有人看——这种不一致最阴：
// 出事时你信了那条注释，就去 pull 了错的 digest。
func (r *Runner) writeEnvImages(apiRef, webRef, apiDigest, webDigest string) error {
	path := r.cfg.EnvPath()
	raw, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("读 .env: %w", err)
	}
	oldAPI := r.envImage("API_IMAGE")
	oldWeb := r.envImage("WEB_IMAGE")

	body := renderEnvFile(string(raw), oldAPI, oldWeb, apiRef, webRef, apiDigest, webDigest)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(body), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// renderEnvFile 是 writeEnvImages 的纯函数内核（文本进、文本出，好单测）：
// 剥旧 pin → 记 PREV_* → 换两行镜像 → 在镜像行下方重插 pin。
func renderEnvFile(raw, oldAPI, oldWeb, apiRef, webRef, apiDigest, webDigest string) string {
	lines := strings.Split(strings.TrimRight(raw, "\n"), "\n")

	// ① 先剥旧 pin 注释：必须走在替换镜像行之前。反过来的话新注释插到镜像行下方、
	//    旧注释却留在原位（或更下方），每次更新叠一层。
	lines = stripPinComments(lines)

	// ② 旧值先记进 PREV_*（仅回滚参考）
	lines = setEnvKey(lines, "PREV_API_IMAGE", oldAPI)
	lines = setEnvKey(lines, "PREV_WEB_IMAGE", oldWeb)
	lines = setEnvKey(lines, "API_IMAGE", apiRef)
	lines = setEnvKey(lines, "WEB_IMAGE", webRef)

	// ③ pin 两行成块贴在镜像行下方（契约 §14.1.2 的 dotenv 示例就是这个形状：
	//    API_IMAGE / WEB_IMAGE 之后紧跟 pinned-api / pinned-web 两行）。
	//    为什么是「成块」而不是各贴各的键下面：两行连在一起才好一眼读全、
	//    也才好被「摘旧行再追加」的幂等逻辑整块替换；散开写的话人工删一行
	//    会留下不对称的残骸。
	lines = insertPinBlock(lines, apiDigest, webDigest)

	return strings.Join(lines, "\n") + "\n"
}

// setEnvKey 就地替换 key 行（命中多行全替换），没有则追加到文件尾。
func setEnvKey(lines []string, key, val string) []string {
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

// stripPinComments 剥掉所有 pin 注释行（含手工留下的重复行与带缩进变体）。
// 用 out[:0:0] 起新切片而不是复用 lines 的底层数组：lines 可能来自 ReadFile
// 的字符串切片，原地写会污染调用方手里的 raw 视图。
func stripPinComments(lines []string) []string {
	out := lines[:0:0]
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, pinAPICommentPrefix) || strings.HasPrefix(t, pinWebCommentPrefix) {
			continue
		}
		out = append(out, l)
	}
	return out
}

// insertPinBlock 把两行 pin 注释成块插在镜像行下方：以 WEB_IMAGE 行为锚点
// （契约 §14.1.2 的示例形状），没有 WEB_IMAGE 行就退到 API_IMAGE 行，
// 两行都没有（理论上不会，setEnvKey 已保证）就落到文件尾。
// 两个 digest 都为空 → 不插（配合 stripPinComments 就是「只剥不写」，回滚路径如此）。
// 只给非空的那个写行：单侧缺 digest 时不至于留下一行空值的假注释。
func insertPinBlock(lines []string, apiDigest, webDigest string) []string {
	if apiDigest == "" && webDigest == "" {
		return lines
	}
	block := make([]string, 0, 2)
	if apiDigest != "" {
		block = append(block, pinAPICommentPrefix+apiDigest)
	}
	if webDigest != "" {
		block = append(block, pinWebCommentPrefix+webDigest)
	}
	anchor := -1
	for _, key := range []string{"WEB_IMAGE", "API_IMAGE"} {
		for i, l := range lines {
			if strings.HasPrefix(strings.TrimSpace(l), key+"=") {
				anchor = i
				break
			}
		}
		if anchor >= 0 {
			break
		}
	}
	out := make([]string, 0, len(lines)+len(block))
	out = append(out, lines[:anchor+1]...)
	out = append(out, block...)
	return append(out, lines[anchor+1:]...)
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
