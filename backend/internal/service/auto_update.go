package service

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/updateclient"
	"gorm.io/gorm/clause"
)

/* ------------------------------------------------------------------
 * 自动更新排程（波 P50）
 *
 * 后台设一个北京时间 HH:MM，调度器每天到点跑一次：check → 有更新
 * 就 apply（和手动按钮同一条 Updater socket 链路）。配置存 settings
 * kv，不建新表——排程就五个键，为它起一张表是杀鸡用牛刀。
 *
 * 四个工程口径：
 *   1. 时区：api 镜像不一定带 tzdata，中国全年无 DST——固定
 *      UTC+8 的 FixedZone，不 LoadLocation。
 *   2. 触发窗：到点后的第一个 tick 触发（不是分钟精确匹配）——
 *      ticker 漂移 / api 刚重启都不会漏；last_run 按「北京日期」
 *      去重，一天只跑一次。
 *   3. 先写 last_run 再动手：apply 下去 api 容器自己会被 recreate，
 *      重启回来不能二次开火。
 *   4. 迁移确认：confirm_migration 默认 true（爸爸要的就是零操心），
 *      Updater 侧还有自己的迁移闸门 + last_good 回滚兜底。
 * ------------------------------------------------------------------ */

const (
	settingAutoUpdateEnabled    = "auto_update.enabled"
	settingAutoUpdateTime       = "auto_update.time"
	settingAutoUpdateConfirmMig = "auto_update.confirm_migration"
	settingAutoUpdateLastRun    = "auto_update.last_run"
	settingAutoUpdateLastResult = "auto_update.last_result"
	defaultAutoUpdateTime       = "04:30"
)

// beijingZone 固定 UTC+8：中国无夏令时，免 tzdata。
var beijingZone = time.FixedZone("CST", 8*3600)

// UpdaterController 调度器需要的 Updater 子集（测试可桩）。
type UpdaterController interface {
	Check(ctx context.Context) (updateclient.CheckResult, error)
	Apply(ctx context.Context, targetVersion string, confirmMigration bool) (string, error)
}

// AutoUpdateResult 最近一次调度结果。
type AutoUpdateResult struct {
	At      string `json:"at"`      // 北京时间 YYYY-MM-DD HH:MM
	Outcome string `json:"outcome"` // applied | up-to-date | busy | check-failed | apply-failed
	Detail  string `json:"detail"`
	Version string `json:"version"` // 目标版本（applied 时有值）
}

// AutoUpdateSchedule 排程视图。
type AutoUpdateSchedule struct {
	Enabled          bool              `json:"enabled"`
	Time             string            `json:"time"`
	ConfirmMigration bool              `json:"confirmMigration"`
	LastRun          string            `json:"lastRun"`
	LastResult       *AutoUpdateResult `json:"lastResult"`
	ServerTime       string            `json:"serverTime"` // 北京时间 HH:MM，面板对时用
}

func (s *Service) settingKV(key string) string {
	var row model.Setting
	if err := s.DB.Where("key = ?", key).First(&row).Error; err == nil {
		return row.Value
	}
	return ""
}

func (s *Service) putSettingKV(key, value string) {
	_ = s.DB.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"value", "updated_at"}),
	}).Create(&model.Setting{Key: key, Value: value, UpdatedAt: time.Now()}).Error
}

// AutoUpdateScheduleView 排程 + 最近结果 + 服务器时间。
func (s *Service) AutoUpdateScheduleView() AutoUpdateSchedule {
	view := AutoUpdateSchedule{
		Time:             s.settingKV(settingAutoUpdateTime),
		Enabled:          s.settingKV(settingAutoUpdateEnabled) == "true",
		ConfirmMigration: s.settingKV(settingAutoUpdateConfirmMig) != "false", // 默认 true
		LastRun:          s.settingKV(settingAutoUpdateLastRun),
		ServerTime:       time.Now().In(beijingZone).Format("15:04"),
	}
	if view.Time == "" {
		view.Time = defaultAutoUpdateTime
	}
	if raw := s.settingKV(settingAutoUpdateLastResult); raw != "" {
		var res AutoUpdateResult
		if json.Unmarshal([]byte(raw), &res) == nil {
			view.LastResult = &res
		}
	}
	return view
}

