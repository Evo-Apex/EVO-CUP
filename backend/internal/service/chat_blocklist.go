package service

import (
	"errors"
	"log"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/moderation"
)

// 动态词库：代码里的静态词表是「基线」，运营在后台补的词入库（chat_blocklists）后叠加生效。
//
// 为什么不直接把新词写进 words.go：补词是运营动作，一次发版要等半天；
// 而静态词表保留成基线，是为了「后台误删一个词」时不至于连兜底都没了。
//
// 三道口子都在这里：
//   - 判定：CheckWithCustom 在 moderation.Check 未命中后，用归一化文本再匹配一遍自定义词；
//   - 后台维护：AdminChatBlocklist / AdminAddChatBlock / AdminRemoveChatBlock；
//   - 复盘：AdminChatWordSuggestions 扫最近被拦下的 matched 列，倒序列出「该补哪些词」。
//
// 为什么需要缓存：SendChatMessage 是热路径，每条消息都去 chat_blocklists 全表扫一遍，
// 等于把聊天的 QPS 直接压到数据库上；词库最多几百行，进程内缓存 60 秒完全够用。

const (
	// chatBlocklistCacheTTL 是自定义词库的进程内缓存时长。
	//
	// 为什么是 60 秒：运营加完词希望「马上生效」，而多实例部署下各进程各缓存各的，
	// 最坏情况要等一个 TTL 才全部生效。60 秒是「体感接近即时」与「不额外引 Redis」的折中；
	// 本进程内的增删会立刻失效缓存（见 invalidateChatBlocklistCache），所以后台点完就能看到效果，
	// 真正延迟的只有别的实例。
	chatBlocklistCacheTTL = 60 * time.Second

	// 屏蔽词长度：2–24 个字符。单字会误伤（「逼」单独出现也可能是正常词），
	// 再长就不是「词」而是整句话，交给人工处理更合适。
	chatBlockWordMin = 2
	chatBlockWordMax = 24

	// chatBlocklistListLimit：后台词库一次最多回 500 行。
	// 词库是人工维护的，几百行已经远超实际规模，再加分页只是徒增前端复杂度。
	chatBlocklistListLimit = 500

	// chatWordSuggestionScanLimit：建议只看最近 500 条拦截留档。
	// 再往前翻的词反映的是「上个月的热点」，拿它指导今天的补词只会误导。
	chatWordSuggestionScanLimit = 500

	// chatWordSuggestionDefault / chatWordSuggestionMax：建议条数默认 20、上限 50。
	chatWordSuggestionDefault = 20
	chatWordSuggestionMax     = 50

	// chatMatchedMax 与 model.ChatModerationEvent.Matched 的 size:120 对齐。
	// 超长会被 Postgres 直接拒绝（22001），留档失败意味着这次拦截没有记录。
	chatMatchedMax = 120
)

// customWord 是动态词库里的一行，已在加载时预处理成「可直接匹配」的形态。
//
// Normalized 在加载时算一次而不是每条消息都算：词库有 N 行、消息有 M 条，
// 放在热路径上就是 N×M 次归一化，而放在加载时只有 N 次。
type customWord struct {
	// Word 是原文，用于留档与建议聚合 —— 后台要看到「傻逼」而不是归一化后的中间形态。
	Word string
	// Normalized 是 moderation.Normalize(Word)，与消息文本用同一套归一化规则，
	// 这样「傻 逼」「傻.逼」「ＳＢ」才会收敛到同一个匹配形态。
	Normalized string
	// Category 是归一后的分类（只可能是四类之一）。
	Category moderation.Category
}

// WordSuggestion 是「该补哪些词」的一条建议：最近拦截留档里出现次数最多的命中词。
type WordSuggestion struct {
	Word  string `json:"word"`
	Count int    `json:"count"`
}

// 进程级词库缓存。
//
// 为什么是包级变量而不是 Service 字段：Service 结构体不归本文件维护（见 service.go），
// 硬塞字段会跟别的改动打架。代价是「整个进程一份」——
// 多实例部署时各进程各缓存各的，最坏 60 秒后才全部生效；
// 想精确到秒就得把词库搬进 Redis 或加跨实例失效广播，那是另一个量级的改动，
// 而漏拦 60 秒的代价在社区赛规模下可以接受（静态基线始终生效）。
var (
	chatBlocklistMu    sync.Mutex
	chatBlocklistWords []customWord
	chatBlocklistAt    time.Time
	chatBlocklistReady bool
)

