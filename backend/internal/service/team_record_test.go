package service

import "testing"

// TestBuildTeamRecord：总览按全部比赛算，列表只留最近几场。
func TestBuildTeamRecord(t *testing.T) {
	rows := []teamRecordRow{
		{TournamentID: "c", ChampionTeamID: "me", Games: 6, Wins: 2, Kills: 39, Points: 97},
		{TournamentID: "b", ChampionTeamID: "other", Games: 3, Kills: 4, Points: 9},
		{TournamentID: "a", ChampionTeamID: "me", Games: 5, Wins: 1, Kills: 20, Points: 50},
	}
	record := buildTeamRecord("me", rows, 2)
	if record.Events != 3 || record.Championships != 2 || record.Games != 14 || record.Wins != 3 || record.Kills != 63 {
		t.Fatalf("totals must cover every event, got %+v", record)
	}
	if len(record.Items) != 2 || record.Items[0].TournamentID != "c" || !record.Items[0].Champion || record.Items[1].Champion {
		t.Fatalf("items must keep the newest events, got %+v", record.Items)
	}
	if empty := buildTeamRecord("me", nil, 2); empty.Items == nil || empty.Events != 0 {
		t.Fatalf("no events must give an empty list, got %+v", empty)
	}
}
