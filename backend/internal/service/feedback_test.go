package service

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// 反馈这一版只测纯逻辑：备注的归一 / 列的计算 / 详情回包的形状。
// 写库、发通知需要数据库，按本仓库的单测约定不在这里伪造 ——
// 「哪些字段会被写、哪些不会」全部由 adminFeedbackColumns 回答，
// 它一改，测试先报警。

// TestNormalizeFeedbackAdminNote 运营备注：去空白、最多 500 字，空串合法（= 清空）。
func TestNormalizeFeedbackAdminNote(t *testing.T) {
	if got, err := normalizeFeedbackAdminNote("  请补上复现步骤  "); err != nil || got != "请补上复现步骤" {
		t.Fatalf("备注应去空白，got %q err %v", got, err)
	}
	// 空串不是错误：它是「把备注清掉」。运营写错一句后唯一的补救就是删掉它，
	// 判成 400 等于逼人再写一句废话。
	if got, err := normalizeFeedbackAdminNote("   "); err != nil || got != "" {
		t.Fatalf("空备注应合法（= 清空），got %q err %v", got, err)
	}
	// 500 与 feedbacks.admin_note 的 varchar(500) 对齐：501 必须在解码阶段 400。
	if _, err := normalizeFeedbackAdminNote(strings.Repeat("补", feedbackAdminNoteMax)); err != nil {
		t.Fatalf("%d 字应通过，got %v", feedbackAdminNoteMax, err)
	}
	_, err := normalizeFeedbackAdminNote(strings.Repeat("补", feedbackAdminNoteMax+1))
	appErr := requireAppError(t, err, http.StatusBadRequest)
	if !strings.Contains(appErr.Message, "备注") {
		t.Fatalf("错误文案要指出是哪一列：%q", appErr.Message)
	}
}

// TestAdminFeedbackPatchEmpty 「什么都没改」的 PATCH 必须 400。
func TestAdminFeedbackPatchEmpty(t *testing.T) {
	if !(AdminFeedbackPatch{}).Empty() {
		t.Fatal("两个字段都没给应判成 Empty")
	}
	// 只有空白 status 也是「没改」：状态没有「清空」这个动作。
	blank := "   "
	if !(AdminFeedbackPatch{Status: &blank}).Empty() {
		t.Fatal("空白 status 应判成 Empty")
	}
	status := FeedbackStatusResolved
	if (AdminFeedbackPatch{Status: &status}).Empty() {
		t.Fatal("带 status 的 PATCH 不该判成 Empty")
	}
	// 空串备注是有效的写入意图（清空备注），不能判成 Empty。
	emptyNote := ""
	if (AdminFeedbackPatch{AdminNote: &emptyNote}).Empty() {
		t.Fatal("备注传空串是「清空备注」，不该判成 Empty")
	}
}

