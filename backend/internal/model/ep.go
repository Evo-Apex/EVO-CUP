package model

import (
	"time"

	"gorm.io/gorm"
)

// EPAccount 是余额快照。账本只保留账号 ID，不随账号或赛事的删除级联删除。
type EPAccount struct {
	UserID    string    `gorm:"type:uuid;primaryKey" json:"userId"`
	Available int64     `gorm:"not null;check:ep_available_nonnegative,available >= 0" json:"available"`
	Frozen    int64     `gorm:"not null;check:ep_frozen_nonnegative,frozen >= 0" json:"frozen"`
	UpdatedAt time.Time `gorm:"not null" json:"-"`
}

// EPEntry 每次只追加。业务类型和 reference 指明对应的订单、赛事或人工调整请求。
// 同一个 key 只能入账一次，手动纠错也不能覆盖原始凭证。
type EPEntry struct {
	ID              string    `gorm:"type:uuid;primaryKey" json:"id"`
	UserID          string    `gorm:"type:uuid;not null;index:idx_ep_history,priority:1" json:"userId"`
	Key             string    `gorm:"size:192;not null;uniqueIndex" json:"-"`
	Kind            string    `gorm:"size:40;not null" json:"kind"`
	Reference       string    `gorm:"size:128;not null" json:"reference"`
	ActorID         string    `gorm:"type:uuid;default:null" json:"actorId"`
	Reason          string    `gorm:"size:500;not null" json:"reason"`
	AvailableDelta  int64     `gorm:"not null" json:"availableDelta"`
	FrozenDelta     int64     `gorm:"not null" json:"frozenDelta"`
	AvailableBefore int64     `gorm:"not null" json:"availableBefore"`
	FrozenBefore    int64     `gorm:"not null" json:"frozenBefore"`
	AvailableAfter  int64     `gorm:"not null;check:ep_entry_available,available_before >= 0 AND available_after >= 0 AND available_before + available_delta = available_after" json:"availableAfter"`
	FrozenAfter     int64     `gorm:"not null;check:ep_entry_frozen,frozen_before >= 0 AND frozen_after >= 0 AND frozen_before + frozen_delta = frozen_after" json:"frozenAfter"`
	CreatedAt       time.Time `gorm:"not null;index:idx_ep_history,priority:2,sort:desc" json:"createdAt"`
}

// EPResult 记录结算依据。站内已经确认的赛果决定名次，逐局出场决定发放比例。
type EPResult struct {
	UserID   string `json:"userId"`
	Name     string `json:"name"`
	TeamID   string `json:"teamId"`
	TeamName string `json:"teamName"`
	Rank     int    `json:"rank"`
	Games    int    `json:"games"`
	Base     int64  `json:"base"`
	Bonus    int64  `json:"bonus"`
	Points   int64  `json:"points"`
	Previous int64  `json:"previous"`
	Delta    int64  `json:"delta"`
}

// EPSettlement 只在管理员确认后存档。第 N 次确认按第 N-1 次的结果补差额。
type EPSettlement struct {
	TournamentID string     `gorm:"type:uuid;primaryKey" json:"tournamentId"`
	Revision     int        `gorm:"primaryKey;autoIncrement:false" json:"revision"`
	Title        string     `gorm:"size:120;not null" json:"title"`
	Multiplier   float64    `gorm:"type:numeric(5,2);not null" json:"multiplier"`
	Played       int        `gorm:"not null" json:"played"`
	Rows         []EPResult `gorm:"serializer:json;type:jsonb;not null" json:"rows"`
	Token        string     `gorm:"size:64;not null" json:"token"`
	ActorID      string     `gorm:"type:uuid;not null" json:"-"`
	Reason       string     `gorm:"size:200;not null" json:"-"`
	CreatedAt    time.Time  `gorm:"not null" json:"-"`
}

// EPSource 保留每一份已结算赛果的归属。重导会覆盖 Overstat 的旧记录，但不会释放其指纹。
type EPSource struct {
	Fingerprint  string `gorm:"size:64;primaryKey"`
	TournamentID string `gorm:"type:uuid;not null;index"`
}

func EPModels() []any {
	return []any{&EPAccount{}, &EPEntry{}, &EPSettlement{}, &EPSource{}}
}

// ProtectEPLedger 和 0039_ep.sql 使用相同的数据库保护。后台、普通 CRUD 和原生 SQL
// 都不能修改已有账目。余额快照可变，流水和结算明细只能新增。
func ProtectEPLedger(db *gorm.DB) error {
	return db.Exec(`
		CREATE OR REPLACE FUNCTION ep_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			RAISE EXCEPTION 'EP records are append-only';
		END $$;
		CREATE OR REPLACE TRIGGER ep_entries_append_only
			BEFORE UPDATE OR DELETE OR TRUNCATE ON ep_entries
			FOR EACH STATEMENT EXECUTE FUNCTION ep_append_only();
		CREATE OR REPLACE TRIGGER ep_settlements_append_only
			BEFORE UPDATE OR DELETE OR TRUNCATE ON ep_settlements
			FOR EACH STATEMENT EXECUTE FUNCTION ep_append_only();
		CREATE OR REPLACE TRIGGER ep_sources_append_only
			BEFORE UPDATE OR DELETE OR TRUNCATE ON ep_sources
			FOR EACH STATEMENT EXECUTE FUNCTION ep_append_only();
		DO $$ BEGIN
			IF to_regclass('overstat_imports') IS NOT NULL THEN
				INSERT INTO ep_sources(fingerprint, tournament_id)
				SELECT i.fingerprint, i.tournament_id FROM overstat_imports i
				WHERE i.fingerprint <> '' AND i.final
					AND EXISTS (SELECT 1 FROM ep_settlements WHERE tournament_id = i.tournament_id)
					AND NOT EXISTS (SELECT 1 FROM ep_sources WHERE tournament_id = i.tournament_id)
				ON CONFLICT DO NOTHING;
			END IF;
		END $$;
	`).Error
}
