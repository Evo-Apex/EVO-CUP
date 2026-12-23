-- 站点按账号保存永久 EP 快照和只追加的凭证。与 AutoMigrate 同一套表。
CREATE TABLE IF NOT EXISTS ep_accounts (
    user_id uuid PRIMARY KEY,
    available bigint NOT NULL CONSTRAINT ep_available_nonnegative CHECK (available >= 0),
    frozen bigint NOT NULL CONSTRAINT ep_frozen_nonnegative CHECK (frozen >= 0),
    updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS ep_entries (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    key varchar(192) NOT NULL,
    kind varchar(40) NOT NULL,
    reference varchar(128) NOT NULL,
    actor_id uuid,
    reason varchar(500) NOT NULL,
    available_delta bigint NOT NULL,
    frozen_delta bigint NOT NULL,
    available_before bigint NOT NULL,
    frozen_before bigint NOT NULL,
    available_after bigint NOT NULL,
    frozen_after bigint NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT ep_entry_available CHECK (
        available_before >= 0 AND available_after >= 0 AND available_before + available_delta = available_after
    ),
    CONSTRAINT ep_entry_frozen CHECK (
        frozen_before >= 0 AND frozen_after >= 0 AND frozen_before + frozen_delta = frozen_after
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ep_entries_key ON ep_entries(key);
CREATE INDEX IF NOT EXISTS idx_ep_history ON ep_entries(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ep_settlements (
    tournament_id uuid NOT NULL,
    revision bigint NOT NULL,
    title varchar(120) NOT NULL,
    multiplier numeric(5,2) NOT NULL,
    played bigint NOT NULL,
    rows jsonb NOT NULL,
    token varchar(64) NOT NULL,
    actor_id uuid NOT NULL,
    reason varchar(200) NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (tournament_id,revision)
);

CREATE TABLE IF NOT EXISTS ep_sources (
    fingerprint varchar(64) PRIMARY KEY,
    tournament_id uuid NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ep_sources_tournament_id ON ep_sources(tournament_id);

-- 旧库保留已有凭证，只给尚无指纹记录的已结算赛事补记仍在库的终局数据。
DO $$ BEGIN
    IF to_regclass('overstat_imports') IS NOT NULL THEN
        INSERT INTO ep_sources(fingerprint, tournament_id)
        SELECT i.fingerprint, i.tournament_id FROM overstat_imports i
        WHERE i.fingerprint <> '' AND i.final
            AND EXISTS (SELECT 1 FROM ep_settlements WHERE tournament_id = i.tournament_id)
            AND NOT EXISTS (SELECT 1 FROM ep_sources WHERE tournament_id = i.tournament_id)
        ON CONFLICT DO NOTHING;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION ep_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'EP records are append-only';
END $$;
CREATE OR REPLACE TRIGGER ep_entries_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON ep_entries
    FOR EACH STATEMENT EXECUTE FUNCTION ep_append_only();
CREATE OR REPLACE TRIGGER ep_settlements_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON ep_settlements
    FOR EACH STATEMENT EXECUTE FUNCTION ep_append_only();
CREATE OR REPLACE TRIGGER ep_sources_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON ep_sources
    FOR EACH STATEMENT EXECUTE FUNCTION ep_append_only();
