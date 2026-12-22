package httpapi

// 管理后台「版本更新」三接口（契约 AUTO_UPDATE_CONTRACT.md §7），
// 全挂现有 admin 组（authRequired + adminOnly），响应走 respondOK 信封：
//
//	GET  /api/admin/update/check   → Updater op=check   拉 manifest 比对 .env 当前版本
//	POST /api/admin/update/apply   → Updater op=apply   异步更新 job，回 job_id（202）
//	GET  /api/admin/update/status  → Updater op=status  job 状态轮询（job_id 缺省取最近 job）
//
// 与 Updater 的对应关系：api 容器内没有 docker.sock / 源码 / GH token（契约 §0
// 红线），这三个接口都是宿主 Updater Unix socket 的 HTTP 代理，差异只在
// 「代理前先做本地判断」：
//   - check 结果进 handler 内存缓存 5 分钟，供 apply 的缺省 target_version
//     与迁移确认闸门用（§7.2：后端自己也挡一层，不依赖 Updater 校验）；
//   - apply 在转发前检查 socket 是不是 socket、迁移确认位够不够；
//   - status 纯透传。

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/YtMour/ApexNexus/backend/internal/service"
	"github.com/YtMour/ApexNexus/backend/internal/updateclient"
)

const (
	// updateCheckTTL 是 check 结果的缓存 TTL（契约 §7.2：5 分钟即可）。
	// 只影响 apply 缺省 target_version 与迁移闸门的可用性，过期了重新 check 一次就好。
	updateCheckTTL = 5 * time.Minute

	// updateCheckTimeout 给 check 的整请求超时：Updater 侧要拉远端 manifest，
	// 与 updateclient 的 check 读上限（30s）对齐（契约 §7.4）。
	updateCheckTimeout = 30 * time.Second

	// updateApplyTimeout 给 apply / status 的整请求超时：两个 op 在 Updater 侧
	// 都是当场返回（apply 只落盘 job 不等执行），10s 绰绰有余。
	updateApplyTimeout = 10 * time.Second
)

// updateHandler 汇总后台「版本更新」三个接口。
//
// svc 在这三个接口里是透传型（不查库、不发通知）——保留它一是与邻居 handler
// 构造模式一致（router.go 里一排 &xxxHandler{svc: svc}），二是 status 以后要
// 落审计 / 发通知时不用再改构造签名。
type updateHandler struct {
	svc    *service.Service
	client *updateclient.Client
	// socketPath 只用于 check 的前置探活（路径不是 socket 直接 503，
	// 不让客户端去 dial 吃一个 ENOENT），转发用的路径在 client 里。
	socketPath string

	// mu 保护 lastCheck / lastCheckAt：gin 多 worker 并发，apply 与 check
	// 会同时摸这份缓存。锁粒度到字段级足够——缓存读写都是纳秒级操作。
	mu          sync.Mutex
	lastCheck   *updateclient.CheckResult
	lastCheckAt time.Time
}

// check 查更新：GET /api/admin/update/check
//
// 流程（契约 §7.1）：
//  1. socket 探活——路径不存在 / 是目录（本地开发 compose 挂不出 socket 的产物）
//     / 不是 socket → 503 updater_unavailable；
//  2. 转发 op=check（30s 超时，Updater 可能拉远端 manifest）；
//  3. 成功 → 写缓存（5 分钟 TTL，供 apply 缺省值与迁移闸门）+ respondOK 透传；
//  4. E_BADSIG → 500 updater_auth：两侧 UPDATE_HMAC_SECRET 不一致，要吼出来。
func (h *updateHandler) check(c *gin.Context) {
	if !socketAvailable(h.socketPath) {
		respondUpdateError(c, http.StatusServiceUnavailable, "updater_unavailable",
			"Updater socket 不可用（%s）：不存在或不是 socket", h.socketPath)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), updateCheckTimeout)
	defer cancel()

	result, err := h.client.Check(ctx)
	if err != nil {
		h.respondClientError(c, err)
		return
	}
	h.cacheCheck(result)
	respondOK(c, http.StatusOK, result)
}

