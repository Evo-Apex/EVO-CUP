package lobby

import (
	"context"
	"errors"
	"testing"
)

func TestMemoryReserveCapacityAndWaitlist(t *testing.T) {
	ctx := context.Background()
	m := NewMemory()
	for i, team := range []string{"t1", "t2", "t3"} {
		out, err := m.Reserve(ctx, "cup", team, 2)
		if err != nil {
			t.Fatalf("reserve %s: %v", team, err)
		}
		want := StatusConfirmed
		if i >= 2 {
			want = StatusWaitlist
		}
		if out.Status != want {
			t.Fatalf("team %s: got %s want %s", team, out.Status, want)
		}
		if i == 2 && out.WaitlistPos != 1 {
			t.Fatalf("waitlist position should be 1, got %d", out.WaitlistPos)
		}
	}
}

func TestMemoryReserveIsIdempotent(t *testing.T) {
	ctx := context.Background()
	m := NewMemory()
	first, _ := m.Reserve(ctx, "cup", "t1", 1)
	second, _ := m.Reserve(ctx, "cup", "t1", 1)
	if first.Status != StatusConfirmed || second.Status != StatusConfirmed {
		t.Fatalf("reserve should be idempotent: %+v %+v", first, second)
	}
	snap, _ := m.Snapshot(ctx, "cup")
	if snap.ConfirmedCount != 1 || len(snap.Waitlist) != 0 {
		t.Fatalf("unexpected snapshot: %+v", snap)
	}
}

func TestMemoryRemovePromotes(t *testing.T) {
	ctx := context.Background()
	m := NewMemory()
	_, _ = m.Reserve(ctx, "cup", "a", 1)
	_, _ = m.Reserve(ctx, "cup", "b", 1)
	_, _ = m.Reserve(ctx, "cup", "c", 1)

	promoted, err := m.Remove(ctx, "cup", "a")
	if err != nil {
		t.Fatalf("remove: %v", err)
	}
	if promoted != "b" {
		t.Fatalf("expected b promoted, got %q", promoted)
	}
	snap, _ := m.Snapshot(ctx, "cup")
	if snap.ConfirmedCount != 1 || len(snap.Waitlist) != 1 || snap.Waitlist[0] != "c" {
		t.Fatalf("unexpected snapshot after promote: %+v", snap)
	}

	if _, err := m.Remove(ctx, "cup", "zzz"); !errors.Is(err, ErrNotRegistered) {
		t.Fatalf("expected ErrNotRegistered, got %v", err)
	}
}

func TestMemoryRemoveWaitlistDoesNotPromote(t *testing.T) {
	ctx := context.Background()
	m := NewMemory()
	_, _ = m.Reserve(ctx, "cup", "a", 1)
	_, _ = m.Reserve(ctx, "cup", "b", 1)
	promoted, err := m.Remove(ctx, "cup", "b")
	if err != nil || promoted != "" {
		t.Fatalf("removing waitlist should not promote: %q %v", promoted, err)
	}
	snap, _ := m.Snapshot(ctx, "cup")
	if snap.ConfirmedCount != 1 || len(snap.Waitlist) != 0 {
		t.Fatalf("unexpected snapshot: %+v", snap)
	}
}

func TestMemoryHydrateRebuildsState(t *testing.T) {
	ctx := context.Background()
	m := NewMemory()
	if err := m.Hydrate(ctx, "cup", 2, []string{"x"}, []string{"y", "z"}); err != nil {
		t.Fatalf("hydrate: %v", err)
	}
	out, _ := m.Reserve(ctx, "cup", "y", 2)
	if out.Status != StatusWaitlist || out.WaitlistPos != 1 {
		t.Fatalf("hydrated waitlist position mismatch: %+v", out)
	}
	out, _ = m.Reserve(ctx, "cup", "x", 2)
	if out.Status != StatusConfirmed {
		t.Fatalf("hydrated confirmed mismatch: %+v", out)
	}
	promoted, _ := m.Remove(ctx, "cup", "x")
	if promoted != "y" {
		t.Fatalf("expected y promoted, got %q", promoted)
	}
}
