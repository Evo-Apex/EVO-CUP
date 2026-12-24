-- 0042 赛事收藏（波 P39）
-- 复合主键即去重；反向查收藏者走 tournament_id 索引。
CREATE TABLE IF NOT EXISTS tournament_favorites (
    user_id       uuid        NOT NULL,
    tournament_id uuid        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, tournament_id)
);

CREATE INDEX IF NOT EXISTS idx_favorites_tournament
    ON tournament_favorites (tournament_id);
