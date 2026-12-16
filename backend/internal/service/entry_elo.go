package service

import (
	"strconv"
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// maxMinAverageElo 参赛门槛能填的最大值。
const maxMinAverageElo = 9999

// validateMinAverageElo 校验参赛门槛：0-9999 的整数，0 = 无限制（2026-12-16 维护者定的）。
func validateMinAverageElo(value int) error {
	if value < 0 || value > maxMinAverageElo {
		return BadRequest("参赛门槛需在 0-%d 之间（0 表示无限制）", maxMinAverageElo)
	}
	return nil
}

// checkAverageElo 检查上场名单的平均 ELO 够不够本场门槛，雇佣兵也算在内。
// 只在报名时查一次：报上名以后 ELO 涨跌不影响资格。
func (s *Service) checkAverageElo(minAverage int, roster []model.RosterEntry) error {
	if minAverage <= 0 {
		return nil
	}
	ids := make([]string, 0, len(roster))
	for _, entry := range roster {
		id := strings.TrimSpace(entry.UserID)
		if id == "" {
			// 手填的名单对不上账号，查不到 ELO。
			return BadRequest("本场有 ELO 门槛，请在上场名单里勾选队员")
		}
		ids = append(ids, id)
	}
	var users []model.User
	if err := s.DB.Select("id, elo_rating, elo_games").Where("id IN ?", ids).Find(&users).Error; err != nil {
		return err
	}
	if len(users) < len(ids) {
		return BadRequest("上场名单里有人的账号已经不在了，请重新选择")
	}
	if average := averageElo(users); average < float64(minAverage) {
		return BadRequest("上场名单的平均 ELO 是 %s，本场要求至少 %d",
			strconv.FormatFloat(average, 'f', -1, 64), minAverage)
	}
	return nil
}

// averageElo 算平均 ELO，和选手卡片同一个读数：还没有分数的选手按起始分 2400 算。
func averageElo(users []model.User) float64 {
	if len(users) == 0 {
		return 0
	}
	total := 0.0
	for i := range users {
		rating, _ := playerEloSnapshot(&users[i])
		total += rating
	}
	return roundElo(total / float64(len(users)))
}