// TestAdminFeedbackColumns 锁死 PATCH 真正要写的列与「有没有真的改备注」。
//
// 三个必须钉住的点：
//  1. 两个字段按值比对：原样回传不该产生任何列（否则 updated_at 被顶成「刚刚」）；
//  2. 空白 status 视为「不改状态」，只有备注生效（表单留空选项时仍能保存备注）；
//  3. noteChanged 只在备注真的变了时为 true —— 只有它才该给提交人发通知。
func TestAdminFeedbackColumns(t *testing.T) {
	entry := &model.Feedback{ID: "f-1", Status: FeedbackStatusNew, AdminNote: "旧备注"}

	// 1. 状态 + 备注一起改：只写这两列（updated_at 由调用方补）。
	status := FeedbackStatusTriaged
	note := "  请补上复现步骤  "
	columns, noteChanged, err := adminFeedbackColumns(entry, AdminFeedbackPatch{
		Status:    &status,
		AdminNote: &note,
	})
	if err != nil {
		t.Fatalf("合法 patch 不该报错：%v", err)
	}
	if columns["status"] != FeedbackStatusTriaged {
		t.Fatalf("状态没算进列里：%+v", columns)
	}
	if columns["admin_note"] != "请补上复现步骤" {
		t.Fatalf("备注没去空白 / 没算进列里：%+v", columns)
	}
	if !noteChanged {
		t.Fatal("备注变了，noteChanged 应为 true")
	}
	if len(columns) != 2 {
		t.Fatalf("只该写 status + admin_note，got %+v", columns)
	}

	// 2. 只改备注：不碰状态。
	onlyNote := "补上设备型号"
	columns, noteChanged, err = adminFeedbackColumns(entry, AdminFeedbackPatch{AdminNote: &onlyNote})
	if err != nil || !noteChanged {
		t.Fatalf("只改备注应成功且 noteChanged=true：%v %v", err, noteChanged)
	}
	if len(columns) != 1 || columns["admin_note"] != "补上设备型号" {
		t.Fatalf("只该写 admin_note，got %+v", columns)
	}

	// 3. 原样保存（前端把当前值一起回传）：一列都不写、也不发通知。
	sameStatus := FeedbackStatusNew
	sameNote := "旧备注"
	columns, noteChanged, err = adminFeedbackColumns(entry, AdminFeedbackPatch{
		Status:    &sameStatus,
		AdminNote: &sameNote,
	})
	if err != nil {
		t.Fatalf("原样保存不该报错：%v", err)
	}
	if len(columns) != 0 || noteChanged {
		t.Fatalf("原样保存不该写任何列：%+v noteChanged=%v", columns, noteChanged)
	}

	// 4. 空白 status 视为「不改状态」：表单留空时只有备注生效。
	blank := "   "
	columns, noteChanged, err = adminFeedbackColumns(entry, AdminFeedbackPatch{
		Status:    &blank,
		AdminNote: &onlyNote,
	})
	if err != nil || !noteChanged {
		t.Fatalf("空白 status 应被忽略：%v %v", err, noteChanged)
	}
	if _, ok := columns["status"]; ok {
		t.Fatalf("空白 status 不该写库：%+v", columns)
	}

	// 5. 清空备注是合法写入（admin_note 写成空串），并要通知提交人。
	clear := ""
	columns, noteChanged, err = adminFeedbackColumns(entry, AdminFeedbackPatch{AdminNote: &clear})
	if err != nil || !noteChanged {
		t.Fatalf("清空备注应成功：%v %v", err, noteChanged)
	}
	if note, ok := columns["admin_note"]; !ok || note != "" {
		t.Fatalf("清空备注要写成空串：%+v", columns)
	}

	// 6. 未知状态 / 超长备注：400，且一列都不写。
	badStatus := "banana"
	if _, _, err := adminFeedbackColumns(entry, AdminFeedbackPatch{Status: &badStatus}); err == nil {
		t.Fatal("未知状态应 400")
	} else {
		requireAppError(t, err, http.StatusBadRequest)
	}
	long := strings.Repeat("补", feedbackAdminNoteMax+1)
	if _, _, err := adminFeedbackColumns(entry, AdminFeedbackPatch{AdminNote: &long}); err == nil {
		t.Fatal("超长备注应 400")
	} else {
		requireAppError(t, err, http.StatusBadRequest)
	}
	if _, _, err := adminFeedbackColumns(nil, AdminFeedbackPatch{}); err == nil {
		t.Fatal("entry 为 nil 应 404")
	} else {
		requireAppError(t, err, http.StatusNotFound)
	}
}

// TestAdminFeedbackViewCarriesAdminNote 列表与详情都带 adminNote（用户可见）。
//
// 列表直接回 model.Feedback、详情回 AdminFeedbackView —— 两条路径各序列化一次，
// 任何一边漏了 json tag，运营看到的备注在列表或详情里就会消失一半。
func TestAdminFeedbackViewCarriesAdminNote(t *testing.T) {
	list, err := json.Marshal(model.Feedback{
		ID:        "f-1",
		Title:     "首页闪退",
		Status:    FeedbackStatusTriaged,
		AdminNote: "请补上复现步骤",
	})
	if err != nil {
		t.Fatalf("marshal feedback: %v", err)
	}
	if !strings.Contains(string(list), `"adminNote":"请补上复现步骤"`) {
		t.Fatalf("列表回包必须带 adminNote：%s", list)
	}

	detail, err := json.Marshal(AdminFeedbackView{
		ID:        "f-1",
		Title:     "首页闪退",
		Status:    FeedbackStatusTriaged,
		AdminNote: "请补上复现步骤",
	})
	if err != nil {
		t.Fatalf("marshal view: %v", err)
	}
	if !strings.Contains(string(detail), `"adminNote":"请补上复现步骤"`) {
		t.Fatalf("详情回包必须带 adminNote：%s", detail)
	}
	// 字段名是前后端契约：改成 adminRemark / note 会让前端那一行显示成空白。
	if !strings.Contains(string(detail), `"adminNote"`) {
		t.Fatalf("字段名必须固定为 adminNote：%s", detail)
	}
}