// loadCustomWords 返回自定义词库（带 60 秒进程内缓存）。
//
// 缓存 miss 时查库不持锁：查询是网络 IO，持锁会把所有并发发消息的人排成一队，
// 高峰期表现为「聊天整体卡住几秒」。代价是缓存击穿时可能有两三个 goroutine
// 同时查一次库 —— 它们写回的是同一份结果，多查几次远比排队便宜。
func (s *Service) loadCustomWords() ([]customWord, error) {
	// 没有数据库（单测 / 精简装配）时当作空词库：动态层是可选的叠加项，
	// 静态词表已经由 moderation.Check 负责，这里不该因为缺 DB 就 panic。
	if s == nil || s.DB == nil {
		return nil, nil
	}

	now := time.Now()
	chatBlocklistMu.Lock()
	if chatBlocklistReady && now.Sub(chatBlocklistAt) < chatBlocklistCacheTTL {
		words := chatBlocklistWords
		chatBlocklistMu.Unlock()
		return words, nil
	}
	stale := chatBlocklistWords
	haveStale := chatBlocklistReady
	chatBlocklistMu.Unlock()

	var rows []model.ChatBlocklist
	if err := s.DB.Order("created_at DESC, id DESC").Find(&rows).Error; err != nil {
		// 查库失败时优先用上一份（可能已过期）的词库：词库是「多拦一层」的增强，
		// 不是判定正确性的来源，为了刷缓存失败而丢掉整份自定义词，等于给刷屏的人开门。
		if haveStale {
			log.Printf("chat: refresh blocklist failed, using stale cache: %v", err)
			return stale, nil
		}
		return nil, err
	}

	words := buildCustomWords(rows)
	chatBlocklistMu.Lock()
	chatBlocklistWords = words
	chatBlocklistAt = now
	chatBlocklistReady = true
	chatBlocklistMu.Unlock()
	return words, nil
}

// invalidateChatBlocklistCache 让下一次判定重新查库（本进程立即生效）。
//
// 只在增删词之后调用：后台点完「添加」立刻发一条测试消息，如果还命中不了，
// 运营会以为功能坏了，然后反复添加同一个词。
func invalidateChatBlocklistCache() {
	chatBlocklistMu.Lock()
	chatBlocklistReady = false
	chatBlocklistWords = nil
	chatBlocklistMu.Unlock()
}

// buildCustomWords 把库里的行预处理成可匹配形态，并丢掉「不可能命中」的脏数据。
//
// 两类行会被跳过：
//   - 空白词：没有任何意义，且空串会被 strings.Contains 判定为「命中一切」；
//   - 归一化后为空的词（例如只有标点）：同上，它会让全站发言被永久拦下。
//
// 归一化后重复的行只保留第一行（查询按 created_at 倒序，保留的就是最新那条）：
// 「傻 逼」与「傻逼」在匹配时是同一个词，留着两份只会在留档里互相抢计数。
func buildCustomWords(rows []model.ChatBlocklist) []customWord {
	out := make([]customWord, 0, len(rows))
	seen := make(map[string]struct{}, len(rows))
	for _, row := range rows {
		word := strings.TrimSpace(row.Word)
		if word == "" {
			continue
		}
		normalized := moderation.Normalize(word)
		if normalized == "" {
			continue
		}
		if _, ok := seen[normalized]; ok {
			continue
		}
		seen[normalized] = struct{}{}
		out = append(out, customWord{
			Word:       word,
			Normalized: normalized,
			Category:   chatBlockCategoryOrSpam(row.Category),
		})
	}
	return out
}

