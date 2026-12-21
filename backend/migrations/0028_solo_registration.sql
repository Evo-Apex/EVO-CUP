-- 0028_solo_registration.sql
-- 波 P24：单人报名 + 自定义公开队伍名额。
--
--   tournaments.public_team_slots  公开报名名额：0 = 不限（跟 max_teams 一样）；
--                                  例 20 队总名额、15 公开，剩 5 格留给后台加的自己人。
--   tournaments.solo_enabled       单人报名开关：开了之后没有队的玩家也能以个人身份报名。
--   tournaments.solo_cap           单人名额（正选上限）：满了落单人候补，缺省 60。
--   registrations.solo             单人报名标记：TeamID 指向该玩家的单人队（teams.solo_owner_id）。
--   teams.solo_owner_id            单人队归属玩家：一人一队跨赛事复用，部分唯一索引兜底。
--
-- 存量数据全部落默认值：老赛事 public_team_slots=0（不限，行为不变）、
-- solo_enabled=false（不露单人入口）、solo_cap=60；老报名 solo=false；老队 solo_owner_id=''。
-- AutoMigrate 会建同样的列与部分唯一索引，本文件给手工环境 / 生产 zip 部署用。

ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS public_team_slots integer NOT NULL DEFAULT 0;
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS solo_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS solo_cap integer NOT NULL DEFAULT 60;

ALTER TABLE registrations ADD COLUMN IF NOT EXISTS solo boolean NOT NULL DEFAULT false;

ALTER TABLE teams ADD COLUMN IF NOT EXISTS solo_owner_id varchar(64) NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_solo_owner
    ON teams (solo_owner_id) WHERE solo_owner_id <> '';