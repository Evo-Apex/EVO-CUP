package service

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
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
