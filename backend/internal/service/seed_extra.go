package service

import (
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

// SeedExtraDemo 在已有演示库上补齐到 20 支战队与 60 名玩家，并补充测试维护员。
// 幂等：按战队名/用户名去重，可安全重复调用。
//
// ops / ops2 是 maintainer（管理维护员）而不是 admin：演示环境里用它们验证
// 「能进后台维护、但不能改别人角色、不能删用户」这条分界线。
func SeedExtraDemo(svc *Service) error {
	hash, err := bcrypt.GenerateFromPassword([]byte("apexnexus2026"), bcrypt.DefaultCost)
	if err != nil {
		return err
	}

	type playerSpec struct {
		username string
		position model.Position
		tier     string
		rp       int
	}
	type teamSpec struct {
		name    string
		tag     string
		logo    string
		desc    string
		players [3]playerSpec
	}

	teams := []teamSpec{
		{"Solar Flare", "SF", "/assets/teams/solstice-squad.svg", "正午火力覆盖，擅长中远距离压制。", [3]playerSpec{
			{"solar_ace", model.PosAssault, "Master", 15400},
			{"solar_void", model.PosRecon, "Diamond", 12100},
			{"solar_mend", model.PosSupport, "Master", 14700},
		}},
		{"Night Owls", "NO", "/assets/teams/void-syndicate.svg", "夜场固定队，擅长圈边运营。", [3]playerSpec{
			{"night_owl", model.PosController, "Master", 15100},
			{"night_glide", model.PosSkirmisher, "Diamond", 12400},
			{"night_lull", model.PosSupport, "Diamond", 11900},
		}},
		{"Bassline", "BL", "/assets/teams/crimson-circuit.svg", "节奏型队伍，转点速度快。", [3]playerSpec{
			{"bass_drop", model.PosSkirmisher, "Diamond", 12800},
			{"bass_tone", model.PosAssault, "Diamond", 12500},
			{"bass_wave", model.PosController, "Platinum", 9800},
		}},
		{"Hologram", "HG", "/assets/teams/polar-echo.svg", "信息位专精，擅长反打。", [3]playerSpec{
			{"holo_scan", model.PosRecon, "Master", 14900},
			{"holo_shift", model.PosSkirmisher, "Diamond", 12300},
			{"holo_fix", model.PosSupport, "Diamond", 11800},
		}},
		{"Mirage Unit", "MU", "/assets/teams/neon-wraiths.svg", "假动作与拉扯见长。", [3]playerSpec{
			{"mirage_main", model.PosAssault, "Master", 15200},
			{"mirage_copy", model.PosController, "Diamond", 12200},
			{"mirage_echo", model.PosSupport, "Diamond", 11700},
		}},
		{"Iron Lotus", "IL", "/assets/teams/iron-protocol.svg", "稳扎稳打，决赛圈处理细腻。", [3]playerSpec{
			{"lotus_root", model.PosController, "Master", 15600},
			{"lotus_blade", model.PosAssault, "Master", 14800},
			{"lotus_calm", model.PosSupport, "Diamond", 12000},
		}},
		{"Static Bloom", "SB", "/assets/teams/solstice-squad.svg", "新赛季黑马，枪法上限高。", [3]playerSpec{
			{"static_amp", model.PosAssault, "Diamond", 12600},
			{"static_fern", model.PosRecon, "Diamond", 12100},
			{"static_petal", model.PosSupport, "Platinum", 9600},
		}},
		{"Wraithline", "WL", "/assets/teams/neon-wraiths.svg", "虚空系队伍，切入极具侵略性。", [3]playerSpec{
			{"wraithline", model.PosSkirmisher, "Apex Predator", 20100},
			{"wraith_echo", model.PosAssault, "Master", 14900},
			{"wraith_veil", model.PosSupport, "Master", 14500},
		}},
		{"Redline", "RL", "/assets/teams/crimson-circuit.svg", "高压推进，擅长打乱对手节奏。", [3]playerSpec{
			{"redline", model.PosAssault, "Master", 15700},
			{"red_shift", model.PosSkirmisher, "Diamond", 12700},
			{"red_guard", model.PosController, "Diamond", 11900},
		}},
		{"Cold Front", "CF", "/assets/teams/polar-echo.svg", "极地运营流，耐性极强。", [3]playerSpec{
			{"coldfront", model.PosController, "Master", 15000},
			{"cold_snap", model.PosRecon, "Diamond", 12300},
			{"cold_wall", model.PosSupport, "Diamond", 11600},
		}},
		{"Echo Nine", "E9", "/assets/teams/void-syndicate.svg", "九号协议，复盘驱动。", [3]playerSpec{
			{"echo_nine", model.PosRecon, "Master", 15300},
			{"echo_five", model.PosAssault, "Diamond", 12800},
			{"echo_one", model.PosSupport, "Diamond", 12000},
		}},
		{"Triad", "TR", "/assets/teams/solstice-squad.svg", "三人三色，阵容灵活。", [3]playerSpec{
			{"triad_alpha", model.PosAssault, "Diamond", 12500},
			{"triad_beta", model.PosController, "Diamond", 12100},
			{"triad_gamma", model.PosSupport, "Platinum", 9900},
		}},
		{"Overclock", "OC", "/assets/teams/iron-protocol.svg", "高频转点，比赛中节奏最快。", [3]playerSpec{
			{"overclock", model.PosSkirmisher, "Master", 15500},
			{"over_boost", model.PosRecon, "Diamond", 12400},
			{"over_clock", model.PosController, "Diamond", 11800},
		}},
		{"Blue Hour", "BH", "/assets/teams/polar-echo.svg", "蓝调时刻，擅长逆风局。", [3]playerSpec{
			{"blue_hour", model.PosRecon, "Master", 15100},
			{"blue_dusk", model.PosAssault, "Diamond", 12600},
			{"blue_dawn", model.PosSupport, "Diamond", 11700},
		}},
	}

	var tournament model.Tournament
	hasTournament := svc.DB.Where("slug = ?", "apexnexus-rookie-ladder").First(&tournament).Error == nil

	created := 0
	for i, spec := range teams {
		var exists int64
		if err := svc.DB.Model(&model.Team{}).Where("name = ?", spec.name).Count(&exists).Error; err != nil {
			return err
		}
		if exists > 0 {
			continue
		}

		var captain *model.User
		for j, player := range spec.players {
			var user model.User
			err := svc.DB.Where("username = ?", player.username).First(&user).Error
			if err != nil {
				user = model.User{
					ID:           uuid.NewString(),
					Username:     player.username,
					Email:        strings.ToLower(player.username) + "@apexnexus.gg",
					PasswordHash: string(hash),
					Role:         model.RolePlayer,
					EAID:         strings.ReplaceAll(player.username, "_", " "),
					SteamID:      fmt.Sprintf("7656119%09d", 42000+i*7+j),
					PreferredRoles: model.StringList{
						string(player.position),
					},
					RankTier: player.tier,
					RankRP:   player.rp,
					Bio:      "社区赛测试账号，密码 apexnexus2026。",
				}
				if err := svc.DB.Create(&user).Error; err != nil {
					return err
				}
			}
			if j == 0 {
				captain = &user
			}
		}

		code := fmt.Sprintf("%s%04d", spec.tag, 3000+i)
		team := model.Team{
			ID:          uuid.NewString(),
			Name:        spec.name,
			Tag:         spec.tag,
			LogoURL:     spec.logo,
			Description: spec.desc,
			CaptainID:   captain.ID,
			InviteCode:  code,
			CreatedAt:   time.Now().UTC(),
		}
		if err := svc.DB.Create(&team).Error; err != nil {
			return err
		}
		for j, player := range spec.players {
			var user model.User
			if err := svc.DB.Where("username = ?", player.username).First(&user).Error; err != nil {
				return err
			}
			role := model.MemberMember
			if j == 0 {
				role = model.MemberCaptain
			}
			if err := svc.DB.Create(&model.TeamMember{
				ID:       uuid.NewString(),
				TeamID:   team.ID,
				UserID:   user.ID,
				Role:     role,
				JoinedAt: time.Now().UTC(),
			}).Error; err != nil {
				return err
			}
		}
		if hasTournament {
			var reg int64
			svc.DB.Model(&model.Registration{}).
				Where("tournament_id = ? AND team_id = ?", tournament.ID, team.ID).Count(&reg)
			if reg == 0 {
				if err := svc.DB.Create(&model.Registration{
					ID:           uuid.NewString(),
					TournamentID: tournament.ID,
					TeamID:       team.ID,
					Status:       model.RegConfirmed,
					IsCheckedIn:  true,
					CheckedInAt:  ptrTime(time.Now().UTC()),
				}).Error; err != nil {
					return err
				}
			}
		}
		created++
	}

	// 后台与办赛演示账号：角色不同，能看到的入口也不同。
	//   ops / ops2 → maintainer（能维护，不能改角色/删用户）
	//   caster     → organizer（主播/爱好者，只能管自己申请下来的赛事）
	staffSpecs := []struct {
		name  string
		role  model.Role
		bio   string
		eaTag string
	}{
		{"ops", model.RoleMaintainer, "管理维护员演示账号，密码 apexnexus2026。", "OPS"},
		{"ops2", model.RoleMaintainer, "管理维护员演示账号（二号），密码 apexnexus2026。", "OPS2"},
		{"caster", model.RoleOrganizer, "主播 / 爱好者演示账号：可提交办赛申请并管理自己名下的赛事。", "CASTER"},
	}
	for _, spec := range staffSpecs {
		var existing model.User
		found := svc.DB.Where("username = ?", spec.name).First(&existing).Error == nil
		if found {
			// 老库里这两个账号是 admin，统一收敛成目标角色，保证演示环境角色口径一致。
			if existing.Role != spec.role {
				if err := svc.DB.Model(&existing).Update("role", spec.role).Error; err != nil {
					return err
				}
			}
			continue
		}
		staff := model.User{
			ID:           uuid.NewString(),
			Username:     spec.name,
			Email:        spec.name + "@apexnexus.gg",
			PasswordHash: string(hash),
			Role:         spec.role,
			EAID:         "ApexNexus-" + spec.eaTag,
			RankTier:     "Apex Predator",
			RankRP:       20000,
			Bio:          spec.bio,
		}
		if err := svc.DB.Create(&staff).Error; err != nil {
			return err
		}
	}

	if hasTournament {
		svc.rebuildAllocator(svc.ctx(), tournament.ID)
		svc.syncWaitlistPositions(tournament.ID)
	}
	log.Printf("seed-extra: 新增 %d 支战队；演示账号 referee/admin、ops/ops2 维护、caster 办赛就绪", created)
	return nil
}

func ptrTime(value time.Time) *time.Time { return &value }
