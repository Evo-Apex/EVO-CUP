package service

import (
	"fmt"
	"strconv"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是「站点设置」的读写口：每日自动备份的开关与保留天数
// （键的定义与备份执行本体在 backup.go）。
//
// 为什么用键值表（model.Setting）而不是给站点设置单开一张宽表：
// 站点级配置是「一个开关 + 一个天数」的碎配置，宽表每加一项都要迁移；
// 键值表里只放「确实被读过 / 写过的键」，缺键就是默认值，
// 升级新增配置时不会出现「旧库少一列 → 读设置直接报错」。
//
// 设置表以后可能放第三方密钥（SMTP、支付这类），所以投影是白名单，
// 而不是「把整张表发给前端」。

// AdminSettingsView 是后台设置页的响应。
//
// BackupDaily / BackupKeep 永远带上（false / 7 是默认值）：
// 后台页要把「关闭」「保留 7 天」直接渲染出来，缺键会让那一格显示空白。
type AdminSettingsView struct {
	BackupDaily bool `json:"backupDaily"`
	BackupKeep  int  `json:"backupKeep"`
}

// SettingsInput 是 UpdateSettings 的入参。
//
// 两个字段都用指针：「没传」和「传了零值」必须能区分开 ——
// 没传 backupDaily 表示不动开关，传 false 才是「关掉每日备份」。
type SettingsInput struct {
	BackupDaily *bool
	BackupKeep  *int
}

// AdminSettings 读取后台设置（要 settings.manage）。
func (s *Service) AdminSettings(actor *model.User) (AdminSettingsView, error) {
	empty := AdminSettingsView{BackupKeep: backupKeepDefault}
	if err := s.RequirePermissionForUser(actor, PermSettingsManage); err != nil {
		return empty, err
	}
	return s.adminSettings()
}

// adminSettings 读出备份两个键（不含权限闸门，供 AdminSettings 与 UpdateSettings 复用）。
func (s *Service) adminSettings() (AdminSettingsView, error) {
	empty := AdminSettingsView{BackupKeep: backupKeepDefault}
	if s == nil || s.DB == nil {
		return empty, databaseUnavailable()
	}
	var rows []model.Setting
	if err := s.DB.Where("key IN ?", []string{SettingBackupDaily, SettingBackupKeep}).
		Find(&rows).Error; err != nil {
		return empty, ErrFromDB(err, "读取站点设置失败")
	}
	return adminSettingsFromRows(rows), nil
}

// UpdateSettings 更新站点设置（要 settings.manage）。
//
// 校验顺序有意是「空输入 → 权限 → 保留天数 → 数据库」：
// 参数格式错误不该依赖数据库是否可用，否则单测里永远测不到 400；
// 而数据库不可用也不该在「角色不合法」之前报出来。
//
// backupDaily 缺省不改：PATCH 的语义是「只改我传的字段」，
// 用零值 false 覆盖会把「只想改保留天数」的一次保存顺手把备份关掉。
func (s *Service) UpdateSettings(actor *model.User, in SettingsInput) (AdminSettingsView, error) {
	empty := AdminSettingsView{BackupKeep: backupKeepDefault}
	if in.BackupDaily == nil && in.BackupKeep == nil {
		return empty, BadRequest("没有要更新的设置")
	}
	if err := s.RequirePermissionForUser(actor, PermSettingsManage); err != nil {
		return empty, err
	}

	keep := 0
	if in.BackupKeep != nil {
		normalized, err := normalizeBackupKeep(*in.BackupKeep)
		if err != nil {
			return empty, err
		}
		keep = normalized
	}
	if s.DB == nil {
		return empty, databaseUnavailable()
	}

	current, err := s.adminSettings()
	if err != nil {
		return empty, err
	}

	now := time.Now().UTC()
	rows := make([]*model.Setting, 0, 2)
	if in.BackupDaily != nil {
		current.BackupDaily = *in.BackupDaily
		rows = append(rows, &model.Setting{
			Key:       SettingBackupDaily,
			Value:     strconv.FormatBool(*in.BackupDaily),
			UpdatedBy: actor.ID,
			UpdatedAt: now,
		})
	}
	if in.BackupKeep != nil {
		current.BackupKeep = keep
		rows = append(rows, &model.Setting{
			Key:       SettingBackupKeep,
			Value:     strconv.Itoa(keep),
			UpdatedBy: actor.ID,
			UpdatedAt: now,
		})
	}

	// 本次请求的几条键在同一个事务里写：开关与保留天数是「同一次保存」，
	// 只成功一条会让后台显示一个需要人工排查的半状态。
	err = s.DB.Transaction(func(tx *gorm.DB) error {
		for _, row := range rows {
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "key"}},
				DoUpdates: clause.AssignmentColumns([]string{"value", "updated_by", "updated_at"}),
			}).Create(row).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return empty, ErrFromDB(err, "保存站点设置失败")
	}

	// 写审计：改的是「站点级设置」，事后必须能回答「谁把备份策略改成了什么」。
	s.RecordAudit(actor, "settings.update", "setting", "", describeSettings(current))
	return current, nil
}

// adminSettingsFromRows 把设置行投影成后台视图（纯函数）。
//
// 备份键缺省时回 false / 7（与 tick 的默认语义一致）：
// 首次部署库里一行都没有，后台页要直接显示「关闭 / 保留 7 天」，
// 而不是让前端自己猜一个默认值。
func adminSettingsFromRows(rows []model.Setting) AdminSettingsView {
	out := AdminSettingsView{BackupKeep: backupKeepDefault}
	for _, row := range rows {
		switch row.Key {
		case SettingBackupDaily:
			out.BackupDaily = parseBackupDaily(row.Value)
		case SettingBackupKeep:
			out.BackupKeep = parseBackupKeep(row.Value)
		}
	}
	return out
}

// describeSettings 把一次设置更新写成一句人话（审计 detail）。
func describeSettings(settings AdminSettingsView) string {
	daily := "关闭"
	if settings.BackupDaily {
		daily = "开启"
	}
	return fmt.Sprintf("更新站点设置：自动备份%s，保留 %d 天", daily, settings.BackupKeep)
}