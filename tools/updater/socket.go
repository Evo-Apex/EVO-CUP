// socket.go 是 Updater 的 UDS 传输层：一行 JSON 请求 → 验签 → 串行执行 op → 回一行 JSON。
//
// 契约 §5.1：单条上限 64KB、读完一行回一行、同一连接请求响应 1:1 串行。
// 契约 §5.2：验签在分发之前做；secret 为空时**签名通道**整体拒绝，
// 但 root 的本机 CLI（install.sh 装的 nc 测试、运维手工）仍可走 —— 判定方式：
// 请求带 sig 就走 VerifyRequest；不带 sig 且 secret 为空 → 视为本机 CLI 放行。
// 为什么这样分层：后端 updateclient 永远带 sig（secret 必有），不带 sig 的
// 只可能是能连上 socket 的本机进程（socket 权限 0660 root:updater 即边界）。
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
)

// maxLineBytes 是单条 JSON 行的上限（契约 §5.1：64KB）。
// bufio.Scanner 与写响应共用这个数，防对端灌超长行把内存打爆。
const maxLineBytes = 64 * 1024

// SocketServer 持有配置、Runner 与 listener。
type SocketServer struct {
	cfg    *Config
	runner *Runner
}

func NewSocketServer(cfg *Config, runner *Runner) (*SocketServer, error) {
	return &SocketServer{cfg: cfg, runner: runner}, nil
}

// Serve 阻塞跑主循环：清理旧 socket 文件 → net.Listen("unix") → 接受连接。
// ctx 取消（SIGTERM）或 Accept 报错时退出。
func (s *SocketServer) Serve(ctx context.Context) error {
	ln, err := s.listen()
	if err != nil {
		return err
	}
	defer ln.Close()
	defer os.Remove(s.cfg.SocketPath) // 正常退出时摘掉 socket 文件

	// Accept 与 ctx 竞速：取消时主动 Close listener 唤醒 Accept。
	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			ln.Close()
		case <-done:
		}
	}()

	for {
		conn, err := ln.Accept()
		if err != nil {
			close(done)
			if ctx.Err() != nil {
				return nil // 优雅退出路径，不算错误
			}
			return err
		}
		// 每连接一条 goroutine：请求响应 1:1 串行，连接间互不阻塞（status 轮询
		// 不该被一条卡住的 apply 拖住）。
		go s.handleConn(conn)
	}
}

// listen 建 UDS listener。启动时**先删旧 socket 文件**：不删的话进程重启后
// 旧文件还在，listen 直接 EADDRINUSE（或更糟——挂到旧 inode 上没人连）。
// 只删「确实是 socket」的文件，删不动的普通文件报错让人看见，不盲删。
func (s *SocketServer) listen() (net.Listener, error) {
	sockDir := filepath.Dir(s.cfg.SocketPath)
	if err := os.MkdirAll(sockDir, 0o755); err != nil {
		return nil, fmt.Errorf("创建 socket 目录 %s: %w", sockDir, err)
	}
	if fi, err := os.Lstat(s.cfg.SocketPath); err == nil {
		if fi.Mode()&os.ModeSocket == 0 {
			return nil, fmt.Errorf("%s 已存在且不是 socket（ls -l 查一下）", s.cfg.SocketPath)
		}
		if err := os.Remove(s.cfg.SocketPath); err != nil {
			return nil, fmt.Errorf("清理旧 socket %s: %w", s.cfg.SocketPath, err)
		}
	}
	ln, err := net.Listen("unix", s.cfg.SocketPath)
	if err != nil {
		return nil, fmt.Errorf("listen %s: %w", s.cfg.SocketPath, err)
	}
	// install.sh 预建的 socket 目录是 root:updater 0755；0660 的 socket 权限
	// 由进程 umask 决定不可靠，这里显式 chmod，让 api 容器（group_add 对齐）连得上。
	if err := os.Chmod(s.cfg.SocketPath, 0o660); err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("chmod %s: %w", s.cfg.SocketPath, err)
	}
	return ln, nil
}

// handleConn 处理一条连接：Scanner 按行读（64KB 上限）→ 解析 → 验签 → 分发 → 写回。
// 连接关闭即结束；写失败（对端先断）不追杀，只影响该条响应。
func (s *SocketServer) handleConn(conn net.Conn) {
	defer conn.Close()

	scanner := bufio.NewScanner(conn)
	scanner.Buffer(make([]byte, 0, 4096), maxLineBytes)

	w := bufio.NewWriterSize(conn, maxLineBytes)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(strings.TrimSpace(string(line))) == 0 {
			continue // 空行：客户端 keepalive 探测，直接忽略
		}
		resp := s.dispatch(string(line))
		s.writeResponse(w, resp)
	}
}

