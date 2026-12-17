package service

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 申诉链路同样只测纯逻辑：理由 / 证据 / 动作归一、资格判定、审核方案、
// 视图拼装都不需要数据库 —— 这样「谁能申诉、什么会 409」可以几毫秒跑完，
// 也不必在 CI 里为这条入口起一个 Postgres。
//
// 真正落库的那一段（锁判罚行 → 查重 → 插入 / 撤销判罚 → 改状态）需要事务，
// 按本仓库的单测约定不在这里伪造：它的正确性由「所有判断都在 buildAppealReviewPlan /
// authorizeAppealCreate 里完成」这一结构保证 —— 能走到事务里的请求，资格与状态必然已经合法。

// TestNormalizeAppealReason 锁死申诉理由：必填、最多 300 个字符（按字符不是字节）。
func TestNormalizeAppealReason(t *testing.T) {
	for _, raw := range []string{"", "   ", "\n\t"} {
		if _, err := normalizeAppealReason(raw); err == nil {
			t.Fatalf("空理由 %q 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
			if !strings.Contains(err.Error(), "申诉理由") {
				t.Fatalf("错误文案要指出申诉理由：%q", err.Error())
			}
		}
	}

	got, err := normalizeAppealReason("  判罚有误，请求复核  ")
	if err != nil {
		t.Fatalf("合法理由不该报错：%v", err)
	}
	if got != "判罚有误，请求复核" {
		t.Fatalf("理由应去首尾空白，got %q", got)
	}

	// 300 个汉字放行、301 个拒绝：列宽是字符数，不是字节数。
	if _, err := normalizeAppealReason(strings.Repeat("影", appealReasonMax)); err != nil {
		t.Fatalf("%d 个汉字应放行：%v", appealReasonMax, err)
	}
	if _, err := normalizeAppealReason(strings.Repeat("影", appealReasonMax+1)); err == nil {
		t.Fatalf("%d 个汉字应拒绝", appealReasonMax+1)
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
}

// TestNormalizeAppealEvidence 锁死证据链接：可选、最多 512 个字符、只限长度。
func TestNormalizeAppealEvidence(t *testing.T) {
	if got, err := normalizeAppealEvidence("   "); err != nil || got != "" {
		t.Fatalf("空证据应原样通过：%q %v", got, err)
	}
	if got, err := normalizeAppealEvidence("  https://img.example.com/a.png  "); err != nil ||
		got != "https://img.example.com/a.png" {
		t.Fatalf("证据应去首尾空白：%q %v", got, err)
	}
	if _, err := normalizeAppealEvidence(strings.Repeat("a", appealEvidenceMax)); err != nil {
		t.Fatalf("%d 字符应放行：%v", appealEvidenceMax, err)
	}
	if _, err := normalizeAppealEvidence(strings.Repeat("a", appealEvidenceMax+1)); err == nil {
		t.Fatal("超过 512 字符应 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
}

// TestNormalizeAppealReviewAction 锁死审核动作：动词 / 过去式 / 中文都归一。
func TestNormalizeAppealReviewAction(t *testing.T) {
	approved := map[string]struct{}{
		"approve": {}, " APPROVED ": {}, "pass": {}, "通过": {},
	}
	for raw := range approved {
		got, err := normalizeAppealReviewAction(raw)
		if err != nil {
			t.Fatalf("normalizeAppealReviewAction(%q) 不该报错：%v", raw, err)
		}
		if got != model.AppealApproved {
			t.Fatalf("normalizeAppealReviewAction(%q) = %q，want approved", raw, got)
		}
	}
	rejected := map[string]struct{}{
		"reject": {}, " Rejected ": {}, "decline": {}, "驳回": {},
	}
	for raw := range rejected {
		got, err := normalizeAppealReviewAction(raw)
		if err != nil {
			t.Fatalf("normalizeAppealReviewAction(%q) 不该报错：%v", raw, err)
		}
		if got != model.AppealRejected {
			t.Fatalf("normalizeAppealReviewAction(%q) = %q，want rejected", raw, got)
		}
	}
	for _, raw := range []string{"", "  ", "pending", "delete"} {
		if _, err := normalizeAppealReviewAction(raw); err == nil {
			t.Fatalf("normalizeAppealReviewAction(%q) 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}
}

// TestNormalizeAppealStatusFilter 锁死队列状态过滤：空 / all 不过滤，其余必须合法。
func TestNormalizeAppealStatusFilter(t *testing.T) {
	for _, raw := range []string{"", "  ", "all", " ALL "} {
		status, has, err := normalizeAppealStatusFilter(raw)
		if err != nil {
			t.Fatalf("normalizeAppealStatusFilter(%q) 不该报错：%v", raw, err)
		}
		if has || status != "" {
			t.Fatalf("normalizeAppealStatusFilter(%q) 应表示不过滤：%q %v", raw, status, has)
		}
	}
	for _, status := range []model.AppealStatus{
		model.AppealPending, model.AppealApproved, model.AppealRejected,
	} {
		got, has, err := normalizeAppealStatusFilter(" " + string(status) + " ")
		if err != nil {
			t.Fatalf("%q 不该报错：%v", status, err)
		}
		if !has || got != status {
			t.Fatalf("%q 应被识别为过滤条件：%q %v", status, got, has)
		}
	}
	for _, raw := range []string{"frozen", "pend", "0"} {
		if _, _, err := normalizeAppealStatusFilter(raw); err == nil {
			t.Fatalf("normalizeAppealStatusFilter(%q) 应该 400", raw)
		} else {
			assertAppErrorStatus(t, err, http.StatusBadRequest)
		}
	}
}

// TestAuthorizeAppealCreate 锁死申诉资格：只有被判罚本人或战队队长可以申诉。
//
// 这条判宽的线上后果：普通队员也能替队伍申诉 → 同一支队出现互相矛盾的申诉；
// 判窄的后果：队长被取消资格后无法申诉 → 只能绕过系统找运营私聊。
func TestAuthorizeAppealCreate(t *testing.T) {
	actor := &model.User{ID: "u-1"}

	// 未登录 / 判罚不存在 / 已撤销：三条整批级拒绝。
	if err := authorizeAppealCreate(nil, &appealPenaltyRow{ID: "p-1"}, nil); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if err := authorizeAppealCreate(actor, nil, nil); err == nil {
		t.Fatal("判罚不存在应该 404")
	} else {
		assertAppErrorStatus(t, err, http.StatusNotFound)
	}
	revoked := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	if err := authorizeAppealCreate(actor, &appealPenaltyRow{
		ID: "p-1", UserID: "u-1", RevokedAt: &revoked,
	}, nil); err == nil {
		t.Fatal("已撤销的判罚应该 409")
	} else {
		assertAppErrorStatus(t, err, http.StatusConflict)
		if !strings.Contains(err.Error(), "撤销") {
			t.Fatalf("拒绝文案要说明判罚已撤销：%q", err.Error())
		}
	}

	// 被判罚本人：可以申诉。
	if err := authorizeAppealCreate(actor, &appealPenaltyRow{ID: "p-1", UserID: "u-1"}, nil); err != nil {
		t.Fatalf("被判罚本人应可申诉：%v", err)
	}
	// 别人：不能替别人的个人判罚申诉。
	if err := authorizeAppealCreate(actor, &appealPenaltyRow{ID: "p-1", UserID: "u-2"}, nil); err == nil {
		t.Fatal("非本人应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}

	// 战队判罚：队长可以申诉、普通队员不可以。
	teamPenalty := &appealPenaltyRow{ID: "p-2", TeamID: "t-1"}
	team := &model.Team{ID: "t-1", CaptainID: "u-1"}
	if err := authorizeAppealCreate(actor, teamPenalty, team); err != nil {
		t.Fatalf("队长应可申诉战队判罚：%v", err)
	}
	memberTeam := &model.Team{ID: "t-1", CaptainID: "u-2"}
	if err := authorizeAppealCreate(actor, teamPenalty, memberTeam); err == nil {
		t.Fatal("普通队员应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}
	// 战队已解散（team 为零值）：不能凭空的 captain_id 通过。
	if err := authorizeAppealCreate(actor, teamPenalty, &model.Team{}); err == nil {
		t.Fatal("战队不存在时应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}
	// 别的战队（ID 对不上）也不能通过：只比较 captain_id 会放过一个退队后加入他队的人。
	otherTeam := &model.Team{ID: "t-2", CaptainID: "u-1"}
	if err := authorizeAppealCreate(actor, teamPenalty, otherTeam); err == nil {
		t.Fatal("别的战队队长应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}
}

// TestBuildAppealReviewPlan 锁死「通过 → 撤销判罚 → approved」的链路与拒绝路径。
//
// 这条判错的线上后果：先改申诉状态、后撤销判罚失败，会留下
// 「申诉已通过、判罚还生效」的脏记录；允许重复通过则会把同一个判罚
// 的撤销时间写两次，追溯就乱了。
func TestBuildAppealReviewPlan(t *testing.T) {
	now := time.Date(2026, 12, 12, 12, 0, 0, 0, time.FixedZone("CST", 8*3600))
	actor := &model.User{ID: "staff-1"}
	pending := &model.Appeal{ID: "a-1", PenaltyID: "p-1", Status: model.AppealPending}
	activePenalty := &appealPenaltyRow{ID: "p-1", Type: model.PenaltyDisqualify}

	plan, err := buildAppealReviewPlan(actor, pending, activePenalty, model.AppealApproved, now)
	if err != nil {
		t.Fatalf("通过待处理申诉不该报错：%v", err)
	}
	if !plan.RevokePenalty || plan.Next != model.AppealApproved {
		t.Fatalf("通过应该先撤销判罚：%+v", plan)
	}
	if !plan.At.Equal(now.UTC()) || plan.At.Location() != time.UTC {
		t.Fatalf("处理时间应折算 UTC：%v", plan.At)
	}
	penaltyColumns := plan.penaltyColumns()
	if penaltyColumns["revoked_by"] != "staff-1" {
		t.Fatalf("撤销判罚要写撤销人：%+v", penaltyColumns)
	}
	if _, ok := penaltyColumns["revoked_at"]; !ok {
		t.Fatalf("撤销判罚要写撤销时间：%+v", penaltyColumns)
	}
	appealColumns := plan.appealColumns()
	if appealColumns["status"] != model.AppealApproved ||
		appealColumns["handled_by"] != "staff-1" {
		t.Fatalf("申诉要写通过状态与处理人：%+v", appealColumns)
	}

	// 驳回：只改状态，不碰判罚。
	rejectPlan, err := buildAppealReviewPlan(actor, pending, activePenalty, model.AppealRejected, now)
	if err != nil {
		t.Fatalf("驳回待处理申诉不该报错：%v", err)
	}
	if rejectPlan.RevokePenalty || rejectPlan.penaltyColumns() != nil {
		t.Fatalf("驳回不该撤销判罚：%+v", rejectPlan.penaltyColumns())
	}
	if rejectPlan.appealColumns()["status"] != model.AppealRejected {
		t.Fatalf("驳回要把状态置 rejected：%+v", rejectPlan.appealColumns())
	}

	// 已处理的申诉：任何动作都 409。
	for _, status := range []model.AppealStatus{model.AppealApproved, model.AppealRejected} {
		done := &model.Appeal{ID: "a-1", Status: status}
		if _, err := buildAppealReviewPlan(actor, done, activePenalty, model.AppealApproved, now); err == nil {
			t.Fatalf("状态 %q 的申诉再处理应该 409", status)
		} else {
			assertAppErrorStatus(t, err, http.StatusConflict)
		}
	}

	// 通过时判罚已经撤销：409，而不是「假装又撤了一次」。
	revokedAt := now.UTC()
	if _, err := buildAppealReviewPlan(actor, pending, &appealPenaltyRow{
		ID: "p-1", RevokedAt: &revokedAt,
	}, model.AppealApproved, now); err == nil {
		t.Fatal("判罚已撤销时通过申诉应该 409")
	} else {
		assertAppErrorStatus(t, err, http.StatusConflict)
	}

	// 通过时判罚不见了：404（申诉行还在、判罚被物理删掉的历史脏数据）。
	if _, err := buildAppealReviewPlan(actor, pending, nil, model.AppealApproved, now); err == nil {
		t.Fatal("判罚不存在应该 404")
	} else {
		assertAppErrorStatus(t, err, http.StatusNotFound)
	}

	// 未登录 / 申诉不存在 / 未知动作。
	if _, err := buildAppealReviewPlan(nil, pending, activePenalty, model.AppealApproved, now); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := buildAppealReviewPlan(actor, nil, activePenalty, model.AppealApproved, now); err == nil {
		t.Fatal("申诉不存在应该 404")
	} else {
		assertAppErrorStatus(t, err, http.StatusNotFound)
	}
	if _, err := buildAppealReviewPlan(actor, pending, activePenalty, model.AppealStatus("frozen"), now); err == nil {
		t.Fatal("未知动作应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
}

// TestBuildAppealViewFromModels 锁死创建 / 审核回包的完整投影。
func TestBuildAppealViewFromModels(t *testing.T) {
	created := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	appeal := &model.Appeal{
		ID:          uuid.NewString(),
		PenaltyID:   uuid.NewString(),
		UserID:      uuid.NewString(),
		TeamID:      uuid.NewString(),
		Reason:      "判罚有误",
		EvidenceURL: "https://img.example.com/a.png",
		Status:      model.AppealPending,
		CreatedAt:   created,
	}
	penalty := &appealPenaltyRow{
		ID:     appeal.PenaltyID,
		Type:   model.PenaltyDisqualify,
		Reason: "赛前辱骂对手",
	}
	applicant := &model.User{ID: appeal.UserID, Username: "alice", Nickname: "王牌"}
	team := &model.Team{ID: appeal.TeamID, Name: "Ghost"}

	view := buildAppealViewFromModels(appeal, penalty, applicant, team, "冬季赛")
	if view == nil {
		t.Fatal("视图不该为空")
	}
	if view.ID != appeal.ID || view.PenaltyID != appeal.PenaltyID || view.UserID != appeal.UserID ||
		view.TeamID != appeal.TeamID || view.Reason != appeal.Reason ||
		view.EvidenceURL != appeal.EvidenceURL || view.Status != model.AppealPending ||
		!view.CreatedAt.Equal(created) {
		t.Fatalf("申诉字段没带全：%+v", view)
	}
	if view.User == nil || view.User.ID != applicant.ID || view.User.Username != "alice" ||
		view.User.Nickname != "王牌" {
		t.Fatalf("申请人不全：+%v", view.User)
	}
	if view.Penalty == nil {
		t.Fatal("判罚摘要不该为空")
	}
	if view.Penalty.ID != penalty.ID || view.Penalty.Type != model.PenaltyDisqualify ||
		view.Penalty.TypeLabel != "取消资格" {
		t.Fatalf("判罚类型不对：%+v", view.Penalty)
	}
	if view.Penalty.TournamentTitle != "冬季赛" || view.Penalty.TeamName != "Ghost" ||
		view.Penalty.Reason != penalty.Reason {
		t.Fatalf("赛事 / 战队 / 原因没带上：%+v", view.Penalty)
	}
	if view.HandledAt != nil {
		t.Fatalf("待处理的申诉不该有处理时间：%v", view.HandledAt)
	}

	// 个人判罚（没有战队）：teamId / teamName 必须省略，前端才不会画出空战队。
	personal := &model.Appeal{
		ID: appeal.ID, PenaltyID: penalty.ID, UserID: appeal.UserID,
		Reason: "误禁", Status: model.AppealRejected, CreatedAt: created,
	}
	personalPenalty := &appealPenaltyRow{ID: penalty.ID, Type: model.PenaltyDisqualify}
	personalView := buildAppealViewFromModels(personal, personalPenalty, applicant, nil, "")
	raw, err := json.Marshal(personalView)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	body := string(raw)
	if strings.Contains(body, `"teamId"`) {
		t.Fatalf("没有战队时不该出现 teamId：%s", body)
	}
	if strings.Contains(body, `"teamName"`) || strings.Contains(body, `"tournamentTitle"`) {
		t.Fatalf("没有赛事 / 战队时不该出现空字段：%s", body)
	}
	if !strings.Contains(body, `"typeLabel":"取消资格"`) {
		t.Fatalf("判罚类型中文没带上：%s", body)
	}
	if !strings.Contains(body, `"status":"rejected"`) {
		t.Fatalf("申诉状态没带上：%s", body)
	}
}

// TestBuildAppealView 锁死队列联表行的投影：申请人删号后仍保留 userId。
func TestBuildAppealView(t *testing.T) {
	created := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	handled := created.Add(time.Hour)
	row := &appealRow{
		ID:                "a-1",
		PenaltyID:         "p-1",
		UserID:            "u-1",
		TeamID:            "t-1",
		Reason:            "请求复核",
		EvidenceURL:       "",
		Status:            model.AppealApproved,
		HandledAt:         &handled,
		CreatedAt:         created,
		ApplicantUsername: "", // 用户已删：LEFT JOIN 之后是空串
		PenaltyRealID:     "p-1",
		PenaltyType:       model.PenaltyZeroResult,
		PenaltyReason:     "单局成绩异常",
		TournamentTitle:   "冬季赛",
		TeamName:          "Ghost",
	}
	view := buildAppealView(row)
	if view == nil {
		t.Fatal("视图不该为空")
	}
	if view.User == nil || view.User.ID != "u-1" {
		t.Fatalf("申请人删号后仍要保留 userId：%+v", view.User)
	}
	if view.User.Username != "" {
		t.Fatalf("申请人删号后用户名应为空，got %q", view.User.Username)
	}
	if view.Penalty == nil || view.Penalty.TypeLabel != "单局置零" ||
		view.Penalty.TournamentTitle != "冬季赛" || view.Penalty.TeamName != "Ghost" {
		t.Fatalf("判罚摘要不对：+%v", view.Penalty)
	}
	if view.HandledAt == nil || !view.HandledAt.Equal(handled) {
		t.Fatalf("处理时间没带上：%v", view.HandledAt)
	}
	if view.TeamID != "t-1" || view.Status != model.AppealApproved {
		t.Fatalf("基础字段不对：%+v", view)
	}

	// 空行（Scan 没命中）不应该造出一个「有 id 空串」的假视图。
	if got := buildAppealView(&appealRow{}); got != nil {
		t.Fatalf("空行应返回 nil，got %+v", got)
	}
	if got := buildAppealView(nil); got != nil {
		t.Fatalf("nil 行应返回 nil，got %+v", got)
	}
}

// TestAppealGuards 锁死申诉入口的整批级拒绝（这些都在查库之前返回）。
func TestAppealGuards(t *testing.T) {
	svc := &Service{}
	staff := &model.User{ID: "staff-1", Role: model.RoleMaintainer}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}
	admin := &model.User{ID: "root-1", Role: model.RoleAdmin}

	// 未登录 / 空判罚 ID / 空理由：都在事务之前。
	if _, err := svc.CreateAppeal(nil, "p-1", "理由", ""); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := svc.CreateAppeal(player, "  ", "理由", ""); err == nil {
		t.Fatal("空判罚 ID 应该 404")
	} else {
		assertAppErrorStatus(t, err, http.StatusNotFound)
	}
	if _, err := svc.CreateAppeal(player, "p-1", "  ", ""); err == nil {
		t.Fatal("空理由应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
	if _, err := svc.CreateAppeal(player, "p-1", "理由", strings.Repeat("x", appealEvidenceMax+1)); err == nil {
		t.Fatal("超长证据应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}

	// 我的申诉：没有登录主体直接 401（路由已挂 authRequired，服务层再兜一层）。
	if _, err := svc.MyAppeals("  "); err == nil {
		t.Fatal("没有登录主体应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}

	// 后台队列：非法状态在查库之前就 400。
	if _, _, err := svc.AdminAppeals(AppealFilter{Status: "frozen"}); err == nil {
		t.Fatal("非法状态应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}

	// 审核：未登录 / 普通玩家 / 空 ID / 非法动作 / 超长备注。
	if _, err := svc.AdminReviewAppeal(nil, "a-1", "approve", ""); err == nil {
		t.Fatal("未登录应该 401")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := svc.AdminReviewAppeal(player, "a-1", "approve", ""); err == nil {
		t.Fatal("普通玩家应该 403")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}
	if _, err := svc.AdminReviewAppeal(staff, "  ", "approve", ""); err == nil {
		t.Fatal("空申诉 ID 应该 404")
	} else {
		assertAppErrorStatus(t, err, http.StatusNotFound)
	}
	if _, err := svc.AdminReviewAppeal(staff, "a-1", "delete", ""); err == nil {
		t.Fatal("非法动作应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
	if _, err := svc.AdminReviewAppeal(staff, "a-1", "reject",
		strings.Repeat("x", appealNoteMax+1)); err == nil {
		t.Fatal("超长备注应该 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}

	// 超管也走同一条 staff 入口（审核不是超管专属），这里只确认权限不会被误判。
	if err := AuthorizeTournamentAdmin(admin); err != nil {
		t.Fatalf("超管应能审核申诉：%v", err)
	}
}
