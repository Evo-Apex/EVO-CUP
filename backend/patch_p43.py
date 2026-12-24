import pathlib

# ===== A2: organizer.go OrganizerTournaments =====
p = pathlib.Path("internal/service/organizer.go")
t = p.read_text(encoding="utf-8")
old = '''// 视图统一复用 TournamentDetail：确认数、轮次、冠军等派生字段只在这里维护一份，
// 组织者看到的数字和公开详情页永远一致。某场详情生成失败时直接返回错误，
// 而不是静默跳过 —— 否则工作台会「少一场」，组织者却以为赛事被删了。
func (s *Service) OrganizerTournaments(userID string) ([]*TournamentView, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	var tournaments []model.Tournament
	if err := s.DB.Where("created_by = ?", userID).
		Order("starts_at DESC").
		Find(&tournaments).Error; err != nil {
		return nil, err
	}
	views := make([]*TournamentView, 0, len(tournaments))
	for i := range tournaments {
		view, _, err := s.TournamentDetail(tournaments[i].ID, userID)
		if err != nil {
			return nil, err
		}
		views = append(views, view)
	}
	return views, nil
}'''
new = '''// 波 P43 起与公开列表共享 listTournamentViews（确认数、轮次、冠军等派生
// 字段口径不变）：之前逐场 TournamentDetail，N 场 = N 次全量详情构建，
// 组织者工作台每刷一次就把每场的报名/候补/冠军/ELO 全算一遍。
func (s *Service) OrganizerTournaments(userID string) ([]*TournamentView, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, Unauthorized("请先登录")
	}
	var tournaments []model.Tournament
	if err := s.DB.Where("created_by = ?", userID).
		Order("starts_at DESC").
		Find(&tournaments).Error; err != nil {
		return nil, err
	}
	return s.listTournamentViews(tournaments, false)
}'''
assert old in t, "A2"
t = t.replace(old, new, 1)
p.write_text(t, encoding="utf-8")
print("A2 organizer")

# ===== B: tournament_captain.go autoRegisterCaptainTeam =====
p = pathlib.Path("internal/service/tournament_captain.go")
t = p.read_text(encoding="utf-8")
old = '''	for _, teamID := range teamIDs {
		var count int64
		if err := s.DB.Model(&model.Registration{}).
			Where("tournament_id = ? AND team_id = ?", t.ID, teamID).
			Count(&count).Error; err == nil && count > 0 {
			continue
		}
		if _, regErr := s.adminRegisterTeam(&user, t.ID, teamID, ""); regErr != nil {
			log.Printf("captain: auto-register team %s into %s: %v", t.ID, teamID, regErr)
		}
	}'''
new = '''	// 波 P43：已报名判定一次 IN 查完（之前逐队一次 COUNT）。
	registered := map[string]bool{}
	var existing []model.Registration
	if err := s.DB.Select("team_id").
		Where("tournament_id = ? AND team_id IN ?", t.ID, teamIDs).
		Find(&existing).Error; err == nil {
		for _, r := range existing {
			registered[r.TeamID] = true
		}
	}
	for _, teamID := range teamIDs {
		if registered[teamID] {
			continue
		}
		if _, regErr := s.adminRegisterTeam(&user, t.ID, teamID, ""); regErr != nil {
			log.Printf("captain: auto-register team %s into %s: %v", teamID, t.ID, regErr)
		}
	}'''
assert old in t, "B"
t = t.replace(old, new, 1)
p.write_text(t, encoding="utf-8")
print("B captain")

