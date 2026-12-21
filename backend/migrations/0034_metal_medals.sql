CREATE TABLE IF NOT EXISTS metal_medals (
  user_id uuid PRIMARY KEY,
  exempt boolean NOT NULL,
  awarded_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  reviewer_id uuid NOT NULL
);
