package service

import (
	"sort"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 本文件是后台首页的「今日待办」：把运营每天上班第一眼要看的四件事收成一个响应。
//
// 设计上有两条硬约束，都是同一个原因（这个接口会被挂在后台首页，每次打开都打一次）：
//  1. 固定查询条数（4 条），绝不按赛事 N+1 —— 赛事列表页那种「一场一次查询」的写法
//     在这里会随当天赛事数量线性放大；
//  2. 计数全部在聚合行上算，不在 Go 里对每场赛事单独查报名/比赛。
//
// 因此把「聚合行 → 看板」这一段抽成纯函数（summarizeTodo / buildTodoTournament）：
// 口径（今天怎么算、未签到怎么算、排序）可以脱离数据库用表驱动单测钉死。

// AdminTodo 是后台今日待办看板。
type AdminTodo struct {
	// PendingApplications 是待审核的社区办赛申请总数（不限今天，积压就该看见）。
	PendingApplications int64 `json:"pendingApplications"`
	// TodayTournaments 是今天（UTC 当天）开赛的赛事数，与 Tournaments 的长度一致。
	TodayTournaments int64 `json:"todayTournaments"`
	// UncheckedTeams 是「今天及之后」赛事里已确认但未签到的报名数。
	UncheckedTeams int64 `json:"uncheckedTeams"`
	// MatchesWithoutResults 是仍是 scheduled 的单局数（见 summarizeTodo 里的口径说明）。
	MatchesWithoutResults int64 `json:"matchesWithoutResults"`
	// Tournaments 是今日赛事明细，按开赛时间升序。
	Tournaments []AdminTodoTournament `json:"tournaments"`
}

// AdminTodoTournament 是今日赛事行：一屏之内能判断「这场要不要现在动手」。
type AdminTodoTournament struct {
	ID             string    `json:"id"`
	Title          string    `json:"title"`
	Status         string    `json:"status"`
	StartsAt       time.Time `json:"startsAt"`
	ConfirmedCount int       `json:"confirmedCount"`
	CheckedInCount int       `json:"checkedInCount"`
	MatchesPlayed  int       `json:"matchesPlayed"`
	TotalMatches   int       `json:"totalMatches"`
}

// todoRegCount 是「按赛事 × 状态 × 是否签到」聚合后的一行报名计数。
//
// 带上 IsCheckedIn 是为了让「已确认数」和「已签到数」来自同一次聚合：
// 分开查会多一条查询，也可能因为两次查询之间有人刚好签到而自相矛盾
// （confirmedCount 说 10、checkedInCount 说 11 这种鬼故事）。
type todoRegCount struct {
	TournamentID string                   `gorm:"column:tournament_id"`
	Status       model.RegistrationStatus `gorm:"column:status"`
	IsCheckedIn  bool                     `gorm:"column:is_checked_in"`
	Total        int64                    `gorm:"column:total"`
}

// todoMatchCount 是按赛事 × 状态聚合的单局计数。
type todoMatchCount struct {
	TournamentID string            `gorm:"column:tournament_id"`
	Status       model.MatchStatus `gorm:"column:status"`
	Total        int64             `gorm:"column:total"`
}

// todoDayBounds 返回 now 所在 UTC 自然日的 [00:00, 次日 00:00)。
//
// 为什么用 UTC 而不是服务器本地时区：赛事时间一律按 UTC 入库，
// 「今天是哪天」如果跟着服务器时区走，同一份数据在不同部署（甚至夏令时切换时）会给出不同答案。
// 左闭右开是为了既不会漏掉 00:00:00.000 那一刻开赛的赛事，也不会把次日 00:00 的算进今天。
func todoDayBounds(now time.Time) (time.Time, time.Time) {
	utc := now.UTC()
	dayStart := time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC)
	return dayStart, dayStart.Add(24 * time.Hour)
}

// buildTodoTournament 把一场赛事与它的聚合行拼成看板明细行。
//
// 传进来的 regs / matches 可以是全量聚合结果：这里按 TournamentID 过滤，
// 这样调用方只需要查一次全量聚合，不用为每场赛事切一刀。
func buildTodoTournament(t *model.Tournament, regs []todoRegCount, matches []todoMatchCount) AdminTodoTournament {
	view := AdminTodoTournament{
		ID:       t.ID,
		Title:    t.Title,
		Status:   string(t.Status),
		StartsAt: t.StartsAt,
		// TotalMatches 用赛事配置的局数（"打了 2/6" 里的 6），不是 matches 表里的行数：
		// 单局行是跟着录入动作创建的，还没开始的局根本不存在行。
		TotalMatches: t.TotalMatches,
	}
	for _, reg := range regs {
		if reg.TournamentID != t.ID || reg.Status != model.RegConfirmed {
			continue
		}
		view.ConfirmedCount += int(reg.Total)
		if reg.IsCheckedIn {
			view.CheckedInCount += int(reg.Total)
		}
	}
	for _, match := range matches {
		if match.TournamentID != t.ID {
			continue
		}
		// 「打了几局」以 completed 为准：scheduled/live 都不算打完。
		if match.Status == model.MatchCompleted {
			view.MatchesPlayed += int(match.Total)
		}
	}
	return view
}

