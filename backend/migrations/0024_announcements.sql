-- 0024_announcements.sql
-- 后台公告表：管理员创建 / 编辑 / 发布 / 下架，发布后用户端弹窗一次。
-- 不跑 AutoMigrate 的环境手工执行；跑 AutoMigrate 的环境由 Migrate() 建表。

CREATE TABLE IF NOT EXISTS announcements (
    id         uuid PRIMARY KEY,
    title      varchar(160) NOT NULL,
    body       text NOT NULL DEFAULT '',
    published  boolean NOT NULL DEFAULT false,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_announcements_published ON announcements (published, created_at DESC);