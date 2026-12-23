package service

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/overstat"
	"github.com/YtMour/ApexNexus/backend/internal/scoring"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type EPPreview struct {
	model.EPSettlement
	DefaultMultiplier float64  `json:"defaultMultiplier"`
	Issues            []string `json:"issues"`
	CanConfirm        bool     `json:"canConfirm"`
	sourceFingerprint string
}

type EPConfirmation struct {
	Token      string   `json:"token"`
	Multiplier *float64 `json:"multiplier"`
	Reason     string   `json:"reason"`
}

// EPEvent 是管理员选场时需要的摘要，不加载赛事完整赛果和选手信息。
type EPEvent struct {
	ID       string                 `json:"id"`
	Slug     string                 `json:"slug"`
	Title    string                 `json:"title"`
	StartsAt time.Time              `json:"startsAt"`
	Status   model.TournamentStatus `json:"status"`
	Format   model.Format           `json:"format"`
	Revision int                    `json:"revision"`
	Played   int                    `json:"played"`
}

func (s *Service) EPEvents(actor *model.User) ([]EPEvent, error) {
	if !s.CanManageEP(actor) {
		return nil, Forbidden("无权查看 EP 结算赛事")
	}
	events := []EPEvent{}
	err := s.DB.Table("tournaments AS t").Select(`
		t.id, t.slug, t.title, t.starts_at, t.status, t.format,
		COALESCE((SELECT MAX(revision) FROM ep_settlements WHERE tournament_id = t.id), 0) AS revision,
		COALESCE((SELECT (data ->> 'played')::int FROM overstat_imports
			WHERE tournament_id = t.id AND final ORDER BY updated_at DESC LIMIT 1), 0) AS played`).
		Where("t.status = ? AND t.reward_type = ?", model.TStatusFinished, model.RewardTypeEvoPoints).
		Order("t.starts_at DESC, t.id DESC").Scan(&events).Error
	return events, err
}

func defaultEPMultiplier(format model.Format) float64 {
	if format == model.FormatMatchPoint {
		return 1.5
	}
	return 1
}

func epRate(format model.Format, last float64, input *float64) (float64, error) {
	if input == nil {
		if last > 0 {
			return last, nil
		}
		return defaultEPMultiplier(format), nil
	}
	n := *input
	if math.IsNaN(n) || n < 0.01 || n > 100 || math.Round(n*100)/100 != n {
		return 0, BadRequest("EP 倍率需为 0.01 到 100，最多两位小数")
	}
	return n, nil
}

func epRankBonus(rank int) int64 {
	switch {
	case rank == 1:
		return 80
	case rank == 2:
		return 70
	case rank == 3:
		return 60
	case rank <= 5:
		return 50
	case rank <= 8:
		return 40
	case rank <= 10:
		return 30
	case rank <= 15:
		return 20
	default:
		return 0
	}
}

// epAward 中间过程保留精度，只对最后的整数 EP 四舍五入。分母是终局实际总局数。
func epAward(r *model.EPResult, played int, multiplier float64) {
	r.Base, r.Bonus = 40, epRankBonus(r.Rank)
	scaled := (r.Base + r.Bonus) * int64(r.Games) * int64(math.Round(multiplier*100))
	denominator := int64(played) * 100
	r.Points = (scaled + denominator/2) / denominator
}

func (s *Service) PreviewEP(actor *model.User, tournamentID string, multiplier *float64) (*EPPreview, error) {
	if !s.CanManageEP(actor) {
		return nil, Forbidden("无权结算 EP")
	}
	var p *EPPreview
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		var err error
		p, err = previewEP(tx, tournamentID, multiplier, false)
		return err
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return p, err
}

