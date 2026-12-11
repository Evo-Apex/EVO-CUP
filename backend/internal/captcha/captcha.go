// Package captcha 提供注册验证码的服务端实现：随机码 + SVG 渲染 + 一次性校验。
//
// 为什么不用第三方库 / 外部服务：
//   - 项目目前的依赖面很小（gin/gorm/redis/jwt），引入图形库会牵进字体与 CGO 依赖；
//   - 验证码只需要「人看得懂、脚本批量 OCR 成本高」，7 段数码管造型 + 逐字旋转 + 噪点
//     已经能挡住绝大多数注册机，而 SVG 由浏览器渲染，服务端零依赖。
//
// 为什么存在内存里：
//   - 单个 API 实例时最简单；TTL 只有 5 分钟，进程重启丢一次验证码是可接受的代价。
//   - 多实例部署时把 Store 换成 Redis 实现即可（接口保持一致），见 docs/PERF_V12.md。
package captcha

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"math/big"
	"strings"
	"sync"
	"time"
)

// 默认参数：5 分钟有效、最多试 5 次、5 位数字。
const (
	DefaultTTL         = 5 * time.Minute
	DefaultMaxAttempts = 5
	DefaultCodeLength  = 5
	// sweepEvery 每签发多少个验证码顺手清一次过期项，避免长期运行内存只涨不降。
	sweepEvery = 64
)

// 校验失败的原因。调用方只需要区分「过期/不存在」与「答错」，文案在 handler 层统一。
var (
	ErrNotFound        = errors.New("captcha: not found")
	ErrExpired         = errors.New("captcha: expired")
	ErrMismatch        = errors.New("captcha: mismatch")
	ErrTooManyAttempts = errors.New("captcha: too many attempts")
)

// Options 是 Store 的可调参数；零值等价于默认配置。
type Options struct {
	TTL         time.Duration
	MaxAttempts int
	CodeLength  int
	// DevCode 是本地联调 / 端到端测试用的固定答案（对应 CAPTCHA_DEV_CODE）。
	// 非空时只要提交这个值就通过，但仍要求 id 存在且未过期 —— 这样「没拿验证码就注册」
	// 依然会被拒绝，测试脚本也不用去 OCR。
	DevCode string
}

type entry struct {
	code      string
	expiresAt time.Time
	attempts  int
	ip        string
}

// Store 是进程内的验证码表。
type Store struct {
	mu          sync.Mutex
	entries     map[string]*entry
	now         func() time.Time
	ttl         time.Duration
	maxAttempts int
	codeLength  int
	devCode     string
	issued      uint64
}

// New 构造验证码存储。参数非法时回落到默认值，避免配置写错把注册打挂。
func New(opts Options) *Store {
	ttl := opts.TTL
	if ttl <= 0 {
		ttl = DefaultTTL
	}
	attempts := opts.MaxAttempts
	if attempts <= 0 {
		attempts = DefaultMaxAttempts
	}
	length := opts.CodeLength
	if length <= 0 || length > 8 {
		length = DefaultCodeLength
	}
	return &Store{
		entries:     make(map[string]*entry, 128),
		now:         time.Now,
		ttl:         ttl,
		maxAttempts: attempts,
		codeLength:  length,
		devCode:     strings.TrimSpace(opts.DevCode),
	}
}

// Issue 签发一枚验证码，返回 id 与 SVG 图片（data URI 由 handler 拼）。
func (s *Store) Issue(ip string) (id, code, svg string) {
	code = randomDigits(s.codeLength)
	id = randomID()

	now := s.now()
	s.mu.Lock()
	s.issued++
	if s.issued%sweepEvery == 0 {
		s.sweepLocked(now)
	}
	s.entries[id] = &entry{code: code, expiresAt: now.Add(s.ttl), ip: ip}
	s.mu.Unlock()

	return id, code, RenderSVG(code)
}

// store 直接写入一条已经生成好的验证码。
// RedisStore 在写 Redis 成功后，会顺手在本地留一份兜底，用的就是这个入口。
func (s *Store) store(id, code, ip string) {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.entries[id] = &entry{code: code, expiresAt: now.Add(s.ttl), ip: ip}
}