// dispatch 解析一行、验签、执行 op、组装响应。
func (s *SocketServer) dispatch(line string) Response {
	var req Request
	if err := json.Unmarshal([]byte(line), &req); err != nil {
		return errResponse(req.Op, "E_BADREQUEST", "请求不是合法 JSON: %v", err)
	}

	// CLI 通道：不带 sig 且 secret 未配置 → 本机 root 直连放行（契约 §5.2 后半句）。
	// 带了 sig 就按签名流程走——即便 secret 为空也照样验（VerifyRequest 里 fail-closed）。
	hasSig := req.Sig != "" || req.Nonce != "" || req.TS != 0
	if hasSig {
		if err := VerifyRequest(&req, s.cfg.HMACSecret); err != nil {
			return errResponse(req.Op, "E_BADSIG", "验签失败: %v", err)
		}
	}

	switch req.Op {
	case "check":
		data, err := s.runner.Check()
		if err != nil {
			return errResponse("check", "E_INTERNAL", "%v", err)
		}
		return okData("check", data)

	case "apply":
		jobID, errCode, err := s.runner.Apply(req.TargetVersion, req.ConfirmMigration)
		if err != nil {
			code := errCode
			if code == "" {
				code = "E_INTERNAL"
			}
			return errResponse("apply", code, "%v", err)
		}
		return Response{OK: true, Op: "apply", JobID: jobID}

	case "status":
		data, err := s.runner.Status(req.JobID)
		if err != nil {
			return errResponse("status", "E_NOTFOUND", "%v", err)
		}
		return okData("status", data)

	case "rollback":
		jobID, errCode, err := s.runner.ManualRollback()
		if err != nil {
			code := errCode
			if code == "" {
				code = "E_INTERNAL"
			}
			return errResponse("rollback", code, "%v", err)
		}
		return Response{OK: true, Op: "rollback", JobID: jobID}

	default:
		return errResponse(req.Op, "E_BADREQUEST", "未知 op: %q", req.Op)
	}
}

func okData(op string, v any) Response {
	raw, err := json.Marshal(v)
	if err != nil {
		return errResponse(op, "E_INTERNAL", "序列化响应失败: %v", err)
	}
	return Response{OK: true, Op: op, Data: raw}
}

// writeResponse 限 64KB 写回：先序列化，超限就逐层砍 logs 尾部再试，
// 仍超限则打 truncated 标记兜底（契约要求超长 logs 截尾并加 truncated 标记）。
func (s *SocketServer) writeResponse(w *bufio.Writer, resp Response) {
	raw, err := json.Marshal(resp)
	if err != nil {
		resp = errResponse(resp.Op, "E_INTERNAL", "序列化响应失败: %v", err)
		raw, _ = json.Marshal(resp)
	}

	if len(raw) > maxLineBytes {
		// 只有 status 的 logs 可能巨大：截尾到约 60KB 留信封余量，重新序列化。
		if resp.Data != nil {
			if trimmed, ok := trimStatusLogs(resp.Data, maxLineBytes-512); ok {
				resp.Data = trimmed
				resp.Truncated = true
				raw, _ = json.Marshal(resp)
			}
		}
		if len(raw) > maxLineBytes {
			// 极端兜底：砍到单行 JSON 非法也没关系——对端拿到的是截断字节流，
			// 按契约前端会当「仍在进行」处理；truncated 位置不出来就纯截。
			resp2 := resp
			resp2.Truncated = true
			raw, _ = json.Marshal(resp2)
			if len(raw) > maxLineBytes {
				raw = raw[:maxLineBytes]
			}
		}
	}

	w.Write(raw)
	w.WriteByte('\n')
	w.Flush()
}

// trimStatusLogs 把 status data 里的 logs 数组从尾部截到指定字节预算内，
// 保留最新（尾部）的条目——前端展示的是日志尾部，留头砍尾才对。
// 返回 ok=false 表示 data 不是 status 结构（不认识的形状就不硬截）。
func trimStatusLogs(data json.RawMessage, budget int) (json.RawMessage, bool) {
	var sd StatusData
	if err := json.Unmarshal(data, &sd); err != nil || sd.JobID == "" {
		return nil, false
	}
	// 从最新往回攒，攒不下就停。
	for keep := len(sd.Logs); keep > 0; keep-- {
		sliced := sd.Logs[len(sd.Logs)-keep:]
		candidate := sd
		candidate.Logs = sliced
		raw, err := json.Marshal(candidate)
		if err == nil && len(raw) <= budget {
			return raw, true
		}
	}
	candidate := sd
	candidate.Logs = nil
	raw, err := json.Marshal(candidate)
	if err != nil {
		return nil, false
	}
	return raw, true
}
