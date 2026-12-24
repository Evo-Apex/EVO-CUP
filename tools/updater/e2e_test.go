package main

// 波 P65：Updater 全流水线 E2E——假 manifest + 假健康 + 假 docker（ComposeBin
// 配置驱动，指向假脚本），Runner 的 check → apply → pull → digest → dump →
// recreate → health → version 复核 → 回滚全链路在进程内跑通，不碰真 docker.sock、
// 不碰 GHCR、不碰真 compose 项目。
//
// 四个场景：
//  1.  happy path：35.13.4 → 99.0.0 一路 healthy，.env 改写 + pinned 注释 + last_good 锚。
//  2.  version mismatch 回滚：健康端点报旧版 → version_mismatch → 回滚 → healthy+rolled_back。
//  3.  digest mismatch 回滚：假 inspect 报错误 digest → digest_mismatch → 同上。
//  4.  socket 协议层：UDS + HMAC 签名 check/apply/status + 坏签名 E_BADSIG。
//
// 假 docker 的 env 传递：composeRun 用 os.Environ() 拼 Env，ghcrLogin /
// imageRepoDigest 不设 Env（默认继承）——t.Setenv 的 E2E_DOCKER_LOG /
// E2E_FAKE_DIGEST 三种调用形态都能收到。

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const (
	e2eCurAPI  = "ghcr.io/ytmour/apexnexus-api:35.13.4"
	e2eCurWeb  = "ghcr.io/ytmour/apexnexus-web:35.13.4"
	e2eNewVer  = "99.0.0"
	e2eDigest  = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	e2eSecret  = "e2e-hmac-secret"
	e2eAPIRepo = "ghcr.io/ytmour/apexnexus-api"
)

// e2eHarness 把一次 E2E 需要的一切（临时目录 / 假 docker / 假服务 / Runner）
// 打包在一起，四个测试各取所需。
type e2eHarness struct {
	t           *testing.T
	ComposeDir  string
	StateDir    string
	SocketPath  string
	ComposeBin  string
	DockerLog   string
	HealthURL   string
	ManifestURL string
	Runner      *Runner
	Cfg         *Config
}

// newE2EHarness 起一套全假环境。healthVersion 是健康端点回报的版本
// （mismatch 场景传旧版触发 version_mismatch）。
func newE2EHarness(t *testing.T, healthVersion string) *e2eHarness {
	t.Helper()
	root := t.TempDir()
	h := &e2eHarness{
		t:          t,
		ComposeDir: filepath.Join(root, "compose"),
		StateDir:   filepath.Join(root, "state"),
		SocketPath: filepath.Join(root, "u.sock"),
		DockerLog:  filepath.Join(root, "docker.log"),
	}
	if err := os.MkdirAll(h.ComposeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(h.StateDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// .env：当前版本 35.13.4（readEnvImages 从这里读 current_version）。
	env := fmt.Sprintf("API_IMAGE=%s\nWEB_IMAGE=%s\nGIT_SHA=c968b92\n", e2eCurAPI, e2eCurWeb)
	if err := os.WriteFile(filepath.Join(h.ComposeDir, ".env"), []byte(env), 0o644); err != nil {
		t.Fatal(err)
	}

	// 假 docker：日志落 DockerLog；image inspect 回 E2E_FAKE_DIGEST（默认对）。
	h.ComposeBin = writeFakeDocker(t, root, h.DockerLog)
	t.Setenv("E2E_DOCKER_LOG", h.DockerLog)
	t.Setenv("E2E_FAKE_DIGEST", e2eDigest)

	// 假 manifest：release.json 全字段（契约 §2）。
	manifest := Manifest{
		Schema: 1, Version: e2eNewVer, Tag: "v" + e2eNewVer,
		Commit: "0123456789abcdef", CommitShort: "deadbee",
		PublishedAt: "2026-12-25T00:00:00Z",
		APIImage:    e2eAPIRepo, APITag: e2eNewVer,
		WebImage: "ghcr.io/ytmour/apexnexus-web", WebTag: e2eNewVer,
		APIDigest: e2eDigest, WebDigest: e2eDigest,
		RequiresDBMigrate: false, MigrationsAdded: []string{},
		Changelog: "e2e",
	}
	manifestSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(manifest)
	}))
	t.Cleanup(manifestSrv.Close)
	h.ManifestURL = manifestSrv.URL + "/release.json"

	// 假健康：version 可被场景改（atomic，mismatch 场景写旧版）。
	var hv atomic.Value
	hv.Store(healthVersion)
	healthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":{"status":"ok","version":%q}}`, hv.Load().(string))
	}))
	t.Cleanup(healthSrv.Close)
	h.HealthURL = healthSrv.URL + "/api/health"

	cfg := &Config{
		ComposeDir:    h.ComposeDir,
		ComposeFile:   "docker-compose.yml",
		ComposeBin:    h.ComposeBin,
		SocketPath:    h.SocketPath,
		StateDir:      h.StateDir,
		ManifestURL:   h.ManifestURL,
		HMACSecret:    e2eSecret,
		GHCRUser:      "e2e",
		GHCRToken:     "e2e-token",
		APIHealthURL:  h.HealthURL,
		WebHealthURL:  healthSrv.URL + "/",
		HealthTimeout: 10 * time.Second,
		DumpKeep:      3,
		Canary:        false, // E2E v1 走非 canary 直路；canary 路径另测
	}
	runner, err := NewRunner(cfg)
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	h.Runner = runner
	h.Cfg = cfg
	return h
}

