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

// normalizeTournamentMaps 多选版：raw 是逗号分隔的地图 id 串（单值也认）。
// 逐个过模式白名单 + 去重，返回 id 列表（调用方 join 回字符串存
// tournaments.map）。空串 = 不选。波 P14 爸爸口径「呼应跳点多选」：不另设
// 张数上限，模式白名单本身就是上限（能勾几张勾几张）。波 P10 的
// normalizeTournamentMap 是单值版，留给办赛申请（一次申请一张图）用。
func normalizeTournamentMaps(mode model.TournamentMode, raw string) ([]string, error) {
	seen := make(map[string]bool)
	out := make([]string, 0, 12)
	for _, part := range strings.Split(raw, ",") {
		id := strings.TrimSpace(part)
		if id == "" || seen[id] {
			continue
		}
		ok := false
		for _, option := range tournamentMapOptions(mode) {
			if option.ID == id {
				ok = true
				break
			}
		}
		if !ok {
			return nil, BadRequest("地图「%s」不在该模式的白名单里", id)
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

// resolveMatchMap 建局时的地图归属：显式传的 mapName（含逗号的地图池串不算
// 显式）优先，再回落地图池第一张。CreateMatch 与队长建局共用这一条。
// 波 P17：逐局地图排期（波 P15）剔除，排期分支随之删掉。
func resolveMatchMap(t *model.Tournament, fallback string) string {
	if fb := strings.TrimSpace(fallback); fb != "" && !strings.Contains(fb, ",") {
		return fb
	}
	pool := strings.Split(t.Map, ",")
	if len(pool) > 0 && strings.TrimSpace(pool[0]) != "" {
		return strings.TrimSpace(pool[0])
	}
	return fallback
}
