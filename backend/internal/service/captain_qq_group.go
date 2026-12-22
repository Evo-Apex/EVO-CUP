package service

import (
	"regexp"
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

var captainQQGroupPattern = regexp.MustCompile(`^[1-9][0-9]{4,11}$`)

func normalizeCaptainQQGroup(raw string) (string, error) {
	group := strings.TrimSpace(raw)
	if group != "" && !captainQQGroupPattern.MatchString(group) {
		return "", BadRequest("队长 QQ 群号需为 5 至 12 位数字，首位不能为 0")
	}
	return group, nil
}

// CaptainQQGroups 在一次查询内按当前队长和当前席位授权，不复用公开赛事缓存。
func (s *Service) CaptainQQGroups(user *model.User) (map[string]string, error) {
	if user == nil || user.ID == "" {
		return nil, Unauthorized("请先登录")
	}
	var rows []struct {
		ID     string
		Number string
	}
	err := s.DB.Table("teams AS team").
		Select("t.id, t.captain_qq_group AS number").
		Joins("JOIN registrations AS r ON r.team_id = team.id").
		Joins("JOIN tournaments AS t ON t.id = r.tournament_id").
		Where("team.captain_id = ? AND r.solo = false AND r.status = ?", user.ID, model.RegConfirmed).
		Where("COALESCE(NULLIF(r.slot, ''), 'main') = ?", model.RegSlotMain).
		Where("t.roster_published_at IS NOT NULL AND t.captain_qq_group <> ''").
		Where("t.status NOT IN ?", []model.TournamentStatus{model.TStatusDraft, model.TStatusCancelled}).
		Scan(&rows).Error
	if err != nil {
		return nil, ErrFromDB(err, "读取队长群号失败")
	}
	groups := make(map[string]string, len(rows))
	for _, row := range rows {
		groups[row.ID] = row.Number
	}
	return groups, nil
}