// writeFakeDocker 按平台写假 docker 脚本并返回路径。
// 行为：全部参数 append 进日志；`image inspect` 输出 repo@E2E_FAKE_DIGEST；
// 其余一律退出 0（login / pull / up / pg_dump 都算成功）。
func writeFakeDocker(t *testing.T, root, logPath string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		p := filepath.Join(root, "fake-docker.cmd")
		script := "@echo off\r\n" +
			">>\"" + logPath + "\" echo %*\r\n" +
			"if \"%1\"==\"image\" (\r\n" +
			"  echo " + e2eAPIRepo + "@%E2E_FAKE_DIGEST%\r\n" +
			")\r\n" +
			"exit /b 0\r\n"
		if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := filepath.Join(root, "fake-docker")
	script := "#!/bin/sh\n" +
		"printf '%s\\n' \"$*\" >> \"" + logPath + "\"\n" +
		"case \"$1\" in\n" +
		"  image)\n" +
		"    printf '%s@%s\\n' \"" + e2eAPIRepo + "\" \"$E2E_FAKE_DIGEST\"\n" +
		"    ;;\n" +
		"esac\n" +
		"exit 0\n"
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

// waitJob 轮询 Status 直到终态（healthy / failed）或超时。
func (h *e2eHarness) waitJob(jobID string) StatusData {
	h.t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	var last StatusData
	for time.Now().Before(deadline) {
		st, err := h.Runner.Status(jobID)
		if err == nil {
			last = st
			if st.State == "healthy" || st.State == "failed" {
				return st
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	return last
}

func (h *e2eHarness) dockerLog() string {
	b, err := os.ReadFile(h.DockerLog)
	if err != nil {
		return ""
	}
	return string(b)
}

// TestE2EHappyPath 全绿路径：check → apply → healthy，.env / last_good / pin 全验。
func TestE2EHappyPath(t *testing.T) {
	h := newE2EHarness(t, e2eNewVer)

	// ① check：当前 35.13.4，最新 99.0.0，有更新。
	check, err := h.Runner.Check()
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if check.CurrentVersion != "35.13.4" {
		t.Errorf("current_version = %q, 期望 35.13.4", check.CurrentVersion)
	}
	if !check.HasUpdate || check.LatestVersion != e2eNewVer {
		t.Errorf("has_update=%v latest=%q，期望 true / %s", check.HasUpdate, check.LatestVersion, e2eNewVer)
	}
	if check.CurrentCommit != "c968b92" {
		t.Errorf("current_commit = %q, 期望 c968b92（.env GIT_SHA）", check.CurrentCommit)
	}

	// ② apply → jobID → 流水线跑到 healthy。
	jobID, errCode, err := h.Runner.Apply("", true)
	if err != nil || errCode != "" {
		t.Fatalf("Apply: code=%q err=%v", errCode, err)
	}
	st := h.waitJob(jobID)
	if st.State != "healthy" {
		t.Fatalf("state = %q（logs: %s），期望 healthy", st.State, logsTail(st))
	}
	if st.FailureClass != nil {
		t.Errorf("failure_class = %v, 期望 nil", *st.FailureClass)
	}
	if st.RolledBack {
		t.Error("rolled_back = true，期望 false")
	}
	if st.Target.Version != e2eNewVer {
		t.Errorf("target.version = %q, 期望 %s", st.Target.Version, e2eNewVer)
	}

	// ③ 假 docker 收到 login / pull / up。
	log := h.dockerLog()
	for _, want := range []string{"login ghcr.io", "pull api web", "up -d --no-deps api web"} {
		if !strings.Contains(log, want) {
			t.Errorf("docker 日志缺 %q：\n%s", want, log)
		}
	}

	// ④ .env 改写到新版 + pinned 注释行。
	envBytes, _ := os.ReadFile(filepath.Join(h.ComposeDir, ".env"))
	env := string(envBytes)
	if !strings.Contains(env, e2eAPIRepo+":"+e2eNewVer) {
		t.Errorf(".env 没指向新版：\n%s", env)
	}
	if !strings.Contains(env, "pinned-api-digest=") || !strings.Contains(env, "pinned-web-digest=") {
		t.Errorf(".env 缺 pinned 注释行：\n%s", env)
	}

	// ⑤ last_good.env 锚住旧版。
	lg, err := os.ReadFile(filepath.Join(h.StateDir, "last_good.env"))
	if err != nil {
		t.Fatalf("last_good.env: %v", err)
	}
	if !strings.Contains(string(lg), e2eCurAPI) {
		t.Errorf("last_good.env 没锚旧版：\n%s", lg)
	}
}

// TestE2ERollbackVersionMismatch 健康端点报旧版 → version_mismatch → 回滚成功
// （终态 healthy + rolled_back，回滚不分段：last_good.env + 一把 up）。
func TestE2ERollbackVersionMismatch(t *testing.T) {
	h := newE2EHarness(t, "35.13.4") // 健康永远报旧版

	jobID, errCode, err := h.Runner.Apply("", true)
	if err != nil || errCode != "" {
		t.Fatalf("Apply: code=%q err=%v", errCode, err)
	}
	st := h.waitJob(jobID)
	if st.State != "healthy" {
		t.Fatalf("state = %q（logs: %s），期望 healthy（回滚成功）", st.State, logsTail(st))
	}
	if !st.RolledBack {
		t.Error("rolled_back = false，期望 true")
	}
	if st.FailureClass == nil || *st.FailureClass != ClassVersionMismatch {
		got := "<nil>"
		if st.FailureClass != nil {
			got = *st.FailureClass
		}
		t.Errorf("failure_class = %s, 期望 version_mismatch", got)
	}
	// AppliedAPIDigest 留痕：digest 校验通过后才挂死（version 复核死在赋值之后），
	// 回滚成功也不清——「这次 job 尝试并校验过的镜像」是审计留痕。
	if st.AppliedAPIDigest == "" {
		t.Error("applied_api_digest 为空——digest 留痕被清了")
	}

	// .env 回指旧版（回滚写 last_good）。
	envBytes, _ := os.ReadFile(filepath.Join(h.ComposeDir, ".env"))
	if !strings.Contains(string(envBytes), e2eCurAPI) {
		t.Errorf(".env 没回指旧版：\n%s", envBytes)
	}
}

// TestE2ERollbackDigestMismatch 假 inspect 报错误 digest → digest_mismatch 回滚。
func TestE2ERollbackDigestMismatch(t *testing.T) {
	h := newE2EHarness(t, e2eNewVer)
	t.Setenv("E2E_FAKE_DIGEST", "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")

	jobID, errCode, err := h.Runner.Apply("", true)
	if err != nil || errCode != "" {
		t.Fatalf("Apply: code=%q err=%v", errCode, err)
	}
	st := h.waitJob(jobID)
	if st.State != "healthy" {
		t.Fatalf("state = %q（logs: %s），期望 healthy（回滚成功）", st.State, logsTail(st))
	}
	if !st.RolledBack {
		t.Error("rolled_back = false，期望 true")
	}
	if st.FailureClass == nil || *st.FailureClass != ClassDigestMismatch {
		got := "<nil>"
		if st.FailureClass != nil {
			got = *st.FailureClass
		}
		t.Errorf("failure_class = %s, 期望 digest_mismatch", got)
	}
	// AppliedAPIDigest 为空是对的：digest mismatch 死在赋值之前
	//（⑤ inspectDigests 报错 → 根本走不到 st.AppliedAPIDigest = ...）。
	if st.AppliedAPIDigest != "" {
		t.Errorf("applied_api_digest = %q，digest 自身 mismatch 时不该有留痕", st.AppliedAPIDigest)
	}
}

// TestE2ESocketProtocol socket 层：UDS + HMAC 签名 check/apply/status + 坏签名拒绝。
func TestE2ESocketProtocol(t *testing.T) {
	h := newE2EHarness(t, e2eNewVer)

	srv, err := NewSocketServer(h.Cfg, h.Runner)
	if err != nil {
		t.Fatalf("NewSocketServer: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	serveErr := make(chan error, 1)
	go func() { serveErr <- srv.Serve(ctx) }()

	// 等 socket 文件出现。
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(h.SocketPath); err == nil {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}

	call := func(req *Request) Response {
		t.Helper()
		conn, err := net.DialTimeout("unix", h.SocketPath, 5*time.Second)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(35 * time.Second))
		line, _ := json.Marshal(req)
		if _, err := conn.Write(append(line, '\n')); err != nil {
			t.Fatalf("write: %v", err)
		}
		sc := bufio.NewScanner(conn)
		sc.Buffer(make([]byte, 0, 64*1024), 128*1024)
		if !sc.Scan() {
			t.Fatalf("read: %v", sc.Err())
		}
		var resp Response
		if err := json.Unmarshal(sc.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		return resp
	}

	nonceSeq := 0
	newReq := func(op, jobID string) *Request {
		nonceSeq++
		r := &Request{Op: op, JobID: jobID, TS: time.Now().UnixMilli(), Nonce: fmt.Sprintf("e2enonce%08d", nonceSeq)}
		SignRequest(r, e2eSecret)
		return r
	}

	// ① check：签名请求 → ok + data.latest_version。
	resp := call(newReq("check", ""))
	if !resp.OK {
		t.Fatalf("check 失败: %+v", resp.Error)
	}
	var cd CheckData
	if err := json.Unmarshal(resp.Data, &cd); err != nil {
		t.Fatalf("check data: %v", err)
	}
	if cd.LatestVersion != e2eNewVer || !cd.HasUpdate {
		t.Errorf("check data = %+v, 期望 latest=%s has_update=true", cd, e2eNewVer)
	}

	// ② apply → job_id → status 轮询到 healthy。
	resp = call(newReq("apply", ""))
	if !resp.OK || resp.JobID == "" {
		t.Fatalf("apply 失败: job=%q err=%+v", resp.JobID, resp.Error)
	}
	deadline = time.Now().Add(30 * time.Second)
	var finalState string
	for time.Now().Before(deadline) {
		// job_id 必须在签名前塞进信封——CanonicalString 含 job_id 段，
		// 签完再塞 = 服务端按真 job_id 归一化，HMAC 必然对不上。
		sr := newReq("status", resp.JobID)
		resp = call(sr)
		if !resp.OK {
			t.Fatalf("status 失败: %+v", resp.Error)
		}
		var sd StatusData
		_ = json.Unmarshal(resp.Data, &sd)
		finalState = sd.State
		if sd.State == "healthy" || sd.State == "failed" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if finalState != "healthy" {
		t.Errorf("socket 流水线终态 = %q, 期望 healthy", finalState)
	}

	// ③ 坏签名 → E_BADSIG（nonce 用没见过的字面量，确保死在签名而不是重放上）。
	bad := &Request{Op: "check", TS: time.Now().UnixMilli(), Nonce: "e2enoncedeabef001", Sig: "deadbeef"}
	resp = call(bad)
	if resp.OK {
		t.Error("坏签名居然过了，期望 E_BADSIG")
	} else if resp.Error == nil || resp.Error.Code != "E_BADSIG" {
		got := "<nil>"
		if resp.Error != nil {
			got = resp.Error.Code
		}
		t.Errorf("坏签名错误码 = %s, 期望 E_BADSIG", got)
	}

	cancel()
	<-serveErr
}

// logsTail 把 job 日志压成一行，失败时一眼看到卡在哪。
func logsTail(st StatusData) string {
	parts := make([]string, 0, len(st.Logs))
	for i, l := range st.Logs {
		if i > len(st.Logs)-6 {
			parts = append(parts, l.Msg)
		}
	}
	return strings.Join(parts, " | ")
}