// SaveAutoUpdateSchedule 保存排程（HH:MM 北京时间校验）。
func (s *Service) SaveAutoUpdateSchedule(enabled bool, hhmm string, confirmMigration bool) error {
	if hhmm == "" {
		hhmm = defaultAutoUpdateTime
	}
	if _, err := time.Parse("15:04", hhmm); err != nil {
		return fmt.Errorf("排程时间格式应为 HH:MM：%w", err)
	}
	s.putSettingKV(settingAutoUpdateEnabled, fmt.Sprintf("%t", enabled))
	s.putSettingKV(settingAutoUpdateTime, hhmm)
	s.putSettingKV(settingAutoUpdateConfirmMig, fmt.Sprintf("%t", confirmMigration))
	return nil
}

// AutoUpdateTick 每 60s 一次：到点且今天没跑过才开火。
func (s *Service) AutoUpdateTick(ctx context.Context, up UpdaterController, now time.Time) {
	cst := now.In(beijingZone)
	if s.settingKV(settingAutoUpdateEnabled) != "true" {
		return
	}
	hhmm := s.settingKV(settingAutoUpdateTime)
	if hhmm == "" {
		hhmm = defaultAutoUpdateTime
	}
	target, err := time.Parse("15:04", hhmm)
	if err != nil {
		return
	}
	today := cst.Format("2006-01-02")
	if s.settingKV(settingAutoUpdateLastRun) == today {
		return // 今天跑过了
	}
	if cst.Hour()*60+cst.Minute() < target.Hour()*60+target.Minute() {
		return // 还没到点
	}

	// 先写 last_run：apply 下去 api 会被 recreate，重启回来不能二次开火。
	s.putSettingKV(settingAutoUpdateLastRun, today)

	record := func(outcome, detail, version string) {
		raw, _ := json.Marshal(AutoUpdateResult{
			At:      cst.Format("2006-01-02 15:04"),
			Outcome: outcome,
			Detail:  detail,
			Version: version,
		})
		s.putSettingKV(settingAutoUpdateLastResult, string(raw))
		log.Printf("auto-update: %s %s %s", outcome, version, detail)
		notifyAutoUpdateAdmins(s, outcome, detail, version)
	}

	checkCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	check, err := up.Check(checkCtx)
	if err != nil {
		record("check-failed", err.Error(), "")
		return
	}
	if !check.HasUpdate {
		record("up-to-date", "已是最新 "+check.LatestVersion, check.LatestVersion)
		return
	}

	confirmMig := s.settingKV(settingAutoUpdateConfirmMig) != "false"
	applyCtx, applyCancel := context.WithTimeout(ctx, 60*time.Second)
	defer applyCancel()
	jobID, err := up.Apply(applyCtx, check.LatestVersion, confirmMig && check.RequiresDBMigrate)
	if err != nil {
		if updateclient.IsClientError(err, updateclient.ErrCodeBusy) {
			record("busy", "已有更新 job 在跑，今天不再重试", check.LatestVersion)
		} else {
			record("apply-failed", err.Error(), check.LatestVersion)
		}
		return
	}
	record("applied", "job "+jobID, check.LatestVersion)
}

// notifyAutoUpdateAdmins（波 P51）：失败类 outcome 推站内通知给
// admin + maintainer——凌晨自动更新炸了，爸爸早上打开网站红点里就有。
// busy 也算「要人看一眼」：今天不再重试，但可能有人正手动更新着。
func notifyAutoUpdateAdmins(s *Service, outcome, detail, version string) {
	var title, body string
	switch outcome {
	case "check-failed":
		title = "自动更新失败"
		body = "调度检查最新版本失败：" + detail
	case "apply-failed":
		title = "自动更新失败"
		body = "更新到 " + version + " 失败：" + detail
	case "busy":
		title = "自动更新跳过"
		body = "已有更新 job 在跑，今天不再重试：" + detail
	default:
		return // up-to-date / applied 不打扰
	}
	var ids []string
	s.DB.Model(&model.User{}).
		Where("role IN ?", []model.Role{model.RoleAdmin, model.RoleMaintainer}).
		Limit(50).Pluck("id", &ids)
	for _, id := range ids {
		s.notify(id, "system", title, body, "/admin/update")
	}
}