// TestFeedbackNoteNotifyBody 通知正文带得上标题与备注、且不超 280 字。
func TestFeedbackNoteNotifyBody(t *testing.T) {
	body := feedbackNoteNotifyBody("首页闪退", "请补上复现步骤")
	if !strings.Contains(body, "首页闪退") || !strings.Contains(body, "请补上复现步骤") {
		t.Fatalf("正文要带上标题与备注：%q", body)
	}
	if !strings.Contains(body, "再次提交") {
		t.Fatalf("正文要告诉用户怎么补：%q", body)
	}

	// 500 字备注 + 120 字标题：必须显式截断，而不是被 Notify 砍在半句上。
	long := feedbackNoteNotifyBody(strings.Repeat("标", feedbackTitleMax), strings.Repeat("补", feedbackAdminNoteMax))
	if utf8.RuneCountInString(long) > 280 {
		t.Fatalf("通知正文超过 280 字会被截断：%d", utf8.RuneCountInString(long))
	}
	if !strings.Contains(long, "…") {
		t.Fatalf("长备注要显式截断并补省略号：%q", long)
	}
}

// TestNormalizeFeedbackReplyBody 锁死回复正文的归一与 1000 字上限。
//
// 上限与 feedback_replies.body 的 varchar(1000) 对齐：超过列宽会被
// Postgres 以 22001 顶回来，而那时用户已经看到「回复成功」的提示。
func TestNormalizeFeedbackReplyBody(t *testing.T) {
	if got, err := normalizeFeedbackReplyBody("  补上显卡型号  "); err != nil || got != "补上显卡型号" {
		t.Fatalf("回复应去空白：got %q err %v", got, err)
	}
	// 空 / 全空白：400，而不是发一条「谁也没说」的空白气泡。
	for _, raw := range []string{"", "   ", "\n\t"} {
		_, err := normalizeFeedbackReplyBody(raw)
		appErr := requireAppError(t, err, http.StatusBadRequest)
		if !strings.Contains(appErr.Message, "回复") {
			t.Fatalf("错误文案要说明是回复内容：%q", appErr.Message)
		}
	}
	if _, err := normalizeFeedbackReplyBody(strings.Repeat("补", feedbackReplyBodyMax)); err != nil {
		t.Fatalf("%d 字应通过：%v", feedbackReplyBodyMax, err)
	}
	_, err := normalizeFeedbackReplyBody(strings.Repeat("补", feedbackReplyBodyMax+1))
	appErr := requireAppError(t, err, http.StatusBadRequest)
	if !strings.Contains(appErr.Message, strconv.Itoa(feedbackReplyBodyMax)) {
		t.Fatalf("错误文案要带上限：%q", appErr.Message)
	}
	if feedbackReplyBodyMax != 1000 {
		t.Fatalf("回复上限必须与 feedback_replies.body 列宽一致（1000），got %d", feedbackReplyBodyMax)
	}
}

// TestFeedbackReplyOwnership 锁死「反馈本人」的判定。
func TestFeedbackReplyOwnership(t *testing.T) {
	owner := "u-1"
	entry := &model.Feedback{ID: "f-1", UserID: &owner}
	if !feedbackReplyOwnedBy(entry, " u-1 ") {
		t.Fatal("本人（带空白）应能回自己的反馈")
	}
	if feedbackReplyOwnedBy(entry, "u-2") {
		t.Fatal("别人不该能回这条反馈")
	}
	if feedbackReplyOwnedBy(entry, "") {
		t.Fatal("空用户不该被当成反馈主人")
	}

	// 匿名反馈没有主人：任何登录用户都不能回 / 看。
	if feedbackReplyOwnedBy(&model.Feedback{ID: "f-2"}, "u-1") {
		t.Fatal("匿名反馈不该有主人")
	}
	if feedbackReplyOwnedBy(nil, "u-1") {
		t.Fatal("nil 反馈不该被判成自己的")
	}
	// 空白 user_id 视同匿名（旧数据 / 手写快照）。
	blank := "  "
	if feedbackReplyOwnedBy(&model.Feedback{ID: "f-3", UserID: &blank}, "  ") {
		t.Fatal("空白 user_id 应视同匿名")
	}
}

