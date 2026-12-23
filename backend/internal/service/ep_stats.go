package service

import "github.com/YtMour/ApexNexus/backend/internal/model"

// EPStats 只返回全站总量，不按选手分组。
type EPStats struct {
	Accounts    int64 `json:"accounts"`
	Available   int64 `json:"available"`
	Frozen      int64 `json:"frozen"`
	Earned      int64 `json:"earned"`
	Spent       int64 `json:"spent"`
	Credited    int64 `json:"credited"`
	Corrected   int64 `json:"corrected"`
	Entries     int64 `json:"entries"`
	Settlements int64 `json:"settlements"`
}

func (s *Service) EPStats(actor *model.User) (*EPStats, error) {
	if !s.CanManageEP(actor) {
		return nil, Forbidden("无权查看 EP 运营概览")
	}
	// 一条 SELECT 共享同一个 PostgreSQL 快照。净收入独立取自流水，才能与
	// 账户总额核对。预约确认从冻结额扣款，消费必须同时看两种余额的变动。
	var stats EPStats
	err := s.DB.Raw(`
		SELECT balances.*, ledger.*,
			(SELECT COUNT(DISTINCT tournament_id) FROM ep_settlements) AS settlements
		FROM (
			SELECT COUNT(*) AS accounts,
				COALESCE(SUM(available), 0) AS available,
				COALESCE(SUM(frozen), 0) AS frozen
			FROM ep_accounts
		) AS balances
		CROSS JOIN (
			SELECT COUNT(*) AS entries,
				COALESCE(SUM(delta) FILTER (WHERE income AND delta > 0), 0) AS credited,
				COALESCE(SUM(-delta) FILTER (WHERE income AND delta < 0), 0) AS corrected,
				COALESCE(SUM(-delta) FILTER (WHERE kind IN ('shop_redeem', 'shop_refund')), 0) AS spent
			FROM (
				SELECT kind, LEFT(kind, 5) <> 'shop_' AS income, available_delta + frozen_delta AS delta
				FROM ep_entries
			) AS changes
		) AS ledger
	`).Scan(&stats).Error
	if err != nil {
		return nil, err
	}
	stats.Earned = stats.Credited - stats.Corrected
	return &stats, nil
}