// applyInput 是 POST /api/admin/update/apply 的入参（契约 §7.2）。
// 空 body 合法（bindJSONOptional）：全字段走缺省。
type applyInput struct {
	// TargetVersion 缺省 = 最近一次 check 缓存的 latest。显式传的场景是
	// 管理员知道 Updater 缓存过期了、想强制对某个版本发 apply
	// （不符时 Updater 回 E_VERSION_MISMATCH，透传即可）。
	TargetVersion string `json:"target_version"`
	// ConfirmMigration 是二次确认位：缓存里 requires_db_migrate=true 时必须为 true，
	// 否则后端先挡 409 confirm_required（不依赖 Updater 侧那道校验）。
	ConfirmMigration bool `json:"confirm_migration"`
}

// apply 触发更新：POST /api/admin/update/apply → 202 {job_id, state:"queued"}
//
// 顺序有讲究（契约 §7.2）：
//  1. 解 body（target_version 空 → 取缓存 latest；缓存也没有 → 409 no_cached_check，
//     提示先 check——缓存 5 分钟 TTL，这是最常见的第一次点击顺序）；
//  2. 本地迁移闸门：缓存说 requires_db_migrate 且没带 confirm_migration →
//     409 confirm_required + migrations_added 清单（前端弹确认框列给用户看）；
//  3. 转发 op=apply → 202；E_BUSY → 409 job_running（已有 job 在跑）。
//
// 为什么 202 而不是 200：apply 是异步 job，Updater 落盘 job 就回，
// 之后 api 容器自己会被 recreate——响应发出即职责结束，状态靠 status 轮询。
func (h *updateHandler) apply(c *gin.Context) {
	var in applyInput
	if !bindJSONOptional(c, &in) {
		return
	}

	cached := h.cachedCheck()
	targetVersion := strings.TrimSpace(in.TargetVersion)
	if targetVersion == "" {
		if cached == nil {
			respondUpdateError(c, http.StatusConflict, "no_cached_check",
				"没有可用的 check 缓存：请先调用 GET /api/admin/update/check 再 apply")
			return
		}
		targetVersion = cached.LatestVersion
	}

	// 本地迁移闸门（后端挡一层，契约 §7.2 加粗那句）：Updater 侧也会校验，
	// 但「确认框该列什么」的答案（migrations_added）在缓存里，顺手一起挡。
	if cached != nil && cached.RequiresDBMigrate && !in.ConfirmMigration {
		respondUpdateError(c, http.StatusConflict, "confirm_required",
			"本次更新包含数据库迁移，需要二次确认（confirm_migration=true）",
			gin.H{"migrations_added": cached.MigrationsAdded})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), updateApplyTimeout)
	defer cancel()
	jobID, err := h.client.Apply(ctx, targetVersion, in.ConfirmMigration)
	if err != nil {
		// E_BUSY 单独映射：「已有 job 在跑」是给管理员看的正常状态冲突，
		// 不该混进 5xx 的「Updater 出事了」里。
		if updateclient.IsClientError(err, updateclient.ErrCodeBusy) {
			respondUpdateError(c, http.StatusConflict, "job_running",
				"已有更新 job 正在执行，请等它结束后再试")
			return
		}
		h.respondClientError(c, err)
		return
	}
	respondOK(c, http.StatusAccepted, gin.H{"job_id": jobID, "state": "queued"})
}

// status 查 job 状态：GET /api/admin/update/status?job_id=
//
// job_id 缺省空串 = Updater 返回最近一个 job（契约 §5.3 ③）——前端在
// recreate 窗口期拿不到 job 上下文时靠这个兜底。纯透传。
func (h *updateHandler) status(c *gin.Context) {
	jobID := strings.TrimSpace(c.Query("job_id"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), updateApplyTimeout)
	defer cancel()

	state, err := h.client.Status(ctx, jobID)
	if err != nil {
		h.respondClientError(c, err)
		return
	}
	respondOK(c, http.StatusOK, state)
}