// TestFeedbackReplyTimeline 锁死时间线：时间升序、同一时刻按 id、昵称与作者类型。
func TestFeedbackReplyTimeline(t *testing.T) {
	early := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	late := early.Add(time.Hour)
	replies := []model.FeedbackReply{
		{ID: "b", FeedbackID: "f-1", UserID: "u-1", AuthorType: FeedbackAuthorStaff, Body: "运营回复", CreatedAt: late},
		{ID: "z", FeedbackID: "f-1", UserID: "u-1", AuthorType: FeedbackAuthorUser, Body: "同一时刻 2", CreatedAt: early},
		{ID: "a", FeedbackID: "f-1", UserID: "u-2", AuthorType: FeedbackAuthorUser, Body: "同一时刻 1", CreatedAt: early},
	}
	views := feedbackReplyViews(replies, map[string]string{"u-1": "ace", "u-2": "ghost"})
	if len(views) != 3 {
		t.Fatalf("应转出 3 条回复，got %d", len(views))
	}
	// 同一时刻按 id 升序：两次请求 / 两次刷新必须给出同一个「谁先谁后」。
	if views[0].ID != "a" || views[1].ID != "z" || views[2].ID != "b" {
		t.Fatalf("时间线顺序不对：%s %s %s", views[0].ID, views[1].ID, views[2].ID)
	}
	if views[2].AuthorType != FeedbackAuthorStaff || views[0].AuthorType != FeedbackAuthorUser {
		t.Fatalf("作者类型丢了：%+v", views)
	}
	if views[0].AuthorName != "ghost" || views[1].AuthorName != "ace" || views[2].AuthorName != "ace" {
		t.Fatalf("昵称没补齐：%+v", views)
	}
	// 入参被就地排序：feedbackReplies 交给回包的顺序与 DB 的 ORDER BY 一致。
	if replies[0].ID != "a" {
		t.Fatalf("入参切片应被就地排序，got %s", replies[0].ID)
	}

	// 作者已注销 / 昵称缺失：留空，但回复本身仍留在时间线上。
	views = feedbackReplyViews([]model.FeedbackReply{
		{ID: "x", FeedbackID: "f-1", AuthorType: FeedbackAuthorUser, UserID: "gone"},
	}, nil)
	if len(views) != 1 || views[0].AuthorName != "" {
		t.Fatalf("缺昵称时应留空而不是丢掉回复：%+v", views)
	}
	// 旧行 / 手写快照里 authorType 为空：按 user 回 —— 前端把空串当成
	// 「非 user」，会让提交人的补充被渲染成运营回复。
	forcedUser := feedbackReplyViews([]model.FeedbackReply{
		{ID: "y", FeedbackID: "f-1", Body: "补充"},
	}, nil)
	if len(forcedUser) != 1 || forcedUser[0].AuthorType != FeedbackAuthorUser {
		t.Fatalf("缺 authorType 时应按 user 回：%+v", forcedUser)
	}
	// 空时间线是 [] 而不是 null：前端直接 forEach。
	if empty := feedbackReplyViews(nil, nil); empty == nil || len(empty) != 0 {
		t.Fatalf("空时间线应是非 nil 的空切片：%#v", empty)
	}
}