// CheckWithCustom 是发言净化入口：静态词表先判，未命中再叠加后台动态词库。
//
// 顺序不能反：静态词表是纯内存的、且带分类优先级，先跑它能让绝大多数违规消息
// 连一次词库加载都不需要；而动态词库命中时也要能给出分类，所以必须在静态未命中后才加载。
//
// 返回 error 表示「动态词库没读到」而不是「判定失败」：此时返回的 verdict 就是
// 静态词表的结果（通常是未命中），由调用方决定怎么处理 —— SendChatMessage 选择放行并记日志。
func (s *Service) CheckWithCustom(text string) (moderation.Verdict, error) {
	verdict := moderation.Check(text)
	if verdict.Blocked {
		return verdict, nil
	}

	// 归一化后为空（纯标点 / 纯空白）：没有任何可匹配的内容，直接放行，
	// 否则空串会让 MatchWords 命中任意一个词。
	normalized := moderation.Normalize(text)
	if normalized == "" {
		return verdict, nil
	}

	words, err := s.loadCustomWords()
	if err != nil {
		return verdict, err
	}
	matched, category := matchCustomWords(words, normalized)
	if len(matched) == 0 {
		return verdict, nil
	}
	return moderation.Verdict{Blocked: true, Category: category, Matched: matched}, nil
}

// matchCustomWords 在**已归一化**的文本里匹配自定义词，返回命中的原文与分类。
//
// 抽成纯函数是为了让「命中词怎么回填、多词命中取哪个分类」这类容易写错的细节
// 能脱离数据库直接被单测钉住（见 chat_blocklist_test.go）。
//
// 返回的 hits 是词库里的**原文**而不是归一化形态：后台留档与补词建议都要给人看，
// 「傻 逼」这种原文比中间形态更可读。
func matchCustomWords(words []customWord, normalized string) ([]string, moderation.Category) {
	if normalized == "" || len(words) == 0 {
		return nil, ""
	}

	candidates := make([]string, 0, len(words))
	index := make(map[string]customWord, len(words))
	for _, word := range words {
		candidates = append(candidates, word.Normalized)
		index[word.Normalized] = word
	}

	// 复用 moderation.MatchWords：动态词与静态词必须是同一套匹配语义（大小写 / 分隔符 / leet），
	// 各写一份迟早出现「代码里的词能拦、后台加的词拦不住」这种最伤运营信任的差异。
	matched := moderation.MatchWords(normalized, candidates)
	if len(matched) == 0 {
		return nil, ""
	}

	hits := make([]string, 0, len(matched))
	category := moderation.Category("")
	for _, normalizedWord := range matched {
		word, ok := index[normalizedWord]
		if !ok {
			continue
		}
		hits = append(hits, word.Word)
		// 多个词同时命中时取「风险最高」的分类，而不是「先匹配到谁算谁」：
		// 查询顺序随 created_at 变化，否则同一条消息的留档分类会随运营补词的时间漂移。
		if category == "" || chatBlockCategoryRank(word.Category) < chatBlockCategoryRank(category) {
			category = word.Category
		}
	}
	if len(hits) == 0 {
		return nil, ""
	}
	if category == "" {
		category = moderation.CategorySpam
	}
	return hits, category
}

// chatBlockCategoryRank 是分类的优先级（数字越小越优先），与 moderation.Check 的顺序一致：
// 政治 > 色情 > 辱骂 > 广告。
func chatBlockCategoryRank(category moderation.Category) int {
	switch category {
	case moderation.CategoryPolitical:
		return 0
	case moderation.CategorySexual:
		return 1
	case moderation.CategoryInsult:
		return 2
	case moderation.CategorySpam:
		return 3
	default:
		return 4
	}
}

// chatBlockCategoryOrSpam 把库里的 category 字符串归一成 Category，非法值按 spam。
//
// 读路径刻意宽容：历史行里可能留着手工改库的脏值，读的时候报错等于让一条脏数据
// 把整份词库变成「加载失败」，进而让所有自定义词静默失效。写路径严格（见 parseChatBlockCategory），
// 保证新数据不再产生脏值 —— 宽进严出反过来才对：入口严、出口宽。
func chatBlockCategoryOrSpam(raw string) moderation.Category {
	switch category := moderation.Category(strings.ToLower(strings.TrimSpace(raw))); category {
	case moderation.CategoryInsult, moderation.CategoryPolitical, moderation.CategorySexual, moderation.CategorySpam:
		return category
	default:
		return moderation.CategorySpam
	}
}

// parseChatBlockCategory 是写路径的分类校验：只认四类，其它一律 400。
//
// 空值按 spam 处理：运营只填一个词、不关心分类是最常见的情况，
// 而「广告」是四类里误伤最小的一档（提示语只说「内容包含广告或引流内容」）。
func parseChatBlockCategory(raw string) (moderation.Category, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return moderation.CategorySpam, nil
	}
	switch category := moderation.Category(strings.ToLower(value)); category {
	case moderation.CategoryInsult, moderation.CategoryPolitical, moderation.CategorySexual, moderation.CategorySpam:
		return category, nil
	default:
		return "", BadRequest("未知的屏蔽词分类：%s（可选 insult / political / sexual / spam）", value)
	}
}