// cacheCheck 把一次 check 结果写进内存缓存（5 分钟 TTL）。
func (h *updateHandler) cacheCheck(r updateclient.CheckResult) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.lastCheck = &r
	h.lastCheckAt = time.Now()
}

// cachedCheck 返回最近一次 check 缓存；TTL 过期或从未 check 过返回 nil。
// 返回指针但不加外层锁拷贝——调用方只读，且缓存只在 cacheCheck 里整体替换。
func (h *updateHandler) cachedCheck() *updateclient.CheckResult {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.lastCheck == nil || time.Since(h.lastCheckAt) > updateCheckTTL {
		return nil
	}
	return h.lastCheck
}

// respondClientError 把 updateclient 的错误映射成 HTTP（契约 §7.1）：
//   - E_BADSIG → 500 updater_auth：两侧 UPDATE_HMAC_SECRET 配置不一致，
//     「配置错了要吼出来」——这是部署期错误，不是运行期状态；
//   - 其它 E_*（check 理论上只会剩这类）→ 502 "updater_" + code 原样透传；
//   - 传输层错误（dial 失败 / 无响应 / JSON 坏）→ 503 updater_unavailable：
//     socket 没了或 Updater 挂了。
func (h *updateHandler) respondClientError(c *gin.Context, err error) {
	var ce *updateclient.ClientError
	if errors.As(err, &ce) {
		switch ce.Code {
		case updateclient.ErrCodeBadSig:
			respondUpdateError(c, http.StatusInternalServerError, "updater_auth",
				"Updater 拒绝了请求签名：两侧 UPDATE_HMAC_SECRET 不一致（api 的 env 与 Updater 的 config.env）")
		default:
			respondUpdateError(c, http.StatusBadGateway, "updater_"+ce.Code, ce.Message)
		}
		return
	}
	respondUpdateError(c, http.StatusServiceUnavailable, "updater_unavailable",
		fmt.Sprintf("Updater 通信失败：%v", err))
}

// respondUpdateError 是更新接口的错误信封：跟随 respond.go 的
// {"error":{"code","message"}} 形态（与 respondError 同构），多一个可选 "data"
// 字段——confirm_required 要带 migrations_added 清单给前端弹确认框（§7.2）。
//
// 为什么不复用 respondError：那个由 service.AppError 驱动、只出 {error}，
// 而本文件的 code 全是从 Updater 侧 E_* 映射来的，不走 service 层；
// data 载荷（迁移清单）也只有更新接口用得上。
// data 用可变参：只有 confirm_required 带载荷（migrations_added 清单），
// 其余错误点只出 {error}，不逼每个调用点补一个 nil。
func respondUpdateError(c *gin.Context, status int, code, message string, data ...any) {
	body := gin.H{"error": gin.H{"code": code, "message": message}}
	if len(data) > 0 && data[0] != nil {
		body["data"] = data[0]
	}
	c.AbortWithStatusJSON(status, body)
}

// socketAvailable 判断路径是不是真正的 Unix socket（契约 §3 / §7.1）。
//
// 为什么必须探活而不是直接 dial：宿主路径不存在时 compose 会在容器里建一个
// **同名空目录**挂载（契约 §3 明确讨论过这个坑）——目录存在、dial 也报
// ENOTSOCK 之类的错，但错误文案因平台而异；先 stat 一眼，目录 / 缺文件 /
// 非 socket 统一 503，语义干净。
func socketAvailable(path string) bool {
	fi, err := os.Stat(path)
	if err != nil {
		return false // 不存在或 stat 不了（权限）
	}
	if fi.IsDir() {
		return false // compose 对不存在挂载路径的目录产物
	}
	return fi.Mode()&os.ModeSocket != 0
}