// 预览只读。确认时重算，不接受前端传来的名单、分数或旧版本。
func previewEP(tx *gorm.DB, id string, multiplier *float64, lock bool) (*EPPreview, error) {
	var event model.Tournament
	q := tx.Where("id::text = ? OR slug = ?", id, id)
	if lock {
		// 与 Overstat 导入、账号绑定共用锁，避免结算读到一半换了数据。
		if err := tx.Exec("SELECT pg_advisory_xact_lock_shared(?)", eloRebuildLock).Error; err != nil {
			return nil, err
		}
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	if err := q.First(&event).Error; err != nil {
		return nil, err
	}
	var last model.EPSettlement
	if err := tx.Where("tournament_id = ?", event.ID).Order("revision DESC").Limit(1).Find(&last).Error; err != nil {
		return nil, err
	}
	rate, err := epRate(event.Format, last.Multiplier, multiplier)
	if err != nil {
		return nil, err
	}
	p := &EPPreview{EPSettlement: model.EPSettlement{
		TournamentID: event.ID, Title: event.Title, Revision: last.Revision, Multiplier: rate, Rows: []model.EPResult{},
	}, DefaultMultiplier: defaultEPMultiplier(event.Format), Issues: []string{}}
	if event.RewardType != model.RewardTypeEvoPoints {
		p.Issues = append(p.Issues, "这场比赛未配置 EP 奖励")
	}
	if event.Status != model.TStatusFinished {
		p.Issues = append(p.Issues, "请先完成赛事结算")
	}
	if event.Mode != model.ModeBattleRoyale {
		p.Issues = append(p.Issues, "目前仅支持大逃杀赛果")
	}
	var imp model.OverstatImport
	if err := tx.Where("tournament_id = ?", event.ID).Limit(1).Find(&imp).Error; err != nil {
		return nil, err
	}
	if !imp.Final || imp.Data == nil || imp.Data.Played <= 0 {
		p.Issues = append(p.Issues, "请导入最终 Overstat 赛果")
	} else {
		if imp.Fingerprint == "" {
			imp.Fingerprint = overstatFingerprint(imp.Data)
		}
		if used, err := epSourceTaken(tx, imp.Fingerprint, event.ID); err != nil {
			return nil, err
		} else if used {
			p.Issues = append(p.Issues, epSourceUsed)
		}
		p.Played = imp.Data.Played
		if len(imp.Data.Games) != p.Played {
			p.Issues = append(p.Issues, "请补齐逐局 CSV，EP 不能按全员打满估算")
		}
	}
	if len(p.Issues) > 0 {
		return p, nil
	}

	// 结算时锁住已确认名册及可被判罚置零的单局成绩，预览则在只读快照上查。
	regs := tx.Select("team_id, roster").Where("tournament_id = ? AND status = ?", event.ID, model.RegConfirmed)
	if lock {
		regs = regs.Clauses(clause.Locking{Strength: "SHARE"})
		var results []model.MatchResult
		if err := tx.Select("id").Where("tournament_id = ?", event.ID).
			Clauses(clause.Locking{Strength: "SHARE"}).Find(&results).Error; err != nil {
			return nil, err
		}
	}
	var roster []model.Registration
	if err := regs.Find(&roster).Error; err != nil {
		return nil, err
	}
	var numbers []int
	if err := tx.Model(&model.Match{}).Where("tournament_id = ? AND status = ?", event.ID, model.MatchCompleted).
		Order("match_number").Pluck("match_number", &numbers).Error; err != nil {
		return nil, err
	}
	if len(numbers) != p.Played {
		p.Issues = append(p.Issues, "站内已完成局数与 Overstat 不符")
		return p, nil
	}
	for i, n := range numbers {
		if n != i+1 || imp.Data.Games[i].Number != n {
			p.Issues = append(p.Issues, "逐局序号重复或不完整，请核对导入文件")
			return p, nil
		}
	}
	view, err := (&Service{DB: tx}).ComputeStandings(event.ID)
	if err != nil {
		return nil, err
	}
	if view.RoundsPlayed != p.Played || view.Champion == nil || len(view.Rows) == 0 || !view.Rows[0].Champion {
		p.Issues = append(p.Issues, "请先核实站内最终排名、冠军和实际局数")
		return p, nil
	}
	ids := make([]string, 0, len(imp.Data.Players))
	for _, pl := range imp.Data.Players {
		ids = append(ids, pl.ID)
	}
	var users []epBinding
	if err := tx.Table("overstat_players p").Select("p.overstat_id, u.id AS user_id, COALESCE(NULLIF(u.nickname, ''),u.username) AS name").
		Joins("JOIN users u ON u.id=p.user_id").Where("p.overstat_id IN ?", ids).Scan(&users).Error; err != nil {
		return nil, err
	}
	p.fillRows(imp, roster, users, view.Rows)
	if len(p.Issues) > 0 {
		return p, nil
	}
	// 到此赛果本身已通过核验。重导允许保存正确的赛果，即便扣回所需的余额暂时不足。
	p.sourceFingerprint = imp.Fingerprint
	p.differences(last.Rows)
	debits := make([]string, 0)
	for _, row := range p.Rows {
		if row.Delta < 0 {
			debits = append(debits, row.UserID)
		}
	}
	if len(debits) > 0 {
		var accounts []model.EPAccount
		if err := tx.Where("user_id IN ?", debits).Find(&accounts).Error; err != nil {
			return nil, err
		}
		available := map[string]int64{}
		for _, a := range accounts {
			available[a.UserID] = a.Available
		}
		for _, row := range p.Rows {
			if row.Delta < 0 && available[row.UserID] < -row.Delta {
				p.Issues = append(p.Issues, fmt.Sprintf("%s 可用 EP 不足以扣回 %d EP，请先处理差额", row.Name, -row.Delta))
			}
		}
	}
	if len(p.Issues) > 0 {
		p.CanConfirm = false
	}
	if p.CanConfirm {
		// 版本含上次确认次数、导入版本和将实际到账的逐人明细。
		b, err := json.Marshal([]any{p.EPSettlement, p.DefaultMultiplier, imp.ID, imp.UpdatedAt, imp.Fingerprint})
		if err != nil {
			return nil, err
		}
		hash := sha256.Sum256(b)
		p.Token = hex.EncodeToString(hash[:])
	}
	return p, nil
}

type epBinding struct{ OverstatID, UserID, Name string }

// 按逐局选手 ID 计数，不读传奇记录（传奇名未知也算出场），不按同名猜账号。
// 绑定、报名快照、已确认排名三者必须指向同一位选手和同一支参赛队。
func (p *EPPreview) fillRows(imp model.OverstatImport, roster []model.Registration, users []epBinding, standings []scoring.Row) {
	ranks := map[string]scoring.Row{}
	for _, r := range standings {
		ranks[r.TeamID] = r
	}
	byTeam := map[string]map[string]bool{}
	for _, reg := range roster {
		byTeam[reg.TeamID] = map[string]bool{}
		for _, member := range reg.Roster {
			byTeam[reg.TeamID][member.UserID] = true
		}
	}
	bind := map[string]epBinding{}
	for _, user := range users {
		bind[user.OverstatID] = user
	}
	players := map[string]overstat.Player{}
	for _, pl := range imp.Data.Players {
		players[pl.ID] = pl
	}
	games := map[string]int{}
	for _, g := range imp.Data.Games {
		seen := map[string]bool{}
		sizes := map[string]int{}
		for _, member := range g.Players {
			pl, ok := players[member.ID]
			sizes[member.Team]++
			if !ok || pl.Team != member.Team || seen[member.ID] || sizes[member.Team] > overstat.TeamSize {
				p.Issues = append(p.Issues, fmt.Sprintf("第 %d 局 %s 出场记录异常，请检查逐局文件", g.Number, member.Name))
				return
			}
			seen[member.ID] = true
			games[member.ID]++
		}
	}
	used := map[string]bool{}
	for _, pl := range imp.Data.Players {
		id := imp.Teams[pl.Team]
		rank := ranks[id]
		user := bind[pl.ID]
		count := games[pl.ID]
		switch {
		case count == 0 && pl.Games == 0:
			continue
		case count != pl.Games || count <= 0 || count > p.Played:
			p.Issues = append(p.Issues, pl.Name+" 出场局数不一致")
		case id == "" || rank.Rank < 1 || rank.Rounds == 0:
			p.Issues = append(p.Issues, pl.Team+" 未匹配有效的最终排名，请核对参赛队伍")
		case user.UserID == "":
			p.Issues = append(p.Issues, pl.Name+" 未绑定有效账号")
		case used[user.UserID]:
			p.Issues = append(p.Issues, user.Name+" 匹配到多个 Overstat 编号，请核对")
		case !byTeam[id][user.UserID]:
			p.Issues = append(p.Issues, user.Name+" 不在「"+rank.Name+"」报名阵容中")
		default:
			used[user.UserID] = true
			row := model.EPResult{UserID: user.UserID, Name: user.Name, TeamID: id, TeamName: rank.Name, Rank: rank.Rank, Games: count}
			epAward(&row, p.Played, p.Multiplier)
			p.Rows = append(p.Rows, row)
		}
	}
	if len(p.Rows) == 0 && len(p.Issues) == 0 {
		p.Issues = append(p.Issues, "未找到有效出场记录")
	}
}

func (p *EPPreview) differences(last []model.EPResult) {
	previous := map[string]model.EPResult{}
	for _, row := range last {
		if row.Points > 0 {
			previous[row.UserID] = row
		}
	}
	for i := range p.Rows {
		r := &p.Rows[i]
		r.Previous = previous[r.UserID].Points
		r.Delta = r.Points - r.Previous
		p.CanConfirm = p.CanConfirm || r.Delta != 0
		delete(previous, r.UserID)
	}
	// 重导后不再上场的选手也要展示并扣回原奖励，不得漏掉负差额。
	for _, row := range previous {
		p.Rows = append(p.Rows, model.EPResult{UserID: row.UserID, Name: row.Name, TeamID: row.TeamID, TeamName: row.TeamName, Previous: row.Points, Delta: -row.Points})
		p.CanConfirm = true
	}
	sort.Slice(p.Rows, func(i, j int) bool {
		a, b := p.Rows[i], p.Rows[j]
		if a.Rank != b.Rank {
			return a.Rank < b.Rank
		}
		return a.UserID < b.UserID
	})
}

func (s *Service) ConfirmEP(actor *model.User, id string, in EPConfirmation) (*EPPreview, error) {
	if !s.CanManageEP(actor) {
		return nil, Forbidden("无权结算 EP")
	}
	if in.Token == "" {
		return nil, BadRequest("请先预览本场 EP")
	}
	in.Reason = strings.TrimSpace(in.Reason)
	var result *EPPreview
	err := s.DB.Transaction(func(tx *gorm.DB) error {
		p, err := previewEP(tx, id, in.Multiplier, true)
		if err != nil {
			return err
		}
		if !p.CanConfirm || p.Token != in.Token {
			return Conflict("预览已失效或已经结算，请刷新确认名单")
		}
		if utf8.RuneCountInString(in.Reason) > 200 {
			return BadRequest("EP 结算原因最多 200 字")
		}
		if in.Reason == "" && (p.Revision > 0 || p.Multiplier != p.DefaultMultiplier) {
			return BadRequest("更正 EP 或变更默认倍率须填写 1～200 字原因，选手可见")
		}
		p.Revision++
		p.ActorID = actor.ID
		p.Reason = firstNonBlank(in.Reason, "按赛事终局发放")
		if err := claimEPSource(tx, p.sourceFingerprint, p.TournamentID); err != nil {
			return err
		}
		if err := tx.Create(&p.EPSettlement).Error; err != nil {
			return err
		}
		if err := p.post(tx, actor); err != nil {
			return err
		}
		p.CanConfirm = false
		p.Token = ""
		result = p
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (p *EPPreview) post(tx *gorm.DB, actor *model.User) error {
	svc := &Service{DB: tx}
	// 多场比赛或多名管理员并发确认时，以相同顺序锁账户。
	rows := append([]model.EPResult{}, p.Rows...)
	sort.Slice(rows, func(i, j int) bool { return rows[i].UserID < rows[j].UserID })
	kind, title := "settlement", "赛事 EP 到账"
	if p.Revision > 1 {
		kind, title = "correction", "赛事 EP 更正"
	}
	for _, r := range rows {
		if r.Delta == 0 {
			continue
		}
		reason := fmt.Sprintf("「%s」第 %d 名，出场 %d/%d 局，倍率 ×%g", p.Title, r.Rank, r.Games, p.Played, p.Multiplier)
		if r.Games == 0 {
			reason = fmt.Sprintf("「%s」更正后无出场记录，倍率 ×%g", p.Title, p.Multiplier)
		}
		if p.Multiplier != p.DefaultMultiplier {
			reason += fmt.Sprintf("（默认 ×%g）", p.DefaultMultiplier)
		}
		if p.Revision > 1 || p.Multiplier != p.DefaultMultiplier {
			reason += "，" + p.Reason
		}
		changed, err := changeEPTx(tx, EPChange{
			UserID: r.UserID, Kind: kind, Key: fmt.Sprintf("event:%s:%d:%s", p.TournamentID, p.Revision, r.UserID),
			Reference: p.TournamentID, Reason: reason, ActorID: actor.ID, AvailableDelta: r.Delta,
		})
		if err != nil {
			return err
		}
		if !changed {
			return Conflict("本场 EP 已处理，请刷新")
		}
		body := fmt.Sprintf("%+d EP，%s", r.Delta, reason)
		if utf8.RuneCountInString(body) > notificationBodyMax {
			// 长赛事名与原因同时出现时，保留完整说明，赛果明细仍可查流水。
			body = fmt.Sprintf("%+d EP，倍率 ×%g，%s。详情见 EP 流水。", r.Delta, p.Multiplier, p.Reason)
		}
		if err := svc.Notify(r.UserID, "ep_settled", title, body, "/store/ep"); err != nil {
			return err
		}
	}
	svc.RecordAudit(actor, "ep.settle", "tournament", p.TournamentID, fmt.Sprintf("第 %d 次确认，倍率 ×%g（默认 ×%g），%s", p.Revision, p.Multiplier, p.DefaultMultiplier, p.Reason))
	return nil
}
