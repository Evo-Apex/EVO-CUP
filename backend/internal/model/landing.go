package model

import "time"

// 比赛的落点方式（2026-12-16 维护者定的）：建赛时选好，报名截止后不能再改。
const (
	LandingShip   = "ship"   // 跳伞：各队比赛时自己跳
	LandingRandom = "random" // 随机跳点：落点由游戏内随机，网站不抽签（波 P32 改义）
	LandingDraft  = "draft"  // 选点：开赛前各队在赛事页轮流选
)

// 选点的顺序，照 ALGS 规则（第 6 年规则附录 F4）。
const (
	LandingOrderSnake = "snake" // 抽签，下一轮倒过来
	LandingOrderElo   = "elo"   // 上场名单平均 ELO 高的先选，每一轮顺序一样
)

// LandingSpot 是地图上的一个落点；X / Y 是在整张地图图片上的百分比位置。
type LandingSpot struct {
	ID   string  `json:"id"`
	Name string  `json:"name"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
}

// LandingMap 是一张能选点的地图。
type LandingMap struct {
	ID    string        `json:"id"`
	Name  string        `json:"name"`
	Spots []LandingSpot `json:"spots"`
}

// LandingPick 是一支队在一张地图上的落点，抽签分的和自己选的都存这里。
type LandingPick struct {
	ID           string `gorm:"type:uuid;primaryKey" json:"id"`
	TournamentID string `gorm:"type:uuid;not null;uniqueIndex:idx_landing_pick_team;uniqueIndex:idx_landing_pick_spot" json:"tournamentId"`
	Map          string `gorm:"size:32;not null;uniqueIndex:idx_landing_pick_team;uniqueIndex:idx_landing_pick_spot" json:"map"`
	TeamID       string `gorm:"type:uuid;not null;index;uniqueIndex:idx_landing_pick_team" json:"teamId"`
	Spot         string `gorm:"size:32;not null;uniqueIndex:idx_landing_pick_spot" json:"spot"`
	// Random：网站分的（随机跳点，或选点时一直没来）。
	Random   bool      `gorm:"not null" json:"random"`
	PickedAt time.Time `json:"pickedAt"`
}

// LandingState 是一场比赛选点进行到哪了，整个存成 JSON。
type LandingState struct {
	// Order 是抽好的顺序（第一轮）；Queue 是还没轮到的，一支队每轮出现一次。
	Order []string `json:"order"`
	Queue []string `json:"queue"`
	// Away 是超时没选、标成离开的队；Owed 是它们欠下的轮次；Ready 是回来以后等着补选的。
	Away  []string `json:"away"`
	Owed  []string `json:"owed"`
	Ready []string `json:"ready"`
	// Current 是正在选的队，Makeup 表示这是补选；TurnAt 是这一轮开始的时间。
	Current string    `json:"current"`
	Makeup  bool      `json:"makeup"`
	TurnAt  time.Time `json:"turnAt"`
	// Miss 是每支队轮到没选的次数（轮空）；轮到 landingMissLimit 次，系统替它选。
	Miss map[string]int `json:"miss,omitempty"`
	// Done 是已经轮过的普通轮次（补选不算），用来算超时顺延到本轮的哪个位置。
	Done int `json:"done,omitempty"`
	// PerRound 是每轮的队数；顺延用，0 按 len(Order) 算（老数据没这个字段）。
	PerRound int `json:"perRound,omitempty"`
	// ExpiredTeam / ExpiredAt 是最近一次超时被推走的那支与它的超时时刻（波 P16
	// 审查补）：2 秒轮询或定时任务先推轮次时，PickLanding 请求里的 prevCurrent
	// 已经是下一支，被推走那支的身份只剩这里记的这份；宽限靠它认领迟到提交，
	// 时间窗 = 一个轮次时限 + 15 秒。
	ExpiredTeam string    `json:"expiredTeam,omitempty"`
	ExpiredAt   time.Time `json:"expiredAt,omitempty"`
}

// LandingProgress 是一场比赛的选点过程。随机跳点也有一行，表示已经抽过签。
type LandingProgress struct {
	TournamentID string        `gorm:"type:uuid;primaryKey" json:"tournamentId"`
	State        *LandingState `gorm:"serializer:json;type:jsonb" json:"-"`
	StartedAt    *time.Time    `json:"startedAt"`
	FinishedAt   *time.Time    `json:"finishedAt"`
	CreatedAt    time.Time     `json:"createdAt"`
}

func (LandingPick) TableName() string     { return "landing_picks" }
func (LandingProgress) TableName() string { return "landing_progress" }

// LandingMaps 是能抽签、选点的地图。
//
// 落点用 ALGS 的选点名单，每张图都不少于 20 个，位置来自 2026-12 的新地图。
// 名字是游戏简体中文版里的官方叫法，照着开局「空降地点」画面核对的；
// 标了「自拟」的 8 个是 ALGS 另外加的点，游戏地图上没有标名字，中文是我们起的。
// 天钩在游戏里是一个地名，ALGS 分成东西两个，所以加了方位。
var LandingMaps = []LandingMap{
	{ID: "worlds-edge", Name: "世界尽头", Spots: []LandingSpot{
		{"skyhook-east", "天钩东", 41.7, 19.3},
		{"skyhook-west", "天钩西", 25.0, 23.8},
		{"countdown", "倒计时", 29.2, 34.8},
		{"fissure", "岩浆裂隙", 17.2, 39.4},
		{"big-maude", "大改装店", 34.7, 45.1},
		{"mirage", "幻象三连", 17.5, 52.3},
		{"staging", "工作台", 31.8, 59.5},
		{"thermal", "终点站", 24.5, 74.0},
		{"harvester", "收割机", 49.6, 59.9},
		{"tree", "树聚落", 41.8, 83.0},
		{"sorting", "分拣工厂", 58.5, 73.7},
		{"launch-site", "发射场", 55.5, 89.3},
		{"dome", "穹顶", 71.8, 92.2},
		{"stacks", "叠加", 78.1, 80.1},
		{"geyser", "间歇泉", 75.5, 59.4},
		{"fragment", "碎片", 67.5, 47.0},
		{"monument", "纪念碑", 51.6, 41.6},
		{"war-camp", "战争营地", 52.4, 23.0},
		{"epicenter", "震中", 65.6, 29.5},
		{"east-village", "东村", 72.1, 19.9},
		{"overlook", "俯瞰点", 81.8, 39.3},
	}},
	{ID: "olympus", Name: "奥林匹斯", Spots: []LandingSpot{
		{"carrier", "运输船", 26.0, 29.2},
		{"stabilizer", "稳定器", 36.8, 18.5},
		{"rift", "裂隙", 64.8, 27.0},
		{"oasis", "绿洲", 19.8, 39.3},
		{"fight-night", "激战之夜", 39.3, 31.3},
		{"power-grid", "电网", 50.3, 27.8},
		{"turbine", "涡轮机", 37.1, 42.1},
		{"gravity-engine", "重力引擎", 59.5, 43.3},
		{"gardens", "花园", 75.0, 44.1},
		{"clinic", "医务室", 87.4, 46.7},
		{"estates", "不动产", 31.9, 53.1},
		{"hammond", "哈蒙德实验室", 51.5, 54.9},
		{"grow-towers", "栽培塔", 77.1, 57.4},
		{"dockyard", "船厂", 17.2, 56.2},
		{"terminal", "终端", 44.5, 66.8},
		{"hydroponics", "水培区", 20.8, 70.7},
		{"phase-driver", "相位驱动器", 37.8, 79.8},
		{"solar-array", "太阳能电池阵列", 60.7, 73.0},
		{"somers", "萨默斯大学", 80.0, 73.2},
		{"bonsai", "盆栽广场", 54.0, 89.8},
		{"icarus", "伊卡洛斯", 68.2, 85.7},
		{"elysium", "极乐世界", 87.7, 33.4},
	}},
	{ID: "edistrict", Name: "电力区", Spots: []LandingSpot{
		{"resort", "度假村", 18.6, 18.8},
		{"lotus", "莲花", 44.7, 18.7},
		{"dam", "发电大坝", 63.1, 21.9},
		{"boardwalk", "木板路", 14.7, 35.4},
		{"city-hall", "市政厅", 32.1, 39.8},
		{"riverside", "河畔", 49.1, 33.6}, // 自拟
		{"galleria", "商业区", 63.5, 35.7},
		{"angels-atrium", "天使中庭", 70.7, 50.0}, // 自拟
		{"heights", "高地", 81.3, 36.6},
		{"blossom", "鲜花大道", 11.5, 52.5},
		{"neon-square", "霓虹广场", 24.1, 55.0},
		{"energy-bank", "能量银行", 52.9, 45.3},
		{"slums", "贫民窟", 65.8, 62.5}, // 自拟
		{"stadium", "体育场", 78.7, 63.3},
		{"street-market", "街头市场", 25.3, 72.5},
		{"viaduct", "高架桥", 32.7, 79.0},
		{"draft-point", "吃水点", 40.7, 66.5},
		{"shipyard", "造船厂拱廊", 45.0, 91.3},
		{"old-town", "古镇", 63.8, 90.1},
		{"humbert", "亨伯特实验室", 70.4, 79.4},
	}},
	{ID: "storm-point", Name: "风暴点", Spots: []LandingSpot{
		{"checkpoint", "检查点", 30.8, 32.4},
		{"ferrari", "法拉利", 37.8, 22.9}, // 自拟
		{"north-pad", "北部平台", 24.0, 14.6},
		{"downed-beast", "击倒的野兽", 14.8, 30.0},
		{"mill", "磨坊", 12.1, 48.6},
		{"bean", "豆子", 24.5, 56.6}, // 自拟
		{"cenote", "天然洞穴", 17.8, 70.6},
		{"barometer", "气压计", 36.1, 70.1},
		{"ceto", "刻托站", 37.2, 50.1},
		{"cascades", "大瀑布", 50.7, 39.4},
		{"command", "指挥中心", 67.3, 31.3},
		{"wall", "高墙", 54.6, 15.2},
		{"zeus", "宙斯站", 78.9, 8.3},
		{"lightning-rod", "避雷针", 80.8, 23.0},
		{"cliffside", "悬崖边", 90.3, 37.9}, // 自拟
		{"storm-catcher", "风暴捕手", 75.5, 38.6},
		{"launch-pad", "发射台", 76.1, 62.9},
		{"devastated-coast", "毁灭海岸", 81.3, 73.7},
		{"echo-hq", "埃科总部", 65.5, 82.2},
		{"coastal-camp", "海岸营地", 51.5, 85.4},
		{"pylon", "塔", 59.1, 67.2},
		{"jurassic", "侏罗纪", 48.7, 58.3},       // 自拟
		{"mountain-lift", "山地缆车", 60.0, 47.3}, // 自拟
	}},
}

// LandingMapByID 按编号找地图，没有返回 nil。
func LandingMapByID(id string) *LandingMap {
	for i := range LandingMaps {
		if LandingMaps[i].ID == id {
			return &LandingMaps[i]
		}
	}
	return nil
}

// HasSpot 判断这张图有没有这个落点。
func (m *LandingMap) HasSpot(id string) bool {
	for _, spot := range m.Spots {
		if spot.ID == id {
			return true
		}
	}
	return false
}
