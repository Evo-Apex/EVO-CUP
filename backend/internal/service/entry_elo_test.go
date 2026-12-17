package service

import (
	"testing"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

// TestValidateMinAverageElo：只收 0-9999。
func TestValidateMinAverageElo(t *testing.T) {
	for value, ok := range map[int]bool{-1: false, 0: true, 2400: true, 9999: true, 10000: false} {
		if err := validateMinAverageElo(value); (err == nil) != ok {
			t.Errorf("%d：want ok=%v，got %v", value, ok, err)
		}
	}
}

// TestAverageElo：没有分数的选手按起始分 2400 算，结果保留两位。
func TestAverageElo(t *testing.T) {
	got := averageElo([]model.User{{EloRating: 2500}, {EloRating: 0}, {EloRating: 2600}})
	if got != 2500 {
		t.Fatalf("want 2500，got %v", got)
	}
	if got := averageElo([]model.User{{EloRating: 2400}, {EloRating: 2400}, {EloRating: 2401}}); got != 2400.33 {
		t.Fatalf("want 2400.33，got %v", got)
	}
	if averageElo(nil) != 0 {
		t.Fatal("空名单应为 0")
	}
}

// TestCheckAverageEloWithoutQuery：无限制直接放行；手填的名单查不到 ELO，要拦下来。
func TestCheckAverageEloWithoutQuery(t *testing.T) {
	s := &Service{}
	if err := s.checkAverageElo(0, []model.RosterEntry{{Nickname: "手填"}}); err != nil {
		t.Fatalf("无限制不该拦，got %v", err)
	}
	if err := s.checkAverageElo(2500, []model.RosterEntry{{Nickname: "手填"}}); err == nil {
		t.Fatal("有门槛时手填的名单应拦下")
	}
}