// Verify 校验一次性验证码。
//
// 语义：无论成功还是失败都会消耗这枚验证码（成功即删，失败累计次数），
// 这样「同一个验证码反复试」最多只能试 maxAttempts 次。
func (s *Store) Verify(id, answer, ip string) error {
	id = strings.TrimSpace(id)
	answer = strings.TrimSpace(answer)
	if id == "" {
		return ErrNotFound
	}

	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()

	item, ok := s.entries[id]
	if !ok {
		return ErrNotFound
	}
	if !now.Before(item.expiresAt) {
		delete(s.entries, id)
		return ErrExpired
	}
	if item.attempts >= s.maxAttempts {
		delete(s.entries, id)
		return ErrTooManyAttempts
	}

	// 联调固定答案：仍然要求 id 存在且未过期，且同样消耗掉这枚验证码。
	if s.devCode != "" && strings.EqualFold(answer, s.devCode) {
		delete(s.entries, id)
		return nil
	}

	if !strings.EqualFold(answer, item.code) {
		item.attempts++
		if item.attempts >= s.maxAttempts {
			delete(s.entries, id)
			return ErrTooManyAttempts
		}
		return ErrMismatch
	}

	delete(s.entries, id)
	return nil
}

// Size 返回当前存活条目数（测试 / 观测用）。
func (s *Store) Size() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.entries)
}

func (s *Store) sweepLocked(now time.Time) {
	for id, item := range s.entries {
		if !now.Before(item.expiresAt) {
			delete(s.entries, id)
		}
	}
}

func randomDigits(n int) string {
	buf := make([]byte, n)
	max := big.NewInt(10)
	for i := 0; i < n; i++ {
		v, err := rand.Int(rand.Reader, max)
		if err != nil {
			// crypto/rand 出错属于系统级故障；退化成时间低位，保证注册流程不中断。
			buf[i] = byte(time.Now().Nanosecond()%10) + '0'
			continue
		}
		buf[i] = byte(v.Int64()) + '0'
	}
	return string(buf)
}

func randomID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return hex.EncodeToString([]byte(time.Now().Format("150405.000000000")))
	}
	return hex.EncodeToString(buf)
}

// SignupGuard 是「同一 IP 每天最多注册几个账号」的软闸门。
//
// 之所以放在进程内而不是数据库：注册接口本来就有 5 次/分钟的限流，
// 这里再叠一层日配额，目标是挡住「换邮箱批量注册」而不是精确计费；
// 进程重启清零对攻击者的收益很低（他们要重新等窗口），运维成本却是零。
type SignupGuard struct {
	mu     sync.Mutex
	day    string
	counts map[string]int
	limit  int
	now    func() time.Time
}

// NewSignupGuard 构造日配额守卫；limit<=0 表示不限制。
func NewSignupGuard(limit int) *SignupGuard {
	return &SignupGuard{counts: make(map[string]int, 32), limit: limit, now: time.Now}
}

// Allow 判断这个 IP 今天还能不能注册。
func (g *SignupGuard) Allow(ip string) bool {
	if g == nil || g.limit <= 0 {
		return true
	}
	ip = strings.TrimSpace(ip)
	if ip == "" {
		// 拿不到 IP 时不拦：本地开发与反向代理异常时不该把注册打死。
		return true
	}
	today := g.now().UTC().Format("2006-01-02")
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.day != today {
		g.day = today
		g.counts = make(map[string]int, 32)
	}
	return g.counts[ip] < g.limit
}

// Record 记一次成功注册。
func (g *SignupGuard) Record(ip string) {
	if g == nil || g.limit <= 0 {
		return
	}
	ip = strings.TrimSpace(ip)
	if ip == "" {
		return
	}
	today := g.now().UTC().Format("2006-01-02")
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.day != today {
		g.day = today
		g.counts = make(map[string]int, 32)
	}
	g.counts[ip]++
}

// Count 返回该 IP 今天已注册的数量（测试 / 观测用）。
func (g *SignupGuard) Count(ip string) int {
	if g == nil {
		return 0
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.counts[strings.TrimSpace(ip)]
}
