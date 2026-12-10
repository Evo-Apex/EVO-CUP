package service

import (
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
)

const (
	analyticsPathMax     = 256
	analyticsReferrerMax = 256
	analyticsSessionMax  = 64
	analyticsDaysDefault = 14
	analyticsDaysMax     = 90
	analyticsTopLimit    = 10
)

// AnalyticsTrackInput 是上报入参（无需登录，登录时顺带记 userId）。
type AnalyticsTrackInput struct {
	Path      string `json:"path"`
	Referrer  string `json:"referrer"`
	SessionID string `json:"sessionId"`
}

// AnalyticsTotals 是看板顶部的计数卡。
type AnalyticsTotals struct {
	Pageviews     int64 `json:"pageviews"`
	Sessions      int64 `json:"sessions"`
	Visitors      int64 `json:"visitors"`
	Registrations int64 `json:"registrations"`
	Users         int64 `json:"users"`
	HallPosts     int64 `json:"hallPosts"`
	Feedback      int64 `json:"feedback"`
}

// AnalyticsDaily 是每日趋势的一行（缺失日期补 0）。
type AnalyticsDaily struct {
	Date      string `json:"date"`
	Pageviews int64  `json:"pageviews"`
	Sessions  int64  `json:"sessions"`
}

// AnalyticsTopPage 是热门路径的一行。
type AnalyticsTopPage struct {
	Path  string `json:"path"`
	Views int64  `json:"views"`
}

// AnalyticsTopReferrer 是来源域名的一行。
type AnalyticsTopReferrer struct {
	Referrer string `json:"referrer"`
	Views    int64  `json:"views"`
}

// AnalyticsReport 是后台流量看板的完整响应。
type AnalyticsReport struct {
	Days         int                    `json:"days"`
	Totals       AnalyticsTotals        `json:"totals"`
	Daily        []AnalyticsDaily       `json:"daily"`
	TopPages     []AnalyticsTopPage     `json:"topPages"`
	TopReferrers []AnalyticsTopReferrer `json:"topReferrers"`
}

// TrackAnalytics 记录一次浏览事件；user 为 nil 表示匿名。
func (s *Service) TrackAnalytics(user *model.User, in AnalyticsTrackInput) error {
	path := strings.TrimSpace(in.Path)
	if path == "" {
		return BadRequest("缺少 path")
	}
	event := &model.AnalyticsEvent{
		ID:        uuid.NewString(),
		Path:      clipRunes(path, analyticsPathMax),
		Referrer:  clipRunes(strings.TrimSpace(in.Referrer), analyticsReferrerMax),
		SessionID: clipRunes(strings.TrimSpace(in.SessionID), analyticsSessionMax),
	}
	if user != nil && user.ID != "" {
		id := user.ID
		event.UserID = &id
	}
	if err := s.DB.Create(event).Error; err != nil {
		return ErrFromDB(err, "记录埋点失败")
	}
	return nil
}

