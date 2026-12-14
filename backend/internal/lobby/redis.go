package lobby

import (
	"context"
	"errors"
	"fmt"
	"strconv"

	"github.com/redis/go-redis/v9"
)

// Redis 使用 Lua 脚本在 Redis 侧原子完成 “名额判断 + 落位”，
// 是生产环境下的默认实现（避免多实例并发超卖）。
type Redis struct {
	client *redis.Client
}

const keyPrefix = "apexnexus:"

func key(kind, tournamentID string) string {
	return fmt.Sprintf("%s%s:%s", keyPrefix, kind, tournamentID)
}

// NewRedis 构造 Redis 分配器。
func NewRedis(client *redis.Client) *Redis {
	return &Redis{client: client}
}

var reserveScript = redis.NewScript(`
local regKey = KEYS[1]
local confKey = KEYS[2]
local wlKey = KEYS[3]
local capKey = KEYS[4]
local seqKey = KEYS[5]
local teamID = ARGV[1]
local capacity = tonumber(ARGV[2])

local existing = redis.call('HGET', regKey, teamID)
if existing == 'confirmed' then
  return {'confirmed', 0, redis.call('SCARD', confKey), redis.call('ZCARD', wlKey)}
end
if existing == 'waitlist' then
  local rank = redis.call('ZRANK', wlKey, teamID)
  local pos = 0
  if rank then pos = rank + 1 end
  return {'waitlist', pos, redis.call('SCARD', confKey), redis.call('ZCARD', wlKey)}
end

if redis.call('EXISTS', capKey) == 0 then
  redis.call('SET', capKey, capacity)
end
local cap = tonumber(redis.call('GET', capKey))
local conf = redis.call('SCARD', confKey)
if conf < cap then
  redis.call('SADD', confKey, teamID)
  redis.call('HSET', regKey, teamID, 'confirmed')
  return {'confirmed', 0, conf + 1, redis.call('ZCARD', wlKey)}
end

local seq = redis.call('INCR', seqKey)
redis.call('ZADD', wlKey, seq, teamID)
redis.call('HSET', regKey, teamID, 'waitlist')
return {'waitlist', redis.call('ZCARD', wlKey), conf, redis.call('ZCARD', wlKey)}
`)

var removeScript = redis.NewScript(`
local regKey = KEYS[1]
local confKey = KEYS[2]
local wlKey = KEYS[3]
local teamID = ARGV[1]

local existing = redis.call('HGET', regKey, teamID)
if not existing then
  return {'missing', ''}
end
redis.call('HDEL', regKey, teamID)
if existing == 'confirmed' then
  redis.call('SREM', confKey, teamID)
  local popped = redis.call('ZPOPMIN', wlKey)
  if popped and popped[1] and popped[1] ~= '' then
    local promoted = popped[1]
    redis.call('SADD', confKey, promoted)
    redis.call('HSET', regKey, promoted, 'confirmed')
    return {'ok', promoted}
  end
  return {'ok', ''}
end
redis.call('ZREM', wlKey, teamID)
return {'ok', ''}
`)

var promoteScript = redis.NewScript(`
local regKey = KEYS[1]
local confKey = KEYS[2]
local wlKey = KEYS[3]
local capKey = KEYS[4]

local cap = tonumber(redis.call('GET', capKey) or '20')
if redis.call('SCARD', confKey) >= cap then
  return ''
end
local popped = redis.call('ZPOPMIN', wlKey)
if not popped or not popped[1] or popped[1] == '' then
  return ''
end
local promoted = popped[1]
redis.call('SADD', confKey, promoted)
redis.call('HSET', regKey, promoted, 'confirmed')
return promoted
`)

// Reserve 原子抢位。
func (r *Redis) Reserve(ctx context.Context, tournamentID, teamID string, capacity int) (Outcome, error) {
	if err := validateReserve(tournamentID, teamID, capacity); err != nil {
		return Outcome{}, err
	}
	if capacity <= 0 {
		capacity = 20
	}
	raw, err := reserveScript.Run(ctx, r.client,
		[]string{
			key("reg", tournamentID),
			key("confirmed", tournamentID),
			key("waitlist", tournamentID),
			key("capacity", tournamentID),
			key("seq", tournamentID),
		},
		teamID, capacity,
	).Result()
	if err != nil {
		return Outcome{}, fmt.Errorf("redis reserve: %w", err)
	}
	values, ok := raw.([]any)
	if !ok || len(values) < 4 {
		return Outcome{}, fmt.Errorf("redis reserve: unexpected reply %T", raw)
	}
	status, _ := values[0].(string)
	return Outcome{
		Status:         Status(status),
		WaitlistPos:    toInt(values[1]),
		ConfirmedCount: toInt(values[2]),
		WaitlistCount:  toInt(values[3]),
	}, nil
}

