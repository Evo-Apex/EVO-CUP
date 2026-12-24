package updateclient

// 波 P67：updateclient ↔ Updater 契约对账（AUTO_UPDATE_CONTRACT §5.2/§7.4）。
//
// 契约 §7.4 刻意留两份签名实现：backend/internal/updateclient 一份、
// tools/updater/protocol.go 一份（避免抽共享包把 Updater 拖进后端 module 树）。
// 两份实现各改各的很容易漂——client_test.go 的 fake updater 里甚至藏着第三份
// （测试内联的签名串）。本文件把账对死：
//
//  1. **层 1 金向量**（纯函数，无进程）：sig 由 Updater 侧 SignRequest 算出
//     硬编码在这里，后端 sign() 必须逐字节相等——含 jobID 缺省走 "-" 的分支。
//     以后任何一边动了 CanonicalString 的拼法，这条先红。
//  2. **层 2 真进程 E2E**：go build tools/updater 起真二进制，假 manifest +
//     假健康 + 假 docker 三件假件喂它，后端 Client 走 UDS 打 check/apply/
//     status/rollback 四个 op——两份实现第一次在真实进程间对话。

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// ───────────────────────── 层 1：金向量 ─────────────────────────

// 这两个 sig 由 tools/updater 的 SignRequest（CanonicalString + HMAC-SHA256）
// 算出：secret="contract-secret"、op="status"、ts=1766630000000、
// nonce="0123456789abcdef0123456789abcdef"。jobID 一条带值、一条缺省（走 "-"）。
const (
	goldenSecret = "contract-secret"
	goldenTS     = int64(1766630000000)
	goldenNonce  = "0123456789abcdef0123456789abcdef"

	goldenSigWithJobID = "668e935d4de944b5c73878cb7ce4767b96d32b5333dbd5e6fe77424b510a06f3"
	goldenSigNoJobID   = "6f94435b29bb5ef09b993f4e5ac21f48c95de124a6fdc66c21ad2fed08cbf137"
)

func TestSignGoldenVectors(t *testing.T) {
	got := sign(goldenSecret, "status", "20261225-044328-deadbe", goldenTS, goldenNonce)
	if got != goldenSigWithJobID {
		t.Errorf("带 jobID 金向量漂移：\n got %s\nwant %s", got, goldenSigWithJobID)
	}
	// jobID 缺省：契约 §5.2 以字面 "-" 参与签名串——缺省与显式 "-" 必须同 sig。
	gotEmpty := sign(goldenSecret, "status", "", goldenTS, goldenNonce)
	if gotEmpty != goldenSigNoJobID {
		t.Errorf("缺省 jobID 金向量漂移：\n got %s\nwant %s", gotEmpty, goldenSigNoJobID)
	}
	gotDash := sign(goldenSecret, "status", "-", goldenTS, goldenNonce)
	if gotDash != goldenSigNoJobID {
		t.Errorf("显式 \"-\" 与缺省不同 sig：\n got %s\nwant %s", gotDash, goldenSigNoJobID)
	}
}

// ───────────────────────── 层 2：真进程 E2E ─────────────────────────

const (
	cSecret  = "contract-secret"
	cDigest  = "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
	cAPIRepo = "ghcr.io/ytmour/apexnexus-api"
	cNewVer  = "99.0.0"
	cCurAPI  = "ghcr.io/ytmour/apexnexus-api:35.13.4"
	cCurWeb  = "ghcr.io/ytmour/apexnexus-web:35.13.4"
	cWebRepo = "ghcr.io/ytmour/apexnexus-web"
)

var (
	buildOnce  sync.Once
	updaterBin string
	buildErr   error
)

// buildUpdater 编译 tools/updater 真二进制（包内一次，sync.Once 缓存）。
func buildUpdater() (string, error) {
	buildOnce.Do(func() {
		name := "updater"
		if runtime.GOOS == "windows" {
			name = "updater.exe"
		}
		tmp := filepath.Join(os.TempDir(), "apexnexus-contract-build")
		if err := os.MkdirAll(tmp, 0o755); err != nil {
			buildErr = err
			return
		}
		bin := filepath.Join(tmp, name)
		cmd := exec.Command("go", "build", "-o", bin, ".")
		cmd.Dir = filepath.Join("..", "..", "..", "tools", "updater")
		out, err := cmd.CombinedOutput()
		if err != nil {
			buildErr = fmt.Errorf("go build updater: %w: %s", err, tailOf(string(out), 512))
			return
		}
		updaterBin = bin
	})
	return updaterBin, buildErr
}