// normalizeChatBlockWord 校验并规范化运营提交的词。
//
// 三条规则各有原因：
//   - 2–24 字符：单字误伤率太高（「逼」「草」都可能是正常用字），过长的「词」其实是整句话；
//   - 不能含英文逗号：Matched 列是逗号分隔的，词里带逗号会把留档拆成两个假词，
//     后台建议列表就会出现永远补不完的幽灵词；
//   - 归一化后不能为空：纯标点的词会命中一切文本（见 buildCustomWords）。
func normalizeChatBlockWord(raw string) (string, error) {
	word := strings.TrimSpace(raw)
	length := len([]rune(word))
	if length < chatBlockWordMin || length > chatBlockWordMax {
		return "", BadRequest("屏蔽词长度需为 %d–%d 个字符", chatBlockWordMin, chatBlockWordMax)
	}
	if strings.Contains(word, ",") {
		return "", BadRequest("屏蔽词不能包含英文逗号")
	}
	if moderation.Normalize(word) == "" {
		return "", BadRequest("屏蔽词不能只由标点或空白组成")
	}
	return word, nil
}

// normalizeChatSuggestionLimit 归一建议条数：默认 20、上限 50。
func normalizeChatSuggestionLimit(limit int) int {
	if limit <= 0 {
		return chatWordSuggestionDefault
	}
	if limit > chatWordSuggestionMax {
		return chatWordSuggestionMax
	}
	return limit
}

// aggregateWordSuggestions 把留档里的 matched 列聚合成「词 → 次数」，按次数倒序。
//
// 入参是原始 matched 字符串（"刷屏,代练"），按逗号拆开计数：
// 同一条留档里同一个词只可能出现一次（MatchWords 返回的是去重的候选），
// 所以这里不需要按事件去重，直接累加即可。
//
// 排序里带「同次数按词排序」：次数相同的词如果顺序随 map 遍历变化，
// 后台列表每次刷新都会跳来跳去，运营会以为数据在乱动。
func aggregateWordSuggestions(matched []string, limit int) []WordSuggestion {
	counts := make(map[string]int, len(matched))
	for _, raw := range matched {
		for _, part := range strings.Split(raw, ",") {
			word := strings.TrimSpace(part)
			if word == "" {
				continue
			}
			counts[word]++
		}
	}

	out := make([]WordSuggestion, 0, len(counts))
	for word, count := range counts {
		out = append(out, WordSuggestion{Word: word, Count: count})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Word < out[j].Word
	})

	if limit = normalizeChatSuggestionLimit(limit); len(out) > limit {
		out = out[:limit]
	}
	return out
}

// isChatUniqueViolation 判断错误是不是唯一索引冲突。
//
// GORM 的 ErrDuplicatedKey 只有在开启 TranslateError 时才填得上，本项目没开，
// 所以还得看驱动原始文案：Postgres 是 "duplicate key value violates unique constraint"（23505），
// SQLite 是 "UNIQUE constraint failed"。宁可多判一次字符串，也不能让「重复加词」
// 变成一个 500 —— 对运营来说「已经加过了」根本不是服务故障。
func isChatUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "duplicate key") ||
		strings.Contains(msg, "23505") ||
		strings.Contains(msg, "unique constraint")
}

// ---------------------------------------------------------------------------
// 后台词库
// ---------------------------------------------------------------------------

// AdminChatBlocklist 返回后台词库全量（按新增时间倒序）。
//
// 不做分页：词库是人工维护的，几百行就是上限（chatBlocklistListLimit），
// 分页只会让「翻到第 3 页才发现自己加过这个词」更容易发生。
//
// 只读接口不在服务层再判一次 staff：路由组已挂 adminOnly，
// 与 AdminChatModerationEvents 等既有只读接口保持同一套约定；写操作才在服务层兜底。
func (s *Service) AdminChatBlocklist() ([]*model.ChatBlocklist, error) {
	var rows []model.ChatBlocklist
	if err := s.DB.
		Order("created_at DESC, id DESC").
		Limit(chatBlocklistListLimit).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]*model.ChatBlocklist, 0, len(rows))
	for i := range rows {
		out = append(out, &rows[i])
	}
	return out, nil
}