# ===== C: tournament.go syncWaitlistPositions =====
p = pathlib.Path("internal/service/tournament.go")
t = p.read_text(encoding="utf-8")
old = '''func (s *Service) syncWaitlistPositions(tournamentID string) {
	// 队伍候补：按分配器的实时队列顺序镜像。
	if snap, err := s.Alloc.Snapshot(s.ctx(), tournamentID); err == nil {
		for i, teamID := range snap.Waitlist {
			s.DB.Model(&model.Registration{}).
				Where("tournament_id = ? AND team_id = ? AND status = ?", tournamentID, teamID, model.RegWaitlist).
				Update("waitlist_pos", i+1)
		}
	}
	// 单人候补（波 P24）不走分配器：按提交顺序重排。
	var soloWaitlist []model.Registration
	s.DB.Where("tournament_id = ? AND solo = ? AND status = ?", tournamentID, true, model.RegWaitlist).
		Order("created_at ASC").Find(&soloWaitlist)
	for i := range soloWaitlist {
		s.DB.Model(&model.Registration{}).
			Where("id = ?", soloWaitlist[i].ID).
			Update("waitlist_pos", i+1)
	}
}'''
new = '''func (s *Service) syncWaitlistPositions(tournamentID string) {
	// 波 P43：两条路径都从逐行 UPDATE 改成单条 CASE WHEN 批量 UPDATE
	// （报名变动是热路径，候补名单多时原来是 N 次往返）。
	// 队伍候补：按分配器的实时队列顺序镜像。
	if snap, err := s.Alloc.Snapshot(s.ctx(), tournamentID); err == nil && len(snap.Waitlist) > 0 {
		caseExpr := "CASE team_id"
		caseArgs := make([]interface{}, 0, len(snap.Waitlist)*2)
		for i, teamID := range snap.Waitlist {
			caseExpr += " WHEN ? THEN ?"
			caseArgs = append(caseArgs, teamID, i+1)
		}
		caseExpr += " END"
		s.DB.Model(&model.Registration{}).
			Where("tournament_id = ? AND team_id IN ? AND status = ?", tournamentID, snap.Waitlist, model.RegWaitlist).
			Update("waitlist_pos", gorm.Expr(caseExpr, caseArgs...))
	}
	// 单人候补（波 P24）不走分配器：按提交顺序重排。
	var soloWaitlist []model.Registration
	s.DB.Where("tournament_id = ? AND solo = ? AND status = ?", tournamentID, true, model.RegWaitlist).
		Order("created_at ASC").Find(&soloWaitlist)
	if len(soloWaitlist) > 0 {
		caseExpr := "CASE id"
		caseArgs := make([]interface{}, 0, len(soloWaitlist)*2)
		ids := make([]string, 0, len(soloWaitlist))
		for i := range soloWaitlist {
			caseExpr += " WHEN ? THEN ?"
			caseArgs = append(caseArgs, soloWaitlist[i].ID, i+1)
			ids = append(ids, soloWaitlist[i].ID)
		}
		caseExpr += " END"
		s.DB.Model(&model.Registration{}).
			Where("id IN ?", ids).
			Update("waitlist_pos", gorm.Expr(caseExpr, caseArgs...))
	}
}'''
assert old in t, "C"
t = t.replace(old, new, 1)
p.write_text(t, encoding="utf-8")
print("C waitlist")

# ===== D: role_admin.go EnsureBuiltinRoleRows =====
p = pathlib.Path("internal/service/role_admin.go")
t = p.read_text(encoding="utf-8")
old = '''	seeded := 0
	for _, definition := range builtinRoleDefinitions() {
		var count int64
		if err := s.DB.Model(&model.RoleDefinition{}).
			Where("key = ?", definition.Key).
			Count(&count).Error; err != nil {
			log.Printf("roles: 补种内置角色 %s 失败: %v", definition.Key, err)
			continue
		}
		if count > 0 {'''
new = '''	seeded := 0
	// 波 P43：存在性一次 IN 查完（启动路径，之前逐角色一次 COUNT）。
	presentKeys := map[string]bool{}
	definitions := builtinRoleDefinitions()
	allKeys := make([]string, 0, len(definitions))
	for _, d := range definitions {
		allKeys = append(allKeys, d.Key)
	}
	var existingKeys []string
	if err := s.DB.Model(&model.RoleDefinition{}).
		Where("key IN ?", allKeys).Pluck("key", &existingKeys).Error; err == nil {
		for _, k := range existingKeys {
			presentKeys[k] = true
		}
	}
	for _, definition := range definitions {
		if presentKeys[definition.Key] {'''
assert old in t, "D"
t = t.replace(old, new, 1)
p.write_text(t, encoding="utf-8")
print("D roles")