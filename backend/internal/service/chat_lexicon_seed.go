package service

import (
	"log"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/YtMour/ApexNexus/backend/internal/model"
	"github.com/YtMour/ApexNexus/backend/internal/moderation"
)

// 默认词库：空库启动时写进 chat_blocklists 的 20 个「社区赛里最常见的广告词」。
//
// 为什么要有这一层：代码里的静态词表（internal/moderation）是通用脏话与政治/色情基线，
// 而社区赛聊天里最烦人的其实是「代练 / 卖号 / 外挂 / 陪玩」这套带交易性质的黑话 ——
// 它们不违规到要写进通用词表，但在这类小社区里几乎全是广告。
//
// 为什么不是「一上线就全量写死」：这些词在后台可删可改（chat_blocklists 就是运营词库），
// 这里只在**表为空**时写一次，删掉的人不会被下一次启动偷偷加回来。

// defaultChatBlocklistCategory 是默认词的分类。
//
// 全部按 spam 落库：这 20 个词都是「广告 / 引流 / 交易」类黑话，
// 归一成 insult 会让被拦的人看到「辱骂或人身攻击」，而他说的是「代练」——
// 提示语对不上，用户会来申诉，运营还得一条条解释。
const defaultChatBlocklistCategory = moderation.CategorySpam

// defaultChatBlocklistWords 返回默认词表原文（顺序固定，方便后台按顺序看）。
//
// 抽成函数而不是包级变量：切片是引用类型，包级变量一旦被谁 append 过，
// 「默认词表」就永久被改掉了；每次调用返回一份新切片，调用方随便改也不影响别的调用方。
func defaultChatBlocklistWords() []string {
	return []string{
		"外挂", "开挂", "代练", "代打", "卖号",
		"买号", "炸鱼", "演员", "挂机", "脚本",
		"自动瞄准", "透视", "无后座", "加速器", "私服",
		"收号", "出号", "上分代练", "陪玩代练", "刷分",
	}
}

// shouldSeedDefaultChatBlocklist 判断是否需要写入默认词库：只在表为空时写。
//
// 抽成纯函数是为了能脱库断言这条幂等口径（见 chat_lexicon_seed_test.go）：
// 判错方向就是「运营删掉一个词，重启后又冒出来」，或者「已经有几百个词了还再插一遍」。
func shouldSeedDefaultChatBlocklist(existing int64) bool {
	return existing == 0
}

// normalizeDefaultChatBlocklistWords 清洗默认词表：去首尾空白、丢掉空词、按归一化去重。
//
// 去重必须按 moderation.Normalize 而不是原文：默认词库里「外挂」和「外 挂」
// 在匹配时是同一个词（见 buildCustomWords），原文去重放不过这种近义写法，
// 库里就会多出一行永远抢不到计数的重复词。
func normalizeDefaultChatBlocklistWords(words []string) []string {
	out := make([]string, 0, len(words))
	seen := make(map[string]struct{}, len(words))
	for _, raw := range words {
		word := strings.TrimSpace(raw)
		// 批量走运营的新增接口时用的是同一套口径：长度、逗号、纯标点都会被拒。
		// 默认词是自己写的，但清洗仍复用那条规则 —— 免得以后往表里加词时
		// 悄悄塞进一个「纯标点」让全站发言被永久拦下。
		if _, err := normalizeChatBlockWord(word); err != nil {
			continue
		}
		key := moderation.Normalize(word)
		if key == "" {
			continue
		}
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, word)
	}
	return out
}

// EnsureDefaultBlocklist 在 chat_blocklists 表为空时写入默认词库。
//
// 幂等：表里已经有一行就不再写（运营删词、改分类都不会被下一次启动覆盖）。
// 失败只记日志：这是启动期的「填充默认值」，词库写不进去的后果是
// 「少了 20 个广告词」，不该让进程起不来；静态词表（moderation.Check）始终生效。
//
// 为什么不返回 error：唯一的调用点是启动流程（main），那里只能 log.Printf，
// 传一个 error 出去也只会被 log 掉，反而让调用方以为「这次启动失败要退出」。
func (s *Service) EnsureDefaultBlocklist() {
	if s == nil || s.DB == nil {
		return
	}
	var existing int64
	if err := s.DB.Model(&model.ChatBlocklist{}).Count(&existing).Error; err != nil {
		log.Printf("chat: 统计屏蔽词库失败，跳过默认词库写入: %v", err)
		return
	}
	if !shouldSeedDefaultChatBlocklist(existing) {
		return
	}
	words := normalizeDefaultChatBlocklistWords(defaultChatBlocklistWords())
	if len(words) == 0 {
		return
	}

	now := time.Now().UTC()
	rows := make([]model.ChatBlocklist, 0, len(words))
	for _, word := range words {
		rows = append(rows, model.ChatBlocklist{
			ID:        uuid.NewString(),
			Word:      word,
			Category:  string(defaultChatBlocklistCategory),
			CreatedAt: now,
		})
	}
	// Omit("CreatedBy")：这 20 个词是系统默认词，不对应任何管理员；
	// created_by 是 uuid 列，写空串会撞上 Postgres 的语法校验（22P02）让整批插入失败，
	// 只有「不写这一列」才会落到 NULL。
	if err := s.DB.Omit("CreatedBy").Create(&rows).Error; err != nil {
		log.Printf("chat: 写入默认屏蔽词库失败: %v", err)
		return
	}
	// 进程内词库缓存立刻失效：否则默认词最多晚 60 秒才生效（见 chatBlocklistCacheTTL）。
	invalidateChatBlocklistCache()
}