// TestNewFeedbackReplyAuthorType 锁死两条入口各自写入的作者类型。
func TestNewFeedbackReplyAuthorType(t *testing.T) {
	now := time.Date(2026, 12, 12, 20, 0, 0, 0, time.FixedZone("CST", 8*3600))
	userReply := newFeedbackReply(" f-1 ", " u-1 ", FeedbackAuthorUser, "补上型号", now)
	if userReply.AuthorType != FeedbackAuthorUser {
		t.Fatalf("用户回复的 authorType 应为 user，got %q", userReply.AuthorType)
	}
	staffReply := newFeedbackReply("f-1", "s-1", FeedbackAuthorStaff, "已收到", now)
	if staffReply.AuthorType != FeedbackAuthorStaff {
		t.Fatalf("运营回复的 authorType 应为 staff，got %q", staffReply.AuthorType)
	}
	// 两条字符串是模型列与前端契约的一部分：改字面量等于换一套协议。
	if FeedbackAuthorUser != "user" || FeedbackAuthorStaff != "staff" {
		t.Fatalf("作者类型字面量被改了：%q / %q", FeedbackAuthorUser, FeedbackAuthorStaff)
	}
	// 两种类型必须不同：前端按它决定气泡方向与配色。
	if FeedbackAuthorUser == FeedbackAuthorStaff {
		t.Fatal("用户与运营的作者类型不能相同")
	}
	// 时间统一折算到 UTC（DB 列是 timestamptz，跨时区导出时不能带本地偏移）。
	if !staffReply.CreatedAt.Equal(now) || staffReply.CreatedAt.Location() != time.UTC {
		t.Fatalf("CreatedAt 应折算成 UTC：%v", staffReply.CreatedAt)
	}
	if userReply.FeedbackID != "f-1" || userReply.UserID != "u-1" {
		t.Fatalf("反馈 / 用户 id 应去空白：%+v", userReply)
	}
}

