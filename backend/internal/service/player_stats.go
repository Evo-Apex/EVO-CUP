package service

// 选手个人的击杀、助攻、伤害（2026-12-16 起）。
//
// 网站自己只有整队的成绩，以前把全队击杀算到每个人头上，同队三个人的数字一样。
// 个人数据只有 Overstat 的 CSV 里有，所以从导入的比赛里加总：绑定了账号的编号才算，
// 一个账号绑了几个编号就加在一起。只有裁判手填成绩的比赛没有个人数据。

// PlayerStats 是选手的个人累计；一场比赛都没导入过时全是 0。
type PlayerStats struct {
	Events    int `json:"events"`
	Games     int `json:"games"`
	Kills     int `json:"kills"`
	Assists   int `json:"assists"`
	Damage    int `json:"damage"`
	BestKills int `json:"bestKills"` // 单局最高击杀；没有每一局的 CSV 时是 0
}

// loadPlayerStats 按账号加总个人数据；userID 为空就是所有人。
func (s *Service) loadPlayerStats(userID string) (map[string]PlayerStats, error) {
	var totals []struct {
		UserID                                string
		Events, Games, Kills, Assists, Damage int
	}
	if err := s.DB.Raw(`
		SELECT op.user_id, COUNT(DISTINCT i.id) AS events, SUM((p->>'games')::int) AS games, SUM((p->>'kills')::int) AS kills,
		       SUM((p->>'assists')::int) AS assists, SUM((p->>'damage')::int) AS damage
		FROM overstat_imports i
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.data->'players') = 'array' THEN i.data->'players' ELSE '[]' END) p
		JOIN overstat_players op ON op.overstat_id = p->>'id'
		WHERE op.user_id IS NOT NULL AND (? = '' OR op.user_id::text = ?)
		GROUP BY op.user_id`, userID, userID).Scan(&totals).Error; err != nil {
		return nil, ErrFromDB(err, "读取个人数据失败")
	}
	var best []struct {
		UserID string
		Kills  int
	}
	if err := s.DB.Raw(`
		SELECT op.user_id, MAX((p->>'kills')::int) AS kills
		FROM overstat_imports i
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.data->'games') = 'array' THEN i.data->'games' ELSE '[]' END) g
		CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(g->'players') = 'array' THEN g->'players' ELSE '[]' END) p
		JOIN overstat_players op ON op.overstat_id = p->>'id'
		WHERE op.user_id IS NOT NULL AND (? = '' OR op.user_id::text = ?)
		GROUP BY op.user_id`, userID, userID).Scan(&best).Error; err != nil {
		return nil, ErrFromDB(err, "读取单局数据失败")
	}
	out := make(map[string]PlayerStats, len(totals))
	for _, row := range totals {
		out[row.UserID] = PlayerStats{Events: row.Events, Games: row.Games, Kills: row.Kills, Assists: row.Assists, Damage: row.Damage}
	}
	for _, row := range best {
		if stats, ok := out[row.UserID]; ok {
			stats.BestKills = row.Kills
			out[row.UserID] = stats
		}
	}
	return out, nil
}
