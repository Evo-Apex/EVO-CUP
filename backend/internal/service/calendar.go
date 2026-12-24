package service

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// CalendarEvent 是日历中的一个可展示计划节点。
type CalendarEvent struct {
	ID              string     `json:"id"`
	Type            string     `json:"type"` // registration_close / start / match（2026-12-15 起没有签到节点）
	Title           string     `json:"title"`
	Subtitle        string     `json:"subtitle"`
	StartsAt        time.Time  `json:"startsAt"`
	EndsAt          *time.Time `json:"endsAt,omitempty"`
	AllDay          bool       `json:"allDay"`
	TournamentID    string     `json:"tournamentId"`
	TournamentSlug  string     `json:"tournamentSlug"`
	TournamentTitle string     `json:"tournamentTitle"`
	Status          string     `json:"status"`
	Format          string     `json:"format"`
	CoverURL        string     `json:"coverUrl"`
	MyStatus        string     `json:"myStatus,omitempty"`
	TeamName        string     `json:"teamName,omitempty"`
	MatchNumber     int        `json:"matchNumber,omitempty"`
	MapName         string     `json:"mapName,omitempty"`
	RoomCodeReady   bool       `json:"roomCodeReady"`
}

// CalendarView 是日历接口的返回结构。
type CalendarView struct {
	From   time.Time       `json:"from"`
	To     time.Time       `json:"to"`
	Items  []CalendarEvent `json:"items"`
	Counts map[string]int  `json:"counts"`
}

// Calendar 汇总窗口内的赛事节点与“我的计划”。
func (s *Service) Calendar(from, to time.Time, viewerID string) (*CalendarView, error) {
	if to.Before(from) {
		from, to = to, from
	}
	if to.Sub(from) > 120*24*time.Hour {
		to = from.Add(120 * 24 * time.Hour)
	}

	windowStart := from.Add(-2 * time.Hour)
	windowEnd := to.Add(2 * time.Hour)

	var tournaments []model.Tournament
	if err := s.DB.
		Where("status NOT IN ?", []model.TournamentStatus{model.TStatusDraft, model.TStatusCancelled}).
		// 报名截止在开赛前 3 小时：开赛时间往后多放 3 小时，窗口末尾的报名截止节点也能查到。
		Where("starts_at BETWEEN ? AND ?", windowStart, windowEnd.Add(registrationCloseLead)).
		Order("starts_at ASC").
		Find(&tournaments).Error; err != nil {
		return nil, err
	}
	if len(tournaments) == 0 {
		view := &CalendarView{From: from, To: to, Items: []CalendarEvent{}, Counts: map[string]int{}}
		return view, nil
	}

	ids := make([]string, 0, len(tournaments))
	for i := range tournaments {
		ids = append(ids, tournaments[i].ID)
	}

	// 我的报名（可能为空）
	myReg := map[string]*model.Registration{}
	if viewerID != "" {
		teamIDs, err := s.userTeamIDs(viewerID)
		if err != nil {
			return nil, err
		}
		if len(teamIDs) > 0 {
			var regs []model.Registration
			if err := s.DB.Preload("Team").
				Where("tournament_id IN ? AND team_id IN ?", ids, teamIDs).
				Find(&regs).Error; err != nil {
				return nil, err
			}
			for i := range regs {
				myReg[regs[i].TournamentID] = &regs[i]
			}
		}
	}

	// 局次
	type matchRow struct {
		TournamentID string
		MatchNumber  int
		MapName      string
		StartedAt    *time.Time
	}
	var matches []matchRow
	if err := s.DB.Table("matches").
		Select("tournament_id, match_number, map_name, started_at").
		Where("tournament_id IN ?", ids).
		Order("match_number ASC").
		Scan(&matches).Error; err != nil {
		return nil, err
	}

	items := make([]CalendarEvent, 0, len(tournaments)*4)

	for i := range tournaments {
		t := &tournaments[i]
		reg := myReg[t.ID]
		myStatus := ""
		teamName := ""
		if reg != nil {
			myStatus = string(reg.Status)
			if reg.Team != nil {
				teamName = reg.Team.Name
			}
		}
		base := CalendarEvent{
			TournamentID:    t.ID,
			TournamentSlug:  t.Slug,
			TournamentTitle: t.Title,
			Status:          string(t.Status),
			Format:          string(t.Format),
			CoverURL:        t.CoverURL,
			MyStatus:        myStatus,
			TeamName:        teamName,
			RoomCodeReady:   s.roomCodeUnlocked(t),
		}
		add := func(ev CalendarEvent) {
			if ev.StartsAt.Before(from) || ev.StartsAt.After(to) {
				return
			}
			items = append(items, ev)
		}

		closing := base
		closing.ID = fmt.Sprintf("%s:registration_close", t.ID)
		closing.Type = "registration_close"
		closing.Title = "报名截止"
		closing.Subtitle = t.Title
		closing.StartsAt = effectiveRegistrationClose(t)
		add(closing)

		start := base
		start.ID = fmt.Sprintf("%s:start", t.ID)
		start.Type = "start"
		start.Title = "开赛"
		start.Subtitle = t.Title
		start.StartsAt = t.StartsAt
		add(start)

		for _, m := range matches {
			if m.TournamentID != t.ID || m.StartedAt == nil {
				continue
			}
			me := base
			me.ID = fmt.Sprintf("%s:match:%d", t.ID, m.MatchNumber)
			me.Type = "match"
			me.Title = fmt.Sprintf("第 %d 局 · %s", m.MatchNumber, mapDisplayName(m.MapName))
			me.Subtitle = t.Title
			me.StartsAt = *m.StartedAt
			me.MatchNumber = m.MatchNumber
			me.MapName = mapDisplayName(m.MapName)
			add(me)
		}
	}

	sort.SliceStable(items, func(i, j int) bool {
		if items[i].StartsAt.Equal(items[j].StartsAt) {
			return items[i].ID < items[j].ID
		}
		return items[i].StartsAt.Before(items[j].StartsAt)
	})

	counts := map[string]int{}
	for _, ev := range items {
		counts[ev.Type]++
	}
	return &CalendarView{From: from, To: to, Items: items, Counts: counts}, nil
}

