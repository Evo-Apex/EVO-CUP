package updateclient

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// 自验证用的假 Updater：net.Listen("unix", ...) 起一个 AF_UNIX 监听，
// 收一行请求 → 用与 tools/updater/protocol.go 同契约的逻辑验签 → 回一行响应。
// 验签段故意用 strconv 拼接而不是复用本包的 sign()——测试要验的正是
// 「两份实现同契约」，复用就变成自己验自己了。
//
// 返回：签名正确的客户端 + 每个请求收到的 request（断言用）。
func startFakeUpdater(t *testing.T, secret string, respond func(req request) string) (*Client, chan request) {
	t.Helper()
	// Windows 的 AF_UNIX 路径上限 108 字符，短名直挂 TempDir，别用 t.Name() 拼长路径。
	path := filepath.Join(os.TempDir(), "apxn-updater-test.sock")
	_ = os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	t.Cleanup(func() { ln.Close(); os.Remove(path) })

	received := make(chan request, 8)
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				scanner := bufio.NewScanner(conn)
				if !scanner.Scan() {
					return
				}
				var req request
				if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
					t.Errorf("fake updater: 请求解析失败: %v", err)
					return
				}
				received <- req
				// 契约 §5.2 的独立实现（测试侧第三份，故意的）。
				jobField := req.JobID
				if jobField == "" {
					jobField = "-"
				}
				payload := req.Op + "\n" + jobField + "\n" +
					strconv.FormatInt(req.TS, 10) + "\n" + req.Nonce
				mac := hmac.New(sha256.New, []byte(secret))
				mac.Write([]byte(payload))
				wantSig := hex.EncodeToString(mac.Sum(nil))
				if wantSig != req.Sig {
					out, _ := json.Marshal(map[string]any{
						"ok": false, "op": req.Op,
						"error": map[string]string{"code": "E_BADSIG", "message": "签名不符"},
					})
					conn.Write(append(out, '\n'))
					return
				}
				conn.Write(append([]byte(respond(req)), '\n'))
			}(conn)
		}
	}()
	return New(path, secret), received
}

func TestCheckRoundTrip(t *testing.T) {
	client, received := startFakeUpdater(t, "s3cret", func(req request) string {
		out, _ := json.Marshal(map[string]any{
			"ok": true, "op": "check",
			"data": map[string]any{
				"current_version": "1.3.0", "current_commit": "abc1234",
				"latest_version": "1.4.0", "has_update": true,
				"changelog": "## What's changed", "requires_db_migrate": true,
				"migrations_added":   []string{"0036_x.sql"},
				"published_at":       "2026-12-22T08:00:00Z",
				"target_api_image":   "ghcr.io/ytmour/apexnexus-api:1.4.0",
				"target_web_image":   "ghcr.io/ytmour/apexnexus-web:1.4.0",
				"manifest_cached_at": "2026-12-22T09:00:00Z",
			},
		})
		return string(out)
	})

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result, err := client.Check(ctx)
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if result.LatestVersion != "1.4.0" || !result.HasUpdate {
		t.Errorf("check 结果不符: %+v", result)
	}
	if !result.RequiresDBMigrate || len(result.MigrationsAdded) != 1 ||
		result.MigrationsAdded[0] != "0036_x.sql" {
		t.Errorf("迁移字段不符: %+v", result)
	}
	if result.ManifestCachedAt == "" || result.TargetAPIImage == "" {
		t.Errorf("manifest 字段缺失: %+v", result)
	}

	select {
	case req := <-received:
		if req.Op != "check" {
			t.Errorf("op = %q, want check", req.Op)
		}
		if len(req.Nonce) != 32 { // 16 字节 hex
			t.Errorf("nonce 长度 = %d, want 32", len(req.Nonce))
		}
		if req.TS <= 0 {
			t.Errorf("ts 未填: %d", req.TS)
		}
	default:
		t.Error("fake updater 没收到请求")
	}
}

func TestApplyBusyMapsToClientError(t *testing.T) {
	client, received := startFakeUpdater(t, "s3cret", func(req request) string {
		return `{"ok":false,"op":"apply","error":{"code":"E_BUSY","message":"已有 job 在跑"}}`
	})

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := client.Apply(ctx, "1.4.0", true)
	if !IsClientError(err, ErrCodeBusy) {
		t.Fatalf("IsClientError(busy) = false, err = %v", err)
	}

	select {
	case req := <-received:
		// 请求框应带 target_version 与显式 confirm_migration=true（§5.3 ②）。
		if req.TargetVersion != "1.4.0" || req.ConfirmMigration == nil || !*req.ConfirmMigration {
			t.Errorf("apply 请求字段不符: %+v", req)
		}
	default:
		t.Error("fake updater 没收到请求")
	}
}

func TestStatusJobIDDroppedWhenEmpty(t *testing.T) {
	client, received := startFakeUpdater(t, "s3cret", func(req request) string {
		return `{"ok":true,"op":"status","data":{"job_id":"20261222-080000-a1b2c3d","state":"healthy","failure_class":null,"target":{"api_image":"ghcr.io/ytmour/apexnexus-api:1.4.0","web_image":"x","version":"1.4.0"},"previous":{"api_image":"a:1.3.0","web_image":"x","version":"1.3.0"},"logs":[{"ts":"...","level":"info","msg":"ok"}],"rolled_back":true}}`
	})

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	state, err := client.Status(ctx, "") // 空 job_id = 最近一个 job
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if state.JobID != "20261222-080000-a1b2c3d" || state.State != "healthy" || !state.RolledBack {
		t.Errorf("status 结果不符: %+v", state)
	}
	if state.FailureClass != "" {
		t.Errorf("failure_class null 应解为空串, got %q", state.FailureClass)
	}
	select {
	case req := <-received:
		if req.JobID != "" {
			t.Errorf("空 job_id 不该出现在请求框: %q", req.JobID)
		}
	default:
		t.Error("fake updater 没收到请求")
	}
}

func TestNormalizeCode(t *testing.T) {
	for code, want := range map[string]string{
		"E_BUSY":             "busy",
		"E_CONFIRM_REQUIRED": "confirm_required",
		"E_BADSIG":           "badsig",
		"busy":               "busy",
	} {
		if got := normalizeCode(code); got != want {
			t.Errorf("normalizeCode(%q) = %q, want %q", code, got, want)
		}
	}
}