// TestFeedbackReplyGuards 锁死登录 / 权限 / 参数顺序（都不碰数据库）。
//
// 顺序就是用户会依次撞上的顺序：登录 → 权限 → 内容 → 反馈与归属；
// 每条拒绝都发生在查库之前，所以这里用空 Service 就能断言。
func TestFeedbackReplyGuards(t *testing.T) {
	svc := &Service{}
	player := &model.User{ID: "p-1", Role: model.RolePlayer}
	organizer := &model.User{ID: "o-1", Role: model.RoleOrganizer}
	maintainer := &model.User{ID: "staff-1", Role: model.RoleMaintainer}

	// 未登录：401（连 body 都不必解析）。
	if _, err := svc.CreateFeedbackReply(nil, "", ""); err == nil {
		t.Fatal("未登录不该能回复")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
	if _, err := svc.AdminCreateFeedbackReply(nil, "", ""); err == nil {
		t.Fatal("未登录不该能走后台回复")
	} else {
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}

	// 没有 feedback.manage：403（主播只有赛事与分析的权限）。
	if _, err := svc.AdminCreateFeedbackReply(organizer, "", ""); err == nil {
		t.Fatal("主播不该能回反馈")
	} else {
		assertAppErrorStatus(t, err, http.StatusForbidden)
	}

	// 有 feedback.manage 的维护员：空正文 400（内容先于查库）。
	if _, err := svc.AdminCreateFeedbackReply(maintainer, "", "  "); err == nil {
		t.Fatal("空回复应 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
	// 正文合法 + id 非法：404（校验合法后才去读反馈，而这条 id 不碰库）。
	if _, err := svc.AdminCreateFeedbackReply(maintainer, "abc", "补上型号"); err == nil {
		t.Fatal("非法反馈 id 应 404")
	} else {
		assertAppErrorStatus(t, err, http.StatusNotFound)
	}
	// 用户入口同序：空正文 400，正文合法后非法 id 404。
	if _, err := svc.CreateFeedbackReply(player, "abc", ""); err == nil {
		t.Fatal("空回复应 400")
	} else {
		assertAppErrorStatus(t, err, http.StatusBadRequest)
	}
	if _, err := svc.CreateFeedbackReply(player, "abc", "补上型号"); err == nil {
		t.Fatal("非法反馈 id 应 404")
	} else {
		assertAppErrorStatus(t, err, http.StatusNotFound)
	}
}

// TestFeedbackDetailCarriesReplies 锁死两个详情回包都带 replies 与作者信息。
//
// 字段名是前后端契约：authorType / authorName / replies / adminNote 任一改名，
// 时间线或运营备注就会在页面上变成空白。
func TestFeedbackDetailCarriesReplies(t *testing.T) {
	createdAt := time.Date(2026, 12, 12, 12, 0, 0, 1, time.UTC)
	reply := FeedbackReplyView{
		ID:         "r-1",
		FeedbackID: "f-1",
		AuthorType: FeedbackAuthorStaff,
		Body:       "请补上显卡型号",
		UserID:     "s-1",
		AuthorName: "ops",
		CreatedAt:  createdAt,
	}

	// 用户详情：带运营备注 + 时间线。
	raw, err := json.Marshal(FeedbackDetailView{
		ID:        "f-1",
		Title:     "首页闪退",
		AdminNote: "请补上显卡型号",
		Replies:   []FeedbackReplyView{reply},
	})
	if err != nil {
		t.Fatalf("marshal 用户详情：%v", err)
	}
	for _, field := range []string{
		`"replies":[`, `"authorType":"staff"`, `"authorName":"ops"`, `"body":"请补上显卡型号"`,
		`"adminNote":"请补上显卡型号"`,
	} {
		if !strings.Contains(string(raw), field) {
			t.Fatalf("用户详情缺少 %s：%s", field, raw)
		}
	}

	// 后台详情：同样带 replies（运营看到的顺序必须与用户看到的一样）。
	raw, err = json.Marshal(AdminFeedbackView{
		ID:      "f-1",
		Title:   "首页闪退",
		Replies: []FeedbackReplyView{reply},
	})
	if err != nil {
		t.Fatalf("marshal 后台详情：%v", err)
	}
	for _, field := range []string{`"replies":[`, `"authorType":"staff"`, `"authorName":"ops"`} {
		if !strings.Contains(string(raw), field) {
			t.Fatalf("后台详情缺少 %s：%s", field, raw)
		}
	}
}

// TestFeedbackSeenGuards 锁死未读 / 已读两个入口的登录守卫（v33 · E-2）。
//
// 两条 SQL 之前必须先过 actor 检查：nil 用户直接 401，
// 不能拿着空 user_id 去查 feedbacks（IN (NULL) 在 Postgres 里不报错、
// 永远查不出东西，角标会安静地永远为 0，谁也发现不了守卫丢了）。
func TestFeedbackSeenGuards(t *testing.T) {
	svc := &Service{}
	cases := []struct {
		name  string
		actor *model.User
		call  func() (int64, error)
	}{
		{"未读 nil", nil, func() (int64, error) { return svc.FeedbackUnreadCount(nil) }},
		{"未读 空id", &model.User{ID: "   "}, func() (int64, error) {
			return svc.FeedbackUnreadCount(&model.User{ID: "   "})
		}},
		{"已读 nil", nil, func() (int64, error) { return svc.MarkFeedbackRepliesSeen(nil) }},
		{"已读 空id", &model.User{ID: "   "}, func() (int64, error) {
			return svc.MarkFeedbackRepliesSeen(&model.User{ID: "   "})
		}},
	}
	for _, item := range cases {
		_, err := item.call()
		if err == nil {
			t.Fatalf("%s 应 401，却成功了", item.name)
		}
		assertAppErrorStatus(t, err, http.StatusUnauthorized)
	}
}

// TestFeedbackReplyViewLastSeen 锁死已读水位在回包里的形状（v33 · E-2）。
//
// 契约两点：
//  1. 没读过（nil）→ JSON 里整个 lastSeenAt 不出现（omitempty），
//     前端按「未读」渲染，不会把零值时间显示成 1970 年；
//  2. 读过 → 原样带出水位时间，后台时间线按它标「已读」。
func TestFeedbackReplyViewLastSeen(t *testing.T) {
	reply := newFeedbackReply("f-1", "s-1", FeedbackAuthorStaff, "处理好了", time.Now())

	// 没读过：view 里是 nil，JSON 不出现该字段。
	view := feedbackReplyView(reply, "ops")
	if view.LastSeenAt != nil {
		t.Fatalf("没刷过水位应带 nil，got %v", view.LastSeenAt)
	}
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal：%v", err)
	}
	if strings.Contains(string(raw), "lastSeenAt") {
		t.Fatalf("未读回复不该带 lastSeenAt 字段：%s", raw)
	}

	// 读过：水位原样带出。
	seen := time.Date(2026, 12, 13, 6, 0, 0, 0, time.UTC)
	reply.LastSeenAt = &seen
	view = feedbackReplyView(reply, "ops")
	if view.LastSeenAt == nil || !view.LastSeenAt.Equal(seen) {
		t.Fatalf("水位应原样带出，got %v want %v", view.LastSeenAt, seen)
	}
	raw, err = json.Marshal(view)
	if err != nil {
		t.Fatalf("marshal：%v", err)
	}
	if !strings.Contains(string(raw), `"lastSeenAt":"2026-12-13T06:00:00Z"`) {
		t.Fatalf("已读回复应带 lastSeenAt：%s", raw)
	}
}