// AdminAddChatBlock 新增一个自定义屏蔽词。
//
// 唯一性按「归一化后」判而不是原始字符串：运营补「傻 逼」时库里可能已经有「傻逼」，
// 两者在匹配时是同一个词；只看原始字符串会让同一个词加两遍，
// 然后在留档里各自计数，建议列表也会出现两个几乎一样的条目。
//
// 先查再插 + 唯一索引兜底：并发下两个管理员同时提交同一个词时，先查会双双通过，
// 靠数据库的唯一索引把第二个拦成 409。
func (s *Service) AdminAddChatBlock(actor *model.User, word, category string) (*model.ChatBlocklist, error) {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return nil, err
	}
	normalizedWord, err := normalizeChatBlockWord(word)
	if err != nil {
		return nil, err
	}
	parsedCategory, err := parseChatBlockCategory(category)
	if err != nil {
		return nil, err
	}

	// 只取 word 列：词库很小，但没必要把 created_by 这些用不上的列读回来。
	var existing []model.ChatBlocklist
	if err := s.DB.Select("word").Find(&existing).Error; err != nil {
		return nil, ErrFromDB(err, "读取屏蔽词库失败")
	}
	target := moderation.Normalize(normalizedWord)
	for _, row := range existing {
		if strings.EqualFold(strings.TrimSpace(row.Word), normalizedWord) ||
			moderation.Normalize(row.Word) == target {
			return nil, Conflict("屏蔽词已存在：%s", row.Word)
		}
	}

	row := &model.ChatBlocklist{
		ID:        uuid.NewString(),
		Word:      normalizedWord,
		Category:  string(parsedCategory),
		CreatedBy: actor.ID,
		CreatedAt: time.Now().UTC(),
	}
	if err := s.DB.Create(row).Error; err != nil {
		if isChatUniqueViolation(err) {
			return nil, Conflict("屏蔽词已存在：%s", normalizedWord)
		}
		return nil, ErrFromDB(err, "新增屏蔽词失败")
	}
	invalidateChatBlocklistCache()
	return row, nil
}

// AdminRemoveChatBlock 删除一个自定义屏蔽词；不存在时 404。
//
// 与「解除禁言」不同，这里不做幂等：删一个不存在的词通常意味着前端拿着过期的列表，
// 报 404 能让运营知道「刷新一下」，静默成功反而会让人以为删掉的是另一个词。
func (s *Service) AdminRemoveChatBlock(actor *model.User, id string) error {
	if err := AuthorizeTournamentAdmin(actor); err != nil {
		return err
	}
	target := strings.TrimSpace(id)
	if target == "" {
		return BadRequest("缺少屏蔽词标识")
	}

	// id::text：前端传来的可能是脏数据，直接 id = ? 会让 Postgres 抛
	// invalid input syntax（22P02）变成 500，而我们想表达的是「这个词不存在」。
	var row model.ChatBlocklist
	err := s.DB.Select("id").Where("id::text = ?", target).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("屏蔽词不存在")
	}
	if err != nil {
		return err
	}
	if err := s.DB.Where("id = ?", row.ID).Delete(&model.ChatBlocklist{}).Error; err != nil {
		return ErrFromDB(err, "删除屏蔽词失败")
	}
	invalidateChatBlocklistCache()
	return nil
}

// AdminChatWordSuggestions 扫最近的拦截留档，给出「该补哪些词」的倒序建议。
//
// 数据来源是 ChatModerationEvent.Matched（命中词逗号分隔）：留档里出现得越多，
// 说明这个词越是运营漏补的缺口 —— 静态词表拦得住的消息本来就不会进留档，
// 所以这份榜单天然就是「静态词表之外的漏网之鱼」。
func (s *Service) AdminChatWordSuggestions(limit int) ([]WordSuggestion, error) {
	var rows []model.ChatModerationEvent
	if err := s.DB.
		Select("matched").
		Where("matched <> ''").
		Order("created_at DESC, id DESC").
		Limit(chatWordSuggestionScanLimit).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	matched := make([]string, 0, len(rows))
	for i := range rows {
		matched = append(matched, rows[i].Matched)
	}
	return aggregateWordSuggestions(matched, limit), nil
}
