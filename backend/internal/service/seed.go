package service

import (
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

// SeedDemo 写入一套可直接演示的数据：管理员 + 6 支三人队 + 一场进行中的赛点制赛事。
// 幂等：已存在同名管理员则直接跳过。
func SeedDemo(svc *Service) error {
	var count int64
	if err := svc.DB.Model(&model.User{}).Count(&count).Error; err != nil {
		return err
	}
	if count > 0 {
		log.Println("seed: 数据库已有数据，跳过演示数据写入")
		return nil
	}

	hash, err := bcrypt.GenerateFromPassword([]byte("apexnexus2026"), bcrypt.DefaultCost)
	if err != nil {
		return err
	}

	now := time.Now().UTC()

	admin := &model.User{
		ID:           uuid.NewString(),
		Username:     "referee",
		Email:        "referee@apexnexus.gg",
		PasswordHash: string(hash),
		Role:         model.RoleAdmin,
		EAID:         "ApexNexus-Ref",
		RankTier:     "Apex Predator",
		RankRP:       20000,
		PreferredRoles: model.StringList{
			string(model.PosController),
		},
		Bio: "官方裁判账号，负责录分与赛程推进。",
	}
	if err := svc.DB.Create(admin).Error; err != nil {
		return err
	}

	type seedTeam struct {
		name    string
		tag     string
		logo    string
		desc    string
		players []struct {
			username string
			pos      model.Position
			tier     string
			rp       int
		}
	}

	teams := []seedTeam{
		{
			name: "Neon Wraiths", tag: "NW", logo: "/assets/teams/neon-wraiths.svg",
			desc: "以高速切入与残局收割著称的老牌三人组。",
			players: []struct {
				username string
				pos      model.Position
				tier     string
				rp       int
			}{
				{"wraith_king", model.PosSkirmisher, "Apex Predator", 21450},
				{"bangalore_ace", model.PosAssault, "Master", 15200},
				{"lifeline_luv", model.PosSupport, "Master", 14880},
			},
		},
		{
			name: "Iron Protocol", tag: "IP", logo: "/assets/teams/iron-protocol.svg",
			desc: "极致控图流，擅长圈边卡点与信息压制。",
			players: []struct {
				username string
				pos      model.Position
				tier     string
				rp       int
			}{
				{"catalyst_main", model.PosController, "Master", 16120},
				{"seer_scope", model.PosRecon, "Diamond", 12400},
				{"newcastle_wall", model.PosSupport, "Master", 15010},
			},
		},
		{
			name: "Solstice Squad", tag: "SS", logo: "/assets/teams/solstice-squad.svg",
			desc: "刚组建的上升期队伍，枪法凶悍但协同仍在磨合。",
			players: []struct {
				username string
				pos      model.Position
				tier     string
				rp       int
			}{
				{"octane_rush", model.PosSkirmisher, "Diamond", 11800},
				{"horizon_drift", model.PosRecon, "Diamond", 11050},
				{"gibby_dome", model.PosSupport, "Platinum", 8600},
			},
		},
		{
			name: "Void Syndicate", tag: "VS", logo: "/assets/teams/void-syndicate.svg",
			desc: "赛点制经验丰富，擅长拖到后期吃鸡。",
			players: []struct {
				username string
				pos      model.Position
				tier     string
				rp       int
			}{
				{"ash_blade", model.PosAssault, "Apex Predator", 19800},
				{"vantage_eye", model.PosRecon, "Master", 14600},
				{"maggie_ram", model.PosAssault, "Master", 14100},
			},
		},
		{
			name: "Crimson Circuit", tag: "CC", logo: "/assets/teams/crimson-circuit.svg",
			desc: "路人王拼盘，个人能力突出。",
			players: []struct {
				username string
				pos      model.Position
				tier     string
				rp       int
			}{
				{"fuse_boom", model.PosAssault, "Diamond", 12200},
				{"crypto_drone", model.PosRecon, "Diamond", 11700},
				{"loba_loot", model.PosSupport, "Platinum", 9200},
			},
		},
		{
			name: "Polar Echo", tag: "PE", logo: "/assets/teams/polar-echo.svg",
			desc: "新赛季黑马，节奏极快。",
			players: []struct {
				username string
				pos      model.Position
				tier     string
				rp       int
			}{
				{"valkyrie_sky", model.PosSkirmisher, "Master", 15300},
				{"wattson_fence", model.PosController, "Diamond", 12600},
				{"conduit_charge", model.PosSupport, "Diamond", 11950},
			},
		},
	}

	type seededTeam struct {
		team    *model.Team
		captain *model.User
	}
	created := make([]seededTeam, 0, len(teams))

	for _, spec := range teams {
		var captain *model.User
		for i, p := range spec.players {
			user := &model.User{
				ID:           uuid.NewString(),
				Username:     p.username,
				Email:        strings.ToLower(p.username) + "@apexnexus.gg",
				PasswordHash: string(hash),
				Role:         model.RolePlayer,
				EAID:         strings.Title(strings.ReplaceAll(p.username, "_", " ")),
				SteamID:      fmt.Sprintf("7656119%09d", len(p.username)*7919+i),
				PreferredRoles: model.StringList{
					string(p.pos),
				},
				RankTier: p.tier,
				RankRP:   p.rp,
				Bio:      "社区赛常驻选手。",
			}
			if err := svc.DB.Create(user).Error; err != nil {
				return err
			}
			if i == 0 {
				captain = user
			}
		}

		team := &model.Team{
			ID:          uuid.NewString(),
			Name:        spec.name,
			Tag:         spec.tag,
			LogoURL:     spec.logo,
			Description: spec.desc,
			CaptainID:   captain.ID,
			InviteCode:  spec.tag + "7X9Q"[:4],
		}
		if err := svc.DB.Create(team).Error; err != nil {
			return err
		}
		for i, p := range spec.players {
			var user model.User
			if err := svc.DB.First(&user, "username = ?", p.username).Error; err != nil {
				return err
			}
			role := model.MemberMember
			if i == 0 {
				role = model.MemberCaptain
			}
			if err := svc.DB.Create(&model.TeamMember{
				ID:       uuid.NewString(),
				TeamID:   team.ID,
				UserID:   user.ID,
				Role:     role,
				JoinedAt: now,
			}).Error; err != nil {
				return err
			}
		}
		created = append(created, seededTeam{team: team, captain: captain})
	}

	// 一场进行中的赛点制赛事：已有 3 局战绩。
	ongoing := &model.Tournament{
		ID:                  uuid.NewString(),
		Slug:                "apexnexus-community-cup-s1",
		Title:               "ApexNexus 社区杯 S1 · 赛点制",
		Description:         "20 队上限的社区赛，赛点门槛 50 分，达标后吃鸡即夺冠。",
		CoverURL:            "/assets/covers/community-cup.jpg",
		StartsAt:            now.Add(-40 * time.Minute),
		CheckinOpensAt:      now.Add(-70 * time.Minute),
		CheckinClosesAt:     now.Add(-45 * time.Minute),
		MaxTeams:            20,
		Format:              model.FormatMatchPoint,
		MatchPointThreshold: 50,
		KillsCapPerMatch:    0,
		TotalMatches:        8,
		RoomCode:            "AXN-S1-8842",
		Status:              model.TStatusOngoing,
		CreatedBy:           admin.ID,
	}
	if err := svc.DB.Create(ongoing).Error; err != nil {
		return err
	}

	for i, item := range created {
		reg := &model.Registration{
			ID:           uuid.NewString(),
			TournamentID: ongoing.ID,
			TeamID:       item.team.ID,
			Status:       model.RegConfirmed,
			IsCheckedIn:  true,
			CheckedInAt:  &now,
		}
		_ = i
		if err := svc.DB.Create(reg).Error; err != nil {
			return err
		}
	}

	maps := []string{"World's Edge", "Storm Point", "Olympus"}
	placements := [][]int{
		{1, 3, 6, 2, 5, 4},
		{2, 1, 4, 3, 6, 5},
		{3, 2, 1, 5, 4, 6},
	}
	kills := [][]int{
		{9, 5, 3, 7, 2, 4},
		{6, 11, 2, 4, 3, 1},
		{4, 8, 10, 3, 2, 5},
	}
	rules := tournamentRules(ongoing)

	for m := 0; m < 3; m++ {
		startedAt := ongoing.StartsAt.Add(time.Duration(m) * 12 * time.Minute)
		finishedAt := startedAt.Add(10 * time.Minute)
		match := &model.Match{
			ID:           uuid.NewString(),
			TournamentID: ongoing.ID,
			MatchNumber:  m + 1,
			MapName:      maps[m%len(maps)],
			Status:       model.MatchCompleted,
			StartedAt:    &startedAt,
			FinishedAt:   &finishedAt,
		}
		if err := svc.DB.Create(match).Error; err != nil {
			return err
		}
		for i, item := range created {
			placement := placements[m][i]
			kill := kills[m][i]
			result := &model.MatchResult{
				ID:           uuid.NewString(),
				MatchID:      match.ID,
				TournamentID: ongoing.ID,
				TeamID:       item.team.ID,
				Placement:    placement,
				Kills:        kill,
				Points:       rules.Points(placement, kill),
			}
			if err := svc.DB.Create(result).Error; err != nil {
				return err
			}
		}
	}

	// 一场开放报名的常规积分赛事。
	upcoming := &model.Tournament{
		ID:               uuid.NewString(),
		Slug:             "apexnexus-rookie-ladder",
		Title:            "ApexNexus 新人阶梯赛 · 积分制",
		Description:      "面向钻石以下玩家的 6 局积分赛，前 20 队锁定名额，其余进入候补队列。",
		CoverURL:         "/assets/covers/rookie-ladder.jpg",
		StartsAt:         now.Add(26 * time.Hour),
		CheckinOpensAt:   now.Add(26*time.Hour - checkinLead),
		CheckinClosesAt:  now.Add(26*time.Hour - checkinCutoff),
		MaxTeams:         20,
		Format:           model.FormatPoints,
		KillsCapPerMatch: 0,
		TotalMatches:     6,
		RoomCode:         "AXN-RK-2210",
		Status:           model.TStatusRegistering,
		CreatedBy:        admin.ID,
	}
	if err := svc.DB.Create(upcoming).Error; err != nil {
		return err
	}
	for _, item := range created[:3] {
		if err := svc.DB.Create(&model.Registration{
			ID:           uuid.NewString(),
			TournamentID: upcoming.ID,
			TeamID:       item.team.ID,
			Status:       model.RegConfirmed,
		}).Error; err != nil {
			return err
		}
	}

	// 额外的赛程，让日历/赛事矩阵有真实的月度分布。
	extras := []struct {
		title     string
		slug      string
		desc      string
		cover     string
		offset    time.Duration
		format    model.Format
		maxTeams  int
		total     int
		threshold int
		room      string
		status    model.TournamentStatus
		teams     int
	}{
		{"霓虹突袭杯 · 夜场", "neon-blitz-night", "夜场快节奏积分赛，6 局定胜负。", "/assets/covers/community-cup.jpg", 72 * time.Hour, model.FormatPoints, 20, 6, 0, "AXN-NB-3341", model.TStatusRegistering, 4},
		{"峡谷邀请赛 · 大师组", "canyon-invitational", "面向大师段位的邀请赛，赛点门槛 55。", "/assets/covers/legends-lineup.jpg", 8 * 24 * time.Hour, model.FormatMatchPoint, 20, 8, 55, "AXN-CI-7719", model.TStatusRegistering, 3},
		{"赛点之夜 #07", "matchpoint-night-07", "8 局赛点制，达标吃鸡即夺冠。", "/assets/covers/community-cup.jpg", 12 * 24 * time.Hour, model.FormatMatchPoint, 16, 8, 50, "AXN-MP-0712", model.TStatusRegistering, 2},
		{"周末闪击战 · 已结束", "weekend-blitz-finished", "上周末的 4 局积分赛，冠军已产生。", "/assets/covers/rookie-ladder.jpg", -5 * 24 * time.Hour, model.FormatPoints, 8, 4, 0, "AXN-WB-5508", model.TStatusFinished, 4},
	}
	for _, spec := range extras {
		start := now.Add(spec.offset)
		tour := &model.Tournament{
			ID:                  uuid.NewString(),
			Slug:                spec.slug,
			Title:               spec.title,
			Description:         spec.desc,
			CoverURL:            spec.cover,
			StartsAt:            start,
			CheckinOpensAt:      start.Add(-checkinLead),
			CheckinClosesAt:     start.Add(-checkinCutoff),
			MaxTeams:            spec.maxTeams,
			Format:              spec.format,
			TotalMatches:        spec.total,
			MatchPointThreshold: spec.threshold,
			RoomCode:            spec.room,
			Status:              spec.status,
			CreatedBy:           admin.ID,
		}
		if spec.status == model.TStatusFinished {
			tour.ChampionTeamID = created[1].team.ID
		}
		if err := svc.DB.Create(tour).Error; err != nil {
			return err
		}
		n := spec.teams
		if n > len(created) {
			n = len(created)
		}
		for _, item := range created[:n] {
			checked := spec.status != model.TStatusRegistering
			reg := &model.Registration{
				ID:           uuid.NewString(),
				TournamentID: tour.ID,
				TeamID:       item.team.ID,
				Status:       model.RegConfirmed,
				IsCheckedIn:  checked,
			}
			if checked {
				reg.CheckedInAt = &now
			}
			if err := svc.DB.Create(reg).Error; err != nil {
				return err
			}
		}
	}

	// 两张求组队卡片，方便演示 LFT 大厅。
	lftUsers := []struct {
		username string
		note     string
		role     model.Position
	}{
		{"solo_runner", "突击位，可打残局，晚上 8 点后在线。", model.PosAssault},
		{"support_main", "专精支援位，会打信息战，接受指挥。", model.PosSupport},
	}
	for _, spec := range lftUsers {
		var user model.User
		if err := svc.DB.First(&user, "username = ?", spec.username).Error; err == nil {
			continue
		}
		user = model.User{
			ID:             uuid.NewString(),
			Username:       spec.username,
			Email:          spec.username + "@apexnexus.gg",
			PasswordHash:   string(hash),
			Role:           model.RolePlayer,
			EAID:           spec.username,
			PreferredRoles: model.StringList{string(spec.role)},
			RankTier:       "Diamond",
			RankRP:         12000,
		}
		if err := svc.DB.Create(&user).Error; err != nil {
			return err
		}
		if err := svc.DB.Create(&model.LFTPost{
			ID:             uuid.NewString(),
			UserID:         user.ID,
			Note:           spec.note,
			PreferredRoles: model.StringList{string(spec.role)},
			RankTier:       "Diamond",
			Status:         "open",
		}).Error; err != nil {
			return err
		}
	}

	svc.rebuildAllocator(svc.ctx(), ongoing.ID)
	svc.rebuildAllocator(svc.ctx(), upcoming.ID)

	log.Printf("seed: 演示数据已写入（管理员 referee / apexnexus2026）")
	return nil
}

var _ = gorm.ErrRecordNotFound
