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
	Type            string     `json:"type"` // checkin_open / checkin_close / start / match / my_checkin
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
		Where("(starts_at BETWEEN ? AND ?) OR (checkin_opens_at BETWEEN ? AND ?)", windowStart, windowEnd, windowStart, windowEnd).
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

		open := base
		open.ID = fmt.Sprintf("%s:checkin_open", t.ID)
		open.Type = "checkin_open"
		open.Title = "签到开启"
		open.Subtitle = t.Title
		open.StartsAt = t.CheckinOpensAt
		closeAt := t.CheckinClosesAt
		open.EndsAt = &closeAt
		add(open)

		closing := base
		closing.ID = fmt.Sprintf("%s:checkin_close", t.ID)
		closing.Type = "checkin_close"
		closing.Title = "签到截止 · 未签到自动判负"
		closing.Subtitle = t.Title
		closing.StartsAt = t.CheckinClosesAt
		add(closing)

		start := base
		start.ID = fmt.Sprintf("%s:start", t.ID)
		start.Type = "start"
		start.Title = "开赛"
		start.Subtitle = t.Title
		start.StartsAt = t.StartsAt
		add(start)

		if reg != nil && reg.Status == model.RegConfirmed && !reg.IsCheckedIn {
			remind := base
			remind.ID = fmt.Sprintf("%s:my_checkin", t.ID)
			remind.Type = "my_checkin"
			remind.Title = "全队签到提醒"
			remind.Subtitle = fmt.Sprintf("%s · %s", teamName, t.Title)
			remind.StartsAt = t.CheckinOpensAt
			add(remind)
		}

		for _, m := range matches {
			if m.TournamentID != t.ID || m.StartedAt == nil {
				continue
			}
			me := base
			me.ID = fmt.Sprintf("%s:match:%d", t.ID, m.MatchNumber)
			me.Type = "match"
			me.Title = fmt.Sprintf("第 %d 局 · %s", m.MatchNumber, m.MapName)
			me.Subtitle = t.Title
			me.StartsAt = *m.StartedAt
			me.MatchNumber = m.MatchNumber
			me.MapName = m.MapName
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
	var b strings.Builder
	b.WriteString("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//ApexNexus//Calendar//CN\r\nCALSCALE:GREGORIAN\r\nX-WR-CALNAME:ApexNexus 赛事日历\r\n")
	for _, ev := range view.Items {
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
	return b.String(), nil
}

func icsEscape(raw string) string {
	replacer := strings.NewReplacer("\\", "\\\\", ";", "\\;", ",", "\\,", "\n", "\\n")
	return replacer.Replace(raw)
}
