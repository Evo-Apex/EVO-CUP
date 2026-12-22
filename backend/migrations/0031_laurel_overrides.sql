CREATE TABLE IF NOT EXISTS laurel_overrides (
  tournament_id uuid NOT NULL,
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  granted boolean NOT NULL,
  match_number integer NOT NULL,
  note varchar(300) NOT NULL,
  reviewer_id uuid NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tournament_id, team_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_laurel_overrides_user_id ON laurel_overrides (user_id);