// AnalyticsReport 汇总最近 days 天的流量（默认 14 天，上限 90 天）。
func (s *Service) AnalyticsReport(days int) (*AnalyticsReport, error) {
	if days <= 0 {
		days = analyticsDaysDefault
	}
	if days > analyticsDaysMax {
		days = analyticsDaysMax
	}
	now := time.Now().UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	start := today.AddDate(0, 0, -(days - 1))

	report := &AnalyticsReport{
		Days:         days,
		Daily:        make([]AnalyticsDaily, 0, days),
		TopPages:     make([]AnalyticsTopPage, 0, analyticsTopLimit),
		TopReferrers: make([]AnalyticsTopReferrer, 0, analyticsTopLimit),
	}

	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Where("created_at >= ?", start).Count(&report.Totals.Pageviews).Error; err != nil {
		return nil, err
	}
	sessions, err := s.analyticsDistinctCount(start, "COUNT(DISTINCT NULLIF(session_id, ''))")
	if err != nil {
		return nil, err
	}
	report.Totals.Sessions = sessions
	visitors, err := s.analyticsDistinctCount(start,
		"COUNT(DISTINCT COALESCE(user_id::text, NULLIF(session_id, '')))")
	if err != nil {
		return nil, err
	}
	report.Totals.Visitors = visitors

	if err := s.DB.Model(&model.User{}).
		Where("created_at >= ?", start).Count(&report.Totals.Registrations).Error; err != nil {
		return nil, err
	}
	counters := []struct {
		target *int64
		model  any
	}{
		{&report.Totals.Users, &model.User{}},
		{&report.Totals.HallPosts, &model.HallPost{}},
		{&report.Totals.Feedback, &model.Feedback{}},
	}
	for _, item := range counters {
		if err := s.DB.Model(item.model).Count(item.target).Error; err != nil {
			return nil, err
		}
	}

	daily, err := s.analyticsDaily(start)
	if err != nil {
		return nil, err
	}
	report.Daily = daily

	topPages, err := s.analyticsTopPages(start)
	if err != nil {
		return nil, err
	}
	report.TopPages = topPages

	topReferrers, err := s.analyticsTopReferrers(start)
	if err != nil {
		return nil, err
	}
	report.TopReferrers = topReferrers

	return report, nil
}

// analyticsDistinctCount 执行单个聚合表达式（GORM 的 Select + Scan 需要一个可扫的结构体）。
func (s *Service) analyticsDistinctCount(since time.Time, expression string) (int64, error) {
	type valueRow struct {
		Value int64
	}
	var row valueRow
	err := s.DB.Model(&model.AnalyticsEvent{}).
		Select(expression+" AS value").
		Where("created_at >= ?", since).
		Scan(&row).Error
	if err != nil {
		return 0, err
	}
	return row.Value, nil
}

// analyticsDaily 按日聚合，并把没有事件的日期补 0，保证前端折线连续。
func (s *Service) analyticsDaily(since time.Time) ([]AnalyticsDaily, error) {
	type dailyRow struct {
		Date      string
		Pageviews int64
		Sessions  int64
	}
	const dayExpr = "TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')"
	var rows []dailyRow
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select(dayExpr+" AS date, COUNT(*) AS pageviews, COUNT(DISTINCT NULLIF(session_id, '')) AS sessions").
		Where("created_at >= ?", since).
		Group(dayExpr).
		Order("date ASC").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	byDate := make(map[string]dailyRow, len(rows))
	for _, row := range rows {
		byDate[row.Date] = row
	}

	out := make([]AnalyticsDaily, 0, len(rows)+1)
	end := time.Now().UTC()
	for day := since; !day.After(end); day = day.AddDate(0, 0, 1) {
		key := day.Format("2006-01-02")
		item := AnalyticsDaily{Date: key}
		if row, ok := byDate[key]; ok {
			item.Pageviews = row.Pageviews
			item.Sessions = row.Sessions
		}
		out = append(out, item)
	}
	return out, nil
}

func (s *Service) analyticsTopPages(since time.Time) ([]AnalyticsTopPage, error) {
	rows := make([]AnalyticsTopPage, 0, analyticsTopLimit)
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select("path AS path, COUNT(*) AS views").
		Where("created_at >= ?", since).
		Group("path").
		Order("views DESC, path ASC").
		Limit(analyticsTopLimit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *Service) analyticsTopReferrers(since time.Time) ([]AnalyticsTopReferrer, error) {
	rows := make([]AnalyticsTopReferrer, 0, analyticsTopLimit)
	if err := s.DB.Model(&model.AnalyticsEvent{}).
		Select("referrer AS referrer, COUNT(*) AS views").
		Where("created_at >= ? AND referrer <> ''", since).
		Group("referrer").
		Order("views DESC, referrer ASC").
		Limit(analyticsTopLimit).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}