// Remove 移除队伍并原子递补。
func (r *Redis) Remove(ctx context.Context, tournamentID, teamID string) (string, error) {
	raw, err := removeScript.Run(ctx, r.client,
		[]string{
			key("reg", tournamentID),
			key("confirmed", tournamentID),
			key("waitlist", tournamentID),
		},
		teamID,
	).Result()
	if err != nil {
		return "", fmt.Errorf("redis remove: %w", err)
	}
	values, ok := raw.([]any)
	if !ok || len(values) < 2 {
		return "", fmt.Errorf("redis remove: unexpected reply %T", raw)
	}
	if values[0] == "missing" {
		return "", ErrNotRegistered
	}
	promoted, _ := values[1].(string)
	return promoted, nil
}

// Promote 主动递补。
func (r *Redis) Promote(ctx context.Context, tournamentID string) (string, error) {
	raw, err := promoteScript.Run(ctx, r.client,
		[]string{
			key("reg", tournamentID),
			key("confirmed", tournamentID),
			key("waitlist", tournamentID),
			key("capacity", tournamentID),
		},
	).Result()
	if err != nil {
		return "", fmt.Errorf("redis promote: %w", err)
	}
	teamID, _ := raw.(string)
	return teamID, nil
}

// Snapshot 返回只读镜像。
func (r *Redis) Snapshot(ctx context.Context, tournamentID string) (Snapshot, error) {
	pipe := r.client.Pipeline()
	confCmd := pipe.SCard(ctx, key("confirmed", tournamentID))
	waitCmd := pipe.ZRange(ctx, key("waitlist", tournamentID), 0, -1)
	capCmd := pipe.Get(ctx, key("capacity", tournamentID))
	_, err := pipe.Exec(ctx)
	if err != nil && !errors.Is(err, redis.Nil) {
		return Snapshot{}, fmt.Errorf("redis snapshot: %w", err)
	}
	capValue, err := capCmd.Int()
	if err != nil {
		capValue = 20
	}
	return Snapshot{
		Capacity:       capValue,
		ConfirmedCount: int(confCmd.Val()),
		Waitlist:       waitCmd.Val(),
	}, nil
}

// Hydrate 用数据库状态重建 Redis 键。
func (r *Redis) Hydrate(ctx context.Context, tournamentID string, capacity int, confirmed, waitlist []string) error {
	if capacity <= 0 {
		capacity = 20
	}
	keys := []string{
		key("reg", tournamentID),
		key("confirmed", tournamentID),
		key("waitlist", tournamentID),
		key("capacity", tournamentID),
		key("seq", tournamentID),
	}
	pipe := r.client.TxPipeline()
	pipe.Del(ctx, keys...)
	pipe.Set(ctx, key("capacity", tournamentID), capacity, 0)
	for _, teamID := range confirmed {
		pipe.SAdd(ctx, key("confirmed", tournamentID), teamID)
		pipe.HSet(ctx, key("reg", tournamentID), teamID, "confirmed")
	}
	var seq int64
	for _, teamID := range waitlist {
		seq++
		pipe.ZAdd(ctx, key("waitlist", tournamentID), redis.Z{Score: float64(seq), Member: teamID})
		pipe.HSet(ctx, key("reg", tournamentID), teamID, "waitlist")
	}
	if seq > 0 {
		pipe.Set(ctx, key("seq", tournamentID), seq, 0)
	}
	if _, err := pipe.Exec(ctx); err != nil {
		return fmt.Errorf("redis hydrate: %w", err)
	}
	return nil
}

func toInt(v any) int {
	switch n := v.(type) {
	case int64:
		return int(n)
	case int:
		return n
	case string:
		i, err := strconv.Atoi(n)
		if err == nil {
			return i
		}
	}
	return 0
}

var _ Allocator = (*Redis)(nil)
