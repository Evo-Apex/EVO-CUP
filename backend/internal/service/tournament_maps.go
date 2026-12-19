package service

import (
	"strings"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// TournamentMapOption 是赛事地图白名单里的一格（波 P10）。
type TournamentMapOption struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// 地图白名单（2026-12-19 维护者口径：娱乐与竞技场要能选地图，名字收集自
// S31 赛季池与竞技场经典图）：
//   - battle_royale：六张大图全开（S31 轮转池是风暴点 / 电力区 / 破碎月，
//     但办赛平台不该替 Respawn 锁轮转——六张都能办）；
//   - arena：竞技场经典图——雷霆穹顶与发射场是 3v3 老图，Encore / Drop-Off /
//     Habitat 4 / Overflow / Party Crasher 是 Arenas 模式的专属小图；
//   - casual：并集。娱乐赛是「想开什么开什么」的口子，投票热度甚至能开出大逃杀。
func tournamentMapOptions(mode model.TournamentMode) []TournamentMapOption {
	br := []TournamentMapOption{
		{ID: "worlds-edge", Name: "世界尽头"},
		{ID: "olympus", Name: "奥林匹斯"},
		{ID: "edistrict", Name: "电力区"},
		{ID: "storm-point", Name: "风暴点"},
		{ID: "broken-moon", Name: "破碎月"},
		{ID: "kings-canyon", Name: "国王峡谷"},
	}
	arena := []TournamentMapOption{
		{ID: "thunderdome", Name: "雷霆穹顶"},
		{ID: "firing-range", Name: "发射场"},
		{ID: "encore", Name: "安可"},
		{ID: "drop-off", Name: "空投"},
		{ID: "habitat-4", Name: "四号栖息地"},
		{ID: "overflow", Name: "溢流"},
	}
	switch mode {
	case model.ModeArena:
		return arena
	case model.ModeCasual:
		out := make([]TournamentMapOption, 0, len(br)+len(arena))
		out = append(out, br...)
		return append(out, arena...)
	default:
		return br
	}
}

// TournamentMapsForMode 给 handler / 公开投影用：某模式能选哪些地图。
func TournamentMapsForMode(mode model.TournamentMode) []TournamentMapOption {
	return tournamentMapOptions(mode)
}

// normalizeTournamentMap 校验地图 id：空串放行（没选），非空必须在该模式白名单里。
// 模式在写入与编辑两处都要过这道闸——casual 换 arena 时旧的大图 id 会当场被拦。
func normalizeTournamentMap(mode model.TournamentMode, raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		return "", nil
	}
	for _, option := range tournamentMapOptions(mode) {
		if option.ID == id {
			return id, nil
		}
	}
	return "", BadRequest("地图「%s」不在该模式的白名单里", id)
}
