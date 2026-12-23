-- 绿玩、系列赛 MVP 与逐场复核。撤销只修改有效状态，保留人工决定。
CREATE TABLE IF NOT EXISTS community_medals (
    user_id uuid NOT NULL,
    kind varchar(16) NOT NULL,
    active boolean NOT NULL,
    awarded_at timestamptz NOT NULL,
    reviewer_id uuid NOT NULL,
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, kind)
);
CREATE TABLE IF NOT EXISTS post_reviews (
    tournament_id uuid PRIMARY KEY,
    revision bigint NOT NULL,
    missing bigint NOT NULL DEFAULT 0,
    tags jsonb,
    results jsonb,
    settled_at timestamptz,
    settled_by varchar(64),
    updated_at timestamptz NOT NULL
);
