package service

import (
	"net/http"
	"testing"
	"time"

	"github.com/YtMour/ApexNexus/backend/internal/model"
)

func TestRegistrationSelectionQualification(t *testing.T) {
	for _, tc := range []struct {
		required bool
		review   string
		want     bool
	}{
		{false, "", true},
		{true, "", false},
		{true, model.RegReviewApproved, true},
		{false, model.RegReviewApproved, true},
		{true, model.RegReviewPending, false},
		{true, model.RegReviewRejected, false},
		{true, model.RegReviewInfoRequests, false},
		{false, model.RegReviewRejected, false},
		{false, "unknown", false},
	} {
		event := &model.Tournament{ReviewRequired: tc.required}
		reg := &model.Registration{ReviewStatus: tc.review}
		if got := registrationEligibleForSelection(event, reg); got != tc.want {
			t.Fatalf("reviewRequired=%v, status=%q: got %v, want %v", tc.required, tc.review, got, tc.want)
		}
	}
}

func TestLegacySeatActionsRespectRoster(t *testing.T) {
	published := time.Now()
	reg := &model.Registration{ReviewStatus: model.RegReviewApproved}
	event := &model.Tournament{Kind: model.KindOfficial, EntryMode: EntryTeams, ReviewRequired: true}
	for _, action := range []RegistrationAction{ActionSelect, ActionBench, ActionPromoteSubstitute} {
		event.RosterPublishedAt = nil
		assertAppErrorStatus(t, checkRegistrationSeatAction(event, reg, action), http.StatusConflict)
		event.RosterPublishedAt = &published
		if err := checkRegistrationSeatAction(event, reg, action); err != nil {
			t.Fatalf("公布后应允许调整名单 %s: %v", action, err)
		}
	}
	reg.ReviewStatus = model.RegReviewPending
	for _, action := range []RegistrationAction{ActionSelect, ActionPromoteSubstitute} {
		assertAppErrorStatus(t, checkRegistrationSeatAction(event, reg, action), http.StatusConflict)
	}
	if err := checkRegistrationSeatAction(event, reg, ActionBench); err != nil {
		t.Fatalf("已公布后允许将待补审的队伍移回待选区: %v", err)
	}
	reg.ReviewStatus = model.RegReviewApproved
	for _, other := range []model.Tournament{
		{Kind: model.KindCommunity, EntryMode: EntryTeams},
		{Kind: model.KindOfficial, EntryMode: EntryMixed},
		{Kind: model.KindOfficial, EntryMode: EntrySolo},
	} {
		if err := checkRegistrationSeatAction(&other, reg, ActionSelect); err != nil {
			t.Fatalf("非手动定名单赛事应保留原入选流程 %s/%s: %v", other.Kind, other.EntryMode, err)
		}
	}
}

func TestReviewInactiveRegistration(t *testing.T) {
	svc := &Service{}
	for _, status := range []model.RegistrationStatus{model.RegDisqualified, model.RegWithdrawn} {
		reg := &model.Registration{Status: status, ReviewStatus: model.RegReviewPending}
		_, err := svc.applyRegistrationReview(&model.User{}, &model.Tournament{}, reg, ActionReviewApprove, "")
		assertAppErrorStatus(t, err, http.StatusConflict)
		if reg.Status != status || reg.ReviewStatus != model.RegReviewPending {
			t.Fatalf("审核不能恢复已失效的报名 %+v", reg)
		}
	}
}

func TestPublishedTeamRegistrations(t *testing.T) {
	rows := []*RegistrationView{
		{Status: string(model.RegConfirmed)},
		{Status: string(model.RegPending)},
		{Status: string(model.RegWaitlist), WaitlistPos: 1},
		{Status: string(model.RegWithdrawn)},
		{Status: string(model.RegWaitlist), WaitlistPos: 2},
		{Status: string(model.RegDisqualified)},
		{Status: string(model.RegConfirmed), Slot: model.RegSlotSubstitute},
	}
	got := publishedTeamRegistrations(rows)
	if len(got) != 3 || got[0] != rows[0] || got[1] != rows[2] || got[2] != rows[4] {
		t.Fatalf("公开名单只能保留正选、候补并维持原顺序 %+v", got)
	}
}
