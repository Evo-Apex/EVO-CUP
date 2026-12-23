package service

import (
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/database"
	"github.com/YtMour/ApexNexus/backend/internal/lobby"
	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// 并发确认、扣款必须跨连接提交。在指定测试库中使用本次专属的随机 schema，
// 不读写 public 下已有账号、订单或赛事。
func epTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("EP_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("未指定 EP_TEST_DATABASE_URL")
	}
	u, err := url.Parse(dsn)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") {
		t.Fatal("请使用 PostgreSQL 测试数据库 URL")
	}
	open := func(dsn string) *gorm.DB {
		db, err := database.Open(dsn)
		if err != nil {
			t.Fatal(err)
		}
		pool, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = pool.Close() })
		return db.Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)})
	}
	base := open(dsn)
	schema := "ep_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := base.Exec("DROP SCHEMA " + schema + " CASCADE").Error; err != nil {
			t.Error(err)
		}
	})
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db := open(u.String())
	var current string
	if err := db.Raw("SELECT current_schema()").Scan(&current).Error; err != nil || current != schema {
		t.Fatal("未切换到隔离 schema")
	}
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	return db
}

func TestEPPostgres(t *testing.T) {
	db := epTestDB(t)
	s := &Service{DB: db}
	user := func(t *testing.T, role model.Role) *model.User {
		id := uuid.NewString()
		u := &model.User{ID: id, Username: "ep-" + id[:12], Role: role, Email: id + "@example.invalid", PasswordHash: "disabled"}
		if err := db.Create(u).Error; err != nil {
			t.Fatal(err)
		}
		return u
	}
	admin, player := user(t, model.RoleAdmin), user(t, model.RolePlayer)
	s.SetStoreManagers([]string{admin.ID}, nil)
	check := func(t *testing.T, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	wallet := func(t *testing.T, u *model.User, available, frozen, entries int64) *EPWallet {
		t.Helper()
		w, err := s.EPHistory(u, u.ID, 100, 0)
		check(t, err)
		if w.UserID != u.ID || w.Available != available || w.Frozen != frozen || w.Total != entries || int64(len(w.Items)) != entries {
			t.Fatalf("余额/条数不符，期望 %d/%d，%d 条，实际 %+v", available, frozen, entries, w)
		}
		for _, item := range w.Items {
			if item.UserID != u.ID || item.ActorID != "" || item.AvailableBefore+item.AvailableDelta != item.AvailableAfter ||
				item.FrozenBefore+item.FrozenDelta != item.FrozenAfter {
				t.Fatalf("流水异常 %+v", item)
			}
		}
		return w
	}
	count := func(t *testing.T, table any, where string, arg any, want int64) {
		t.Helper()
		var n int64
		check(t, db.Model(table).Where(where, arg).Count(&n).Error)
		if n != want {
			t.Fatalf("%T 应有 %d 条，实际 %d", table, want, n)
		}
	}
	parallel := func(t *testing.T, n, wantOK int, f func(int) error) {
		t.Helper()
		all := make(chan error, n)
		start := make(chan struct{})
		for i := range n {
			go func() { <-start; all <- f(i) }()
		}
		close(start)
		ok := 0
		for range n {
			if err := <-all; err == nil {
				ok++
			} else if AsAppError(err).Status != 409 {
				t.Errorf("并发异常 %v", err)
			}
		}
		if ok != wantOK {
			t.Fatalf("预期成功 %d 次，实际 %d", wantOK, ok)
		}
	}
	t.Run("账本冻结退款重试", func(t *testing.T) {
		u := user(t, model.RolePlayer)
		wallet(t, u, 0, 0, 0)
		in := EPAdjustment{UserID: u.ID, RequestID: uuid.NewString(), Reason: "赛后补发", Delta: 400}
		parallel(t, 6, 6, func(int) error { _, err := s.AdjustEP(admin, in); return err })
		wallet(t, u, 400, 0, 1)
		count(t, &model.Notification{}, "user_id=?", u.ID, 1)
		count(t, &model.AuditLog{}, "target_id=?", u.ID, 1)
		in.Delta++
		if _, err := s.AdjustEP(admin, in); AsAppError(err).Status != 409 {
			t.Fatal("幂等编号冲突应阻止变更")
		}
		w, err := s.EPHistory(admin, u.ID, 1, 0)
		check(t, err)
		if w.Items[0].ActorID != admin.ID || w.Items[0].Reference != in.RequestID || !w.CanManageEP {
			t.Fatal("缺少管理员追溯信息")
		}
		apply := func(kind string, available, frozen int64) error {
			return db.Transaction(func(tx *gorm.DB) error {
				return s.ChangeEPTx(tx, EPChange{UserID: u.ID, Key: kind, Kind: kind, Reason: "演示订单", AvailableDelta: available, FrozenDelta: frozen})
			})
		}
		check(t, apply("shop_reserve", -250, 250))
		wallet(t, u, 150, 250, 2)
		if err := apply("shop_redeem", -200, 0); AsAppError(err).Status != 409 {
			t.Fatal("不能动用冻结的 EP")
		}
		check(t, apply("shop_redeem", 0, -250))
		w = wallet(t, u, 150, 0, 3)
		if w.Spent != 250 || w.Earned != 400 {
			t.Fatal("消费口径不正确")
		}
		check(t, apply("shop_refund", 250, 0))
		w = wallet(t, u, 400, 0, 4)
		if w.Spent != 0 || w.Earned != 400 {
			t.Fatal("退款被当作收入")
		}
		if err := s.ChangeEPTx(db, EPChange{UserID: u.ID, Key: "bad", Kind: "bad", Reason: "未开事务", AvailableDelta: 5}); err == nil {
			t.Fatal("不能绕过事务")
		}
		stop := errors.New("订单失败")
		err = db.Transaction(func(tx *gorm.DB) error {
			if err := s.ChangeEPTx(tx, EPChange{UserID: u.ID, Key: "rollback", Kind: "shop_redeem", Reason: "模拟失败", AvailableDelta: -5}); err != nil {
				return err
			}
			return stop
		})
		if !errors.Is(err, stop) {
			t.Fatal(err)
		}
		wallet(t, u, 400, 0, 4)
		if err := db.Exec("UPDATE ep_entries SET reason='改动' WHERE user_id=?", u.ID).Error; err == nil {
			t.Fatal("历史流水被修改")
		}
		if err := db.Exec("DELETE FROM ep_entries WHERE user_id=?", u.ID).Error; err == nil {
			t.Fatal("历史流水被删除")
		}
		if err := db.Exec("UPDATE ep_accounts SET frozen=-1 WHERE user_id=?", u.ID).Error; err == nil {
			t.Fatal("负余额缺少数据库约束")
		}
		parallel(t, 12, 4, func(i int) error {
			return db.Transaction(func(tx *gorm.DB) error {
				return s.ChangeEPTx(tx, EPChange{UserID: u.ID, Kind: "shop_redeem", Key: fmt.Sprintf("redeem-%d", i), Reason: "并发扣款", AvailableDelta: -100})
			})
		})
		wallet(t, u, 0, 0, 8)
		check(t, db.Delete(&model.User{}, "id = ?", u.ID).Error)
		archive, err := s.EPHistory(admin, u.ID, 2, 0)
		check(t, err)
		if archive.Total != 8 || archive.UserID != u.ID {
			t.Fatal("注销后仍须保留账单以供复核")
		}
	})
	t.Run("逐局赛果确认和补差", func(t *testing.T) {
		id, err := SeedEPDemoTournament(s, player.ID)
		check(t, err)
		again, err := SeedEPDemoTournament(s, player.ID)
		check(t, err)
		if again != id {
			t.Fatal("重复创建演示赛事")
		}
		preview := func(m *float64) *EPPreview {
			t.Helper()
			p, err := s.PreviewEP(admin, id, m)
			check(t, err)
			return p
		}
		original := preview(nil)
		if original.DefaultMultiplier != 1.5 || original.Multiplier != 1.5 || !original.CanConfirm || len(original.Rows) != 7 || original.Token == "" {
			t.Fatalf("首轮预览有误 %+v", original)
		}
		var winners int
		for _, r := range original.Rows {
			if r.Previous != 0 || r.Delta != r.Points {
				t.Fatal("首轮结算差额有误")
			}
			if r.Rank == 1 {
				winners++
				if r.Points != map[int]int64{8: 180, 6: 135, 2: 45}[r.Games] {
					t.Fatalf("冠军队出场比例错误 %+v", r)
				}
			} else if r.Rank != 2 || r.Points != 165 {
				t.Fatalf("亚军错误 %+v", r)
			}
		}
		if winners != 4 {
			t.Fatal("替补未计入冠军队")
		}
		wallet(t, player, 0, 0, 0)
		// 赛果相同也要感知重新导入，旧预览失效。
		check(t, db.Exec("UPDATE overstat_imports SET updated_at=updated_at+INTERVAL '1 second' WHERE tournament_id=?", id).Error)
		if _, err := s.ConfirmEP(admin, id, EPConfirmation{Token: original.Token}); AsAppError(err).Status != 409 {
			t.Fatal("重新导入后旧预览仍有效")
		}
		valid := preview(nil)
		check(t, db.Exec("UPDATE overstat_players SET user_id=NULL WHERE user_id=?", player.ID).Error)
		if p := preview(nil); p.CanConfirm || len(p.Issues) == 0 {
			t.Fatal("未绑定账号不应发放")
		}
		check(t, db.Exec("UPDATE overstat_players SET user_id=? WHERE overstat_id='9900010000'", player.ID).Error)
		// 无逐局 CSV 时，不能沿用 ELO 估算结果。
		tx := db.Begin()
		check(t, tx.Error)
		check(t, tx.Exec("UPDATE overstat_imports SET data = data - 'games' WHERE tournament_id=?", id).Error)
		test := *s
		test.DB = tx
		blocked, err := test.PreviewEP(admin, id, nil)
		check(t, tx.Rollback().Error)
		check(t, err)
		if blocked.CanConfirm || len(blocked.Issues) == 0 {
			t.Fatal("缺逐局数据仍允许发放")
		}
		parallel(t, 4, 1, func(int) error {
			_, err := s.ConfirmEP(admin, id, EPConfirmation{Token: valid.Token})
			return err
		})
		if entry := wallet(t, player, 180, 0, 1).Items[0]; !strings.Contains(entry.Reason, "倍率 ×1.5") {
			t.Fatal("默认倍率未写入选手流水")
		}
		count(t, &model.EPSettlement{}, "tournament_id=?", id, 1)
		count(t, &model.EPEntry{}, "reference=?", id, 7)
		count(t, &model.Notification{}, "user_id=?", player.ID, 1)
		if p := preview(nil); p.CanConfirm || p.Revision != 1 || len(p.Issues) > 0 {
			t.Fatalf("重复结算 %+v", p)
		}
		if err := db.Exec("DELETE FROM ep_settlements WHERE tournament_id=?", id).Error; err == nil {
			t.Fatal("历史快照不能删除")
		}
		rate := 1.0
		diff := preview(&rate)
		if !diff.CanConfirm || diff.Revision != 1 {
			t.Fatalf("更正预览失败 %+v", diff)
		}
		req := EPConfirmation{Token: diff.Token, Multiplier: &rate}
		if _, err := s.ConfirmEP(admin, id, req); AsAppError(err).Status != 400 {
			t.Fatal("无原因不得更正")
		}
		req.Reason = "修正倍率"
		result, err := s.ConfirmEP(admin, id, req)
		check(t, err)
		if result.Revision != 2 || result.CanConfirm {
			t.Fatalf("更正状态有误 %+v", result)
		}
		if entry := wallet(t, player, 120, 0, 2).Items[0]; !strings.Contains(entry.Reason, req.Reason) {
			t.Fatal("更正原因未写入选手流水")
		}
		count(t, &model.EPEntry{}, "reference=?", id, 14)
		if p := preview(nil); p.Revision != 2 || p.Multiplier != 1 || p.DefaultMultiplier != 1.5 || p.CanConfirm || len(p.Issues) > 0 {
			t.Fatalf("未正确读取第 2 次确认的倍率与最新结果 %+v", p)
		}
		events, err := s.EPEvents(admin)
		check(t, err)
		if len(events) != 1 || events[0].Revision != 2 || events[0].Played != 8 {
			t.Fatalf("赛事列表未展示最新一次结算 %+v", events)
		}
		check(t, db.Transaction(func(tx *gorm.DB) error {
			return s.ChangeEPTx(tx, EPChange{UserID: player.ID, Key: "ep-consume", Kind: "shop_redeem", Reason: "兑换", AvailableDelta: -120})
		}))
		lower := 0.5
		if p := preview(&lower); p.CanConfirm || len(p.Issues) == 0 {
			t.Fatal("已消费时应阻止超额扣回")
		}
		wallet(t, player, 0, 0, 3)
	})
	t.Run("Overstat六局CSV导入和重导", func(t *testing.T) {
		s.Alloc = lobby.NewMemory()
		event := model.Tournament{ID: uuid.NewString(), Slug: "ep-csv", Title: "EP 六局常规赛", CreatedBy: admin.ID,
			StartsAt: time.Now().UTC().Add(-3 * time.Hour), Format: model.FormatPoints, Mode: model.ModeBattleRoyale,
			Status: model.TStatusOngoing, TotalMatches: 6, RewardType: model.RewardTypeEvoPoints}
		check(t, db.Create(&event).Error)
		in := OverstatImportInput{TournamentID: event.ID, Final: true, Teams: map[string]string{}, Players: map[string]string{}}
		for _, name := range []string{"teams", "players", "game1", "game2", "game3", "game4", "game5", "game6"} {
			raw, err := os.ReadFile("../overstat/testdata/" + name + ".csv")
			check(t, err)
			in.Files = append(in.Files, overstat.File{Name: name + ".csv", Text: string(raw)})
		}
		data, _, err := overstat.Parse(in.Files, false)
		check(t, err)
		for i, team := range data.Teams {
			id := uuid.NewString()
			in.Teams[team.Name] = id
			reg := model.Registration{ID: uuid.NewString(), TeamID: id, TournamentID: event.ID, Status: model.RegConfirmed}
			for _, p := range data.Players {
				if p.Team != team.Name {
					continue
				}
				u := user(t, model.RolePlayer)
				in.Players[p.ID] = u.ID
				reg.Roster = append(reg.Roster, model.RosterEntry{UserID: u.ID})
			}
			check(t, db.Create(&model.Team{ID: id, Name: team.Name, Tag: fmt.Sprintf("EP%d", i), InviteCode: id[:8], CaptainID: reg.Roster[0].UserID}).Error)
			check(t, db.Create(&reg).Error)
		}
		_, err = s.ConfirmOverstatImport(admin, in)
		check(t, err)
		p, err := s.PreviewEP(admin, event.ID, nil)
		check(t, err)
		if !p.CanConfirm || p.Revision != 0 || len(p.Rows) != 62 || p.Played != 6 || p.Multiplier != 1 || p.DefaultMultiplier != 1 {
			t.Fatalf("六局 CSV 预览异常：共 %d 名选手，问题 %v", len(p.Rows), p.Issues)
		}
		appearances, short := 0, 0
		for _, r := range p.Rows {
			appearances += r.Games
			if r.Games < p.Played {
				short++
			}
		}
		if appearances != 6*60 || short != 4 {
			t.Fatalf("期望 360 人次、4 人未打满，实际 %d/%d", appearances, short)
		}
		// 首发时偏离默认倍率也要说明，不能只在第二次发放时检查。
		override := 1.25
		special, err := s.PreviewEP(admin, event.ID, &override)
		check(t, err)
		if special.DefaultMultiplier != 1 || special.Multiplier != override || !special.CanConfirm || special.Token == p.Token {
			t.Fatal("未区分默认倍率与实际发放倍率")
		}
		req := EPConfirmation{Token: special.Token, Multiplier: &override}
		for _, invalid := range []string{"", "   ", strings.Repeat("字", 201)} {
			req.Reason = invalid
			if _, err = s.ConfirmEP(admin, event.ID, req); err == nil || AsAppError(err).Status != 400 {
				t.Fatalf("首发调整倍率的原因无效却未拒绝 %v", err)
			}
		}
		count(t, &model.EPSettlement{}, "tournament_id=?", event.ID, 0)
		count(t, &model.EPEntry{}, "reference=?", event.ID, 0)
		req.Reason = "按赛前公告增加周末奖励"
		confirmed, err := s.ConfirmEP(admin, event.ID, req)
		check(t, err)
		if confirmed.DefaultMultiplier != 1 || confirmed.Multiplier != override || confirmed.Revision != 1 {
			t.Fatal("确认后未保留默认及实际倍率")
		}
		total := 5
		_, err = s.UpdateTournament(admin.ID, event.ID, TournamentPatch{TotalMatches: &total})
		expectEPConflict(t, err, "实际已完成 6 局")
		total = 6
		_, err = s.UpdateTournament(admin.ID, event.ID, TournamentPatch{TotalMatches: &total})
		check(t, err)
		row := special.Rows[0]
		entry := wallet(t, &model.User{ID: row.UserID, Role: model.RolePlayer}, row.Points, 0, 1).Items[0]
		for _, text := range []string{"倍率 ×1.25", "默认 ×1", req.Reason} {
			if !strings.Contains(entry.Reason, text) {
				t.Fatalf("选手流水缺少 %s，实际 %s", text, entry.Reason)
			}
		}
		var notice model.Notification
		check(t, db.Where("user_id = ? AND type = ?", row.UserID, "ep_settled").First(&notice).Error)
		if !strings.Contains(notice.Body, req.Reason) {
			t.Fatal("选手通知中没有倍率调整原因")
		}
		if _, err = s.ConfirmEP(admin, event.ID, req); err == nil || AsAppError(err).Status != 409 {
			t.Fatal("同一倍率调整不能重复结算")
		}
		// 一旦已发 EP，重导只写两份总表或边打边导都不能抹掉换人差异。
		var original model.OverstatImport
		check(t, db.First(&original, "tournament_id = ?", event.ID).Error)
		totals := in
		totals.Files, totals.AssumeFull = in.Files[:2], true
		live := in
		live.Final = false
		for _, invalid := range []OverstatImportInput{totals, live} {
			preview, err := s.PreviewOverstatImport(admin, invalid)
			check(t, err)
			if !strings.Contains(strings.Join(preview.Blockers, ""), epSourceIncomplete) {
				t.Fatalf("未提示覆盖已结算的逐局赛果 %v", preview.Blockers)
			}
			_, err = s.ConfirmOverstatImport(admin, invalid)
			expectEPConflict(t, err, epSourceIncomplete)
		}
		// 一队被错误标为站外时，连同导入记录、已重写的积分榜和冠军一起回滚。
		missing := in
		missing.Teams = maps.Clone(in.Teams)
		missing.Teams["Quiet Storm"] = overstatSkipTeam
		_, err = s.ConfirmOverstatImport(admin, missing)
		expectEPConflict(t, err, "重导未通过 EP 核验")
		var retained model.OverstatImport
		check(t, db.First(&retained, "tournament_id = ?", event.ID).Error)
		if !retained.UpdatedAt.Equal(original.UpdatedAt) || retained.Teams["Quiet Storm"] != in.Teams["Quiet Storm"] {
			t.Fatal("不完整赛果覆盖了原终局")
		}
		count(t, &model.MatchResult{}, "tournament_id=?", event.ID, 120)
		_, err = s.ConfirmOverstatImport(admin, in)
		check(t, err)
		again, err := s.PreviewEP(admin, event.ID, nil)
		check(t, err)
		if again.CanConfirm || again.Revision != 1 || again.DefaultMultiplier != 1 || again.Multiplier != override || len(again.Issues) > 0 {
			t.Fatal("同一赛果重导导致重复结算")
		}
		count(t, &model.EPEntry{}, "reference=?", event.ID, 62)
		// 更正总表中的队名后旧指纹已不在当前导入表，仍然只能回原赛事更正。
		corrected := in
		corrected.Teams = maps.Clone(in.Teams)
		corrected.Teams["New Storm"] = in.Teams["Quiet Storm"]
		corrected.Files = append([]overstat.File{}, in.Files...)
		for i := range corrected.Files {
			corrected.Files[i].Text = strings.ReplaceAll(corrected.Files[i].Text, "Quiet Storm", "New Storm")
		}
		_, err = s.ConfirmOverstatImport(admin, corrected)
		check(t, err)
		count(t, &model.OverstatImport{}, "fingerprint=?", original.Fingerprint, 0)
		other := model.Tournament{ID: uuid.NewString(), Slug: "ep-other", Title: "另一场", CreatedBy: admin.ID,
			StartsAt: event.StartsAt, Format: event.Format, Mode: event.Mode, Status: model.TStatusOngoing, RewardType: event.RewardType}
		check(t, db.Create(&other).Error)
		duplicate := in
		duplicate.TournamentID = other.ID
		_, err = s.ConfirmOverstatImport(admin, duplicate)
		expectEPConflict(t, err, epSourceUsed)
		count(t, &model.OverstatImport{}, "tournament_id=?", other.ID, 0)
		// 低倍率可能使参与奖四舍五入为零，解释中仍应保留真实出场记录。
		rate := 0.01
		reduced, err := s.PreviewEP(admin, event.ID, &rate)
		check(t, err)
		_, err = s.ConfirmEP(admin, event.ID, EPConfirmation{Token: reduced.Token, Multiplier: &rate, Reason: "核对低倍率"})
		check(t, err)
		count(t, &model.EPSource{}, "tournament_id=?", event.ID, 2)
		_, err = s.ConfirmOverstatImport(admin, in)
		check(t, err)
		count(t, &model.EPEntry{}, "kind='correction' AND reason LIKE '%无出场记录%' AND reference=?", event.ID, 0)
	})
}