type contractHarness struct {
	t        *testing.T
	Client   *Client
	Socket   string
	Compose  string // compose 目录（.env 断言用）
	StateDir string
	proc     *exec.Cmd
}

// startContractHarness 起一套：假 manifest + 假健康 + 假 docker + 真 Updater 进程。
func startContractHarness(t *testing.T) *contractHarness {
	t.Helper()
	bin, err := buildUpdater()
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	composeDir := filepath.Join(root, "compose")
	stateDir := filepath.Join(root, "state")
	socketPath := filepath.Join(root, "u.sock")
	dockerLog := filepath.Join(root, "docker.log")
	for _, d := range []string{composeDir, stateDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	// .env：当前 35.13.4。
	if err := os.WriteFile(filepath.Join(composeDir, ".env"),
		[]byte("API_IMAGE="+cCurAPI+"\nWEB_IMAGE="+cCurWeb+"\nGIT_SHA=c968b92\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// 假 docker。
	fakeDocker := writeContractFakeDocker(t, root, dockerLog)

	// 假 manifest + 假健康。
	manifest := map[string]any{
		"schema": 1, "version": cNewVer, "tag": "v" + cNewVer,
		"commit": "0123456789abcdef", "commit_short": "deadbee",
		"published_at": "2026-12-25T00:00:00Z",
		"api_image":    cAPIRepo, "api_tag": cNewVer,
		"web_image": cWebRepo, "web_tag": cNewVer,
		"api_digest": cDigest, "web_digest": cDigest,
		"requires_db_migrate": false, "migrations_added": []string{},
		"changelog": "contract",
	}
	manifestSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(manifest)
	}))
	t.Cleanup(manifestSrv.Close)
	healthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":{"status":"ok","version":%q}}`, cNewVer)
	}))
	t.Cleanup(healthSrv.Close)

	// config.env。
	cfg := strings.Join([]string{
		"COMPOSE_DIR=" + composeDir,
		"COMPOSE_FILE=docker-compose.yml",
		"COMPOSE_BIN=" + fakeDocker,
		"SOCKET_PATH=" + socketPath,
		"STATE_DIR=" + stateDir,
		"RELEASE_MANIFEST_URL=" + manifestSrv.URL + "/release.json",
		"UPDATE_HMAC_SECRET=" + cSecret,
		"GHCR_USER=e2e",
		"GHCR_TOKEN=e2e-token",
		"API_HEALTH_URL=" + healthSrv.URL + "/api/health",
		"WEB_HEALTH_URL=" + healthSrv.URL + "/",
		"HEALTH_TIMEOUT=10s",
		"DUMP_KEEP=3",
		"CANARY=no",
	}, "\n") + "\n"
	cfgPath := filepath.Join(root, "config.env")
	if err := os.WriteFile(cfgPath, []byte(cfg), 0o644); err != nil {
		t.Fatal(err)
	}

	// 起真 Updater。
	proc := exec.Command(bin, "-config", cfgPath)
	proc.Env = append(os.Environ(), "E2E_DOCKER_LOG="+dockerLog, "E2E_FAKE_DIGEST="+cDigest)
	proc.Stdout = nil
	proc.Stderr = nil
	if err := proc.Start(); err != nil {
		t.Fatalf("updater start: %v", err)
	}
	t.Cleanup(func() {
		_ = proc.Process.Kill()
		_ = proc.Wait()
		_ = os.Remove(socketPath) // Windows 上 Kill 不走 SIGTERM 清理
	})

	// 等 socket 文件。
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(socketPath); err == nil {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if _, err := os.Stat(socketPath); err != nil {
		t.Fatalf("socket 没出现: %v", err)
	}

	return &contractHarness{
		t: t, Client: New(socketPath, cSecret),
		Socket: socketPath, Compose: composeDir, StateDir: stateDir, proc: proc,
	}
}