// CalendarICS 把窗口内计划导出为 iCalendar，方便玩家导入系统日历。
func (s *Service) CalendarICS(from, to time.Time, viewerID string) (string, error) {
	view, err := s.Calendar(from, to, viewerID)
	if err != nil {
		return "", err
	}
	return buildICS(view.Items, "EVO CUP 赛事日历"), nil
}

// TournamentScheduleICS 导出单个赛事的赛程节点（波 P79）：报名截止 + 开赛 +
// 有开赛时间的对局。没排到时间的对局进不了日历（无时间即无槽位），
// 赛事详情「赛程」tab 的「日历 .ics」按钮走这里。
//
// 不走 Calendar 窗口查询：那条 SQL 带 status NOT IN (draft, cancelled) 过滤，
// 筹备中（draft）的赛事导出来会是空日历——组织者恰恰需要在发布前把赛程
// 塞进手机日历。这里直接按赛事+对局拼节点，只要求 startsAt 非零。
func (s *Service) TournamentScheduleICS(tournamentID string) (string, error) {
	t, err := s.loadTournament(tournamentID)
	if err != nil {
		return "", err
	}

	var matches []model.Match
	if err := s.DB.Where("tournament_id = ?", t.ID).Order("match_number ASC").Find(&matches).Error; err != nil {
		return "", err
	}

	base := CalendarEvent{
		TournamentID:    t.ID,
		TournamentSlug:  t.Slug,
		TournamentTitle: t.Title,
		Status:          string(t.Status),
		Format:          string(t.Format),
		CoverURL:        t.CoverURL,
	}
	items := make([]CalendarEvent, 0, len(matches)+2)

	if !t.StartsAt.IsZero() {
		closing := base
		closing.ID = fmt.Sprintf("%s:registration_close", t.ID)
		closing.Type = "registration_close"
		closing.Title = "报名截止"
		closing.Subtitle = t.Title
		closing.StartsAt = effectiveRegistrationClose(t)
		items = append(items, closing)

		start := base
		start.ID = fmt.Sprintf("%s:start", t.ID)
		start.Type = "start"
		start.Title = "开赛"
		start.Subtitle = t.Title
		start.StartsAt = t.StartsAt
		items = append(items, start)
	}

	for _, m := range matches {
		if m.StartedAt == nil {
			continue
		}
		me := base
		me.ID = fmt.Sprintf("%s:match:%d", t.ID, m.MatchNumber)
		me.Type = "match"
		me.Title = fmt.Sprintf("第 %d 局 · %s", m.MatchNumber, mapDisplayName(m.MapName))
		me.Subtitle = t.Title
		me.StartsAt = *m.StartedAt
		me.MatchNumber = m.MatchNumber
		me.MapName = mapDisplayName(m.MapName)
		items = append(items, me)
	}

	sort.SliceStable(items, func(i, j int) bool {
		if items[i].StartsAt.Equal(items[j].StartsAt) {
			return items[i].ID < items[j].ID
		}
		return items[i].StartsAt.Before(items[j].StartsAt)
	})

	return buildICS(items, t.Title+" · 赛程"), nil
}

// buildICS 把节点列表拼成 iCalendar 文档（波 P79 从 CalendarICS 抽出，
// 窗口导出与单赛事导出共用）。CRLF 行尾 + X-WR-CALNAME 转义。
func buildICS(items []CalendarEvent, calName string) string {
	var b strings.Builder
	b.WriteString("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//ApexNexus//Calendar//CN\r\nCALSCALE:GREGORIAN\r\nX-WR-CALNAME:" + icsEscape(calName) + "\r\n")
	for _, ev := range items {
		b.WriteString("BEGIN:VEVENT\r\n")
		b.WriteString("UID:" + icsEscape(ev.ID) + "@apexnexus\r\n")
		b.WriteString("DTSTAMP:" + ev.StartsAt.UTC().Format("20060102T150405Z") + "\r\n")
		b.WriteString("DTSTART:" + ev.StartsAt.UTC().Format("20060102T150405Z") + "\r\n")
		if ev.EndsAt != nil {
			b.WriteString("DTEND:" + ev.EndsAt.UTC().Format("20060102T150405Z") + "\r\n")
		}
		b.WriteString("SUMMARY:" + icsEscape(ev.Title+" · "+ev.TournamentTitle) + "\r\n")
		b.WriteString("DESCRIPTION:" + icsEscape(ev.Subtitle+" / https://apexnexus.local/tournaments/"+ev.TournamentSlug) + "\r\n")
		b.WriteString("END:VEVENT\r\n")
	}
	b.WriteString("END:VCALENDAR\r\n")
	return b.String()
}

func icsEscape(raw string) string {
	replacer := strings.NewReplacer("\\", "\\\\", ";", "\\;", ",", "\\,", "\n", "\\n")
	return replacer.Replace(raw)
}
