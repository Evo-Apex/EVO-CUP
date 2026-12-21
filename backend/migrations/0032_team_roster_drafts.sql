CREATE TABLE IF NOT EXISTS team_roster_drafts (
  tournament_id uuid PRIMARY KEY,
  selected_ids jsonb NOT NULL,
  snapshot varchar(64) NOT NULL,
  revision uuid NOT NULL,
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL
);