func writeContractFakeDocker(t *testing.T, root, logPath string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		p := filepath.Join(root, "fake-docker.cmd")
		script := "@echo off\r\n" +
			">>\"" + logPath + "\" echo %*\r\n" +
			"if \"%1\"==\"image\" (\r\n" +
			"  echo " + cAPIRepo + "@%E2E_FAKE_DIGEST%\r\n" +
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
		"    printf '%s@%s\\n' \"" + cAPIRepo + "\" \"$E2E_FAKE_DIGEST\"\n" +
		"    ;;\n" +
		"esac\n" +
		"exit 0\n"
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

// waitJob 用后端 Client 轮询 status 到终态。
func (h *contractHarness) waitJob(jobID string) JobState {
	h.t.Helper()
	deadline := time.Now().Add(45 * time.Second)
	var last JobState
	for time.Now().Before(deadline) {
		st, err := h.Client.Status(context.Background(), jobID)
		if err == nil {
			last = st
			if st.State == "healthy" || st.State == "failed" {
				return st
			}
		}
		time.Sleep(150 * time.Millisecond)
	}
	return last
}

func (h *contractHarness) envText() string {
	b, err := os.ReadFile(filepath.Join(h.Compose, ".env"))
	if err != nil {
		return ""
	}
	return string(b)
}

// TestContractCheck 层 2 第一问：后端 Client 签的名，真 Updater 的
// VerifyRequest 必须认——Check 打通即两份签名实现在真实进程间对齐。
func TestContractCheck(t *testing.T) {
	h := startContractHarness(t)
	res, err := h.Client.Check(context.Background())
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if res.LatestVersion != cNewVer {
		t.Errorf("latest_version = %q, 期望 %s", res.LatestVersion, cNewVer)
	}
	if !res.HasUpdate {
		t.Error("has_update = false，期望 true（35.13.4 → 99.0.0）")
	}
	if res.CurrentVersion != "35.13.4" {
		t.Errorf("current_version = %q, 期望 35.13.4", res.CurrentVersion)
	}
}

// TestContractApplyStatusRollback 四 op 全链：apply → status 轮询 healthy →
// rollback → status 轮询 healthy + .env 回指旧版。
func TestContractApplyStatusRollback(t *testing.T) {
	h := startContractHarness(t)
	ctx := context.Background()

	jobID, err := h.Client.Apply(ctx, "", true)
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	st := h.waitJob(jobID)
	if st.State != "healthy" {
		t.Fatalf("apply 终态 = %q, 期望 healthy", st.State)
	}
	if st.RolledBack {
		t.Error("apply 终态 rolled_back = true，期望 false")
	}
	if !strings.Contains(h.envText(), cAPIRepo+":"+cNewVer) {
		t.Error(".env 没指向新版")
	}

	// 手动回滚：current=99.0.0 ≠ last_good=35.13.4 → 回滚有效。
	rbJob, err := h.Client.Rollback(ctx)
	if err != nil {
		t.Fatalf("Rollback: %v", err)
	}
	st = h.waitJob(rbJob)
	if st.State != "healthy" {
		t.Fatalf("rollback 终态 = %q, 期望 healthy", st.State)
	}
	if !strings.Contains(h.envText(), cCurAPI) {
		t.Errorf("回滚后 .env 没回指旧版：\n%s", h.envText())
	}
}

// TestContractBadSig 坏签名走完整信封链：真 Updater 的 VerifyRequest 拒绝 →
// E_BADSIG → normalizeCode → "badsig"。
func TestContractBadSig(t *testing.T) {
	h := startContractHarness(t)
	conn, err := net.DialTimeout("unix", h.Socket, 5*time.Second)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))

	req := request{
		Op: "check", TS: time.Now().UnixMilli(),
		Nonce: "ffffffffffffffffffffffffffffffff", Sig: "deadbeef",
	}
	line, _ := json.Marshal(req)
	if _, err := conn.Write(append(line, '\n')); err != nil {
		t.Fatalf("write: %v", err)
	}
	sc := bufio.NewScanner(conn)
	sc.Buffer(make([]byte, 0, 64*1024), 128*1024)
	if !sc.Scan() {
		t.Fatalf("read: %v", sc.Err())
	}
	var env envelope
	if err := json.Unmarshal(sc.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if env.OK {
		t.Fatal("坏签名居然过了，期望 E_BADSIG")
	}
	if env.Error == nil {
		t.Fatal("错误信封为空")
	}
	if got := normalizeCode(env.Error.Code); got != ErrCodeBadSig {
		t.Errorf("错误码 = %s（归一后 %s），期望 %s", env.Error.Code, got, ErrCodeBadSig)
	}
}

func tailOf(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[len(s)-n:]
}
