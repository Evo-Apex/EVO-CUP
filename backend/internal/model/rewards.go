package model

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
)

// RewardType 是一场赛事的奖励方式（2026-12-16 维护者定的）。
type RewardType string

const (
	// RewardTypeNone 没有奖励。
	RewardTypeNone RewardType = "none"
	// RewardTypeEvoPoints 赛后根据最终名次和个人出场比例结算 EP，由授权管理员确认。
	RewardTypeEvoPoints RewardType = "evo_points"
	// RewardTypeCustom 奖品或现金：要写清楚第几名、MVP 各得多少，见 Tournament.Rewards。
	RewardTypeCustom RewardType = "custom"
)

// 奖励明细一行的取值：发给谁（名次 / MVP）、发什么（奖品 / 现金）。
const (
	RewardTargetRank = "rank"
	RewardTargetMVP  = "mvp"
	RewardKindItem   = "item"
	RewardKindCash   = "cash"
)

// RewardItem 是奖励明细的一行。奖品和现金可以混着写，同一名次也可以写几行。
type RewardItem struct {
	Target string `json:"target"`
	// RankFrom / RankTo 是名次范围（含两头），只有一个名次时两个数相同；MVP 都是 0。
	RankFrom int    `json:"rankFrom"`
	RankTo   int    `json:"rankTo"`
	Kind     string `json:"kind"`
	// Name / Quantity 只有奖品用：名次奖励是每支战队得到的数量，MVP 是个人的。
	Name     string `json:"name"`
	Quantity int    `json:"quantity"`
	// Amount 只有现金用，单位是元（人民币），同样按每支战队 / 个人算。
	Amount int `json:"amount"`
}

// RewardList 存成 jsonb，写法和 IntList 一致。
type RewardList []RewardItem

func (s RewardList) Value() (driver.Value, error) {
	if s == nil {
		return "[]", nil
	}
	b, err := json.Marshal(s)
	return string(b), err
}

func (s *RewardList) Scan(src any) error {
	var raw []byte
	switch v := src.(type) {
	case string:
		raw = []byte(v)
	case []byte:
		raw = v
	case nil:
		*s = RewardList{}
		return nil
	default:
		return fmt.Errorf("unsupported type for RewardList: %T", src)
	}
	if len(raw) == 0 {
		*s = RewardList{}
		return nil
	}
	return json.Unmarshal(raw, s)
}