// summarizeTodo 把赛事列表与聚合行汇总成看板。纯函数：不读库、不看时钟，
// dayStart/dayEnd 由调用方传入，所以「今天」的边界可以精确地写进单测。
//
// 口径（与需求逐条对应）：
//   - today：starts_at 落在 [dayStart, dayEnd)；已取消的赛事不算待办 —— 它不需要任何人动手；
//   - unchecked：已确认 + is_checked_in=false。调用方传进来的 regs 必须已限定在
//     「今天及之后」的赛事上（SQL 里用 JOIN tournaments ... starts_at >= dayStart 完成），
//     否则历史赛事的漏签到会永久压在看板上；
//   - matches_without_results：统计 status=scheduled 的单局。
//     没有选「completed 但无 match_results」那一支，原因有两个：录入结果的同一事务里
//     就会把单局置为 completed（见 service.match），两者几乎等价；而 scheduled 不需要
//     LEFT JOIN match_results，一条聚合查询就能覆盖全部未录入的单局。
func summarizeTodo(
	tours []model.Tournament,
	regs []todoRegCount,
	matches []todoMatchCount,
	pending int64,
	dayStart, dayEnd time.Time,
) AdminTodo {
	todo := AdminTodo{
		PendingApplications: pending,
		Tournaments:         make([]AdminTodoTournament, 0, len(tours)),
	}
	for i := range tours {
		t := &tours[i]
		if t.Status == model.TStatusCancelled {
			continue
		}
		if t.StartsAt.Before(dayStart) || !t.StartsAt.Before(dayEnd) {
			continue
		}
		todo.Tournaments = append(todo.Tournaments, buildTodoTournament(t, regs, matches))
	}
	// 按开赛时间升序：后台首页最上面那场就是「最近要动手的那场」。
	// 同刻开赛用 ID 兜底，保证同一份数据两次请求的顺序稳定（否则前端列表会自己跳）。
	sort.SliceStable(todo.Tournaments, func(i, j int) bool {
		if !todo.Tournaments[i].StartsAt.Equal(todo.Tournaments[j].StartsAt) {
			return todo.Tournaments[i].StartsAt.Before(todo.Tournaments[j].StartsAt)
		}
		return todo.Tournaments[i].ID < todo.Tournaments[j].ID
	})
	todo.TodayTournaments = int64(len(todo.Tournaments))

	for _, reg := range regs {
		if reg.Status == model.RegConfirmed && !reg.IsCheckedIn {
			todo.UncheckedTeams += reg.Total
		}
	}
	for _, match := range matches {
		if match.Status == model.MatchScheduled {
			todo.MatchesWithoutResults += match.Total
		}
	}
	return todo
}

// AdminTodos 汇总今日待办：今天开赛的赛事、待审核申请、未签到队伍、未录成绩的单局。
//
// 查询条数固定为 4（不随赛事数量增长）：
//  1. 待审核社区办赛申请数；
//  2. 今天的赛事列表（顺带得到 todayTournaments 计数）；
//  3. 今天及之后赛事的报名聚合（按 赛事 × 状态 × 是否签到）；
//  4. 单局聚合（按 赛事 × 状态），同时供「今日赛事打了几局」和「还有多少局没录」使用。
//
// 第 3 条把 unchecked 与今日赛事的报名计数合并成一次聚合：两者扫的是同一张表的同一个范围，
// 拆成两条查询只是多一次往返。
func (s *Service) AdminTodos(actor *model.User) (*AdminTodo, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	dayStart, dayEnd := todoDayBounds(time.Now())

	var pending int64
	if err := s.DB.Model(&model.TournamentApplication{}).
		Where("status = ?", model.ApplicationPending).Count(&pending).Error; err != nil {
		return nil, ErrFromDB(err, "统计待审核申请失败")
	}

	var tours []model.Tournament
	if err := s.DB.Where("starts_at >= ? AND starts_at < ?", dayStart, dayEnd).
		Order("starts_at ASC").Find(&tours).Error; err != nil {
		return nil, ErrFromDB(err, "查询今日赛事失败")
	}

	// 报名聚合的窗口是「今天及之后」：未签到清单只对还没开打的赛事有意义，
	// 历史赛事的漏签到不该天天挂在这里（等赛事结束，未签到本来就走判负流程处理掉了）。
	var regs []todoRegCount
	if err := s.DB.Table("registrations").
		Select("registrations.tournament_id AS tournament_id, registrations.status AS status, "+
			"registrations.is_checked_in AS is_checked_in, COUNT(*) AS total").
		Joins("JOIN tournaments ON tournaments.id = registrations.tournament_id").
		Where("tournaments.starts_at >= ? AND tournaments.status <> ?", dayStart, model.TStatusCancelled).
		Group("registrations.tournament_id, registrations.status, registrations.is_checked_in").
		Scan(&regs).Error; err != nil {
		return nil, ErrFromDB(err, "统计报名状态失败")
	}

	// 已取消赛事下的单局不再需要成绩，排除掉才符合「待办」语义。
	var matches []todoMatchCount
	if err := s.DB.Table("matches").
		Select("matches.tournament_id AS tournament_id, matches.status AS status, COUNT(*) AS total").
		Joins("JOIN tournaments ON tournaments.id = matches.tournament_id").
		Where("tournaments.status <> ?", model.TStatusCancelled).
		Group("matches.tournament_id, matches.status").
		Scan(&matches).Error; err != nil {
		return nil, ErrFromDB(err, "统计单局状态失败")
	}

	todo := summarizeTodo(tours, regs, matches, pending, dayStart, dayEnd)
	return &todo, nil
}
