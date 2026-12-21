-- 0027_roster_published.sql
-- 波 P23 池化报名 + 名单公布：tournaments.roster_published_at。
--
--   1) 列本身由 gorm.AutoMigrate 按 model.Tournament 的字段标签自动建；
--      本文件只是给「不跑 AutoMigrate」的生产环境手工执行用，可重复执行。
--   2) 波 P23 起报名先进池子（pending，不占名额），管理员事后圈定
--      名单（select）与候补；圈完按「公布名单」写时间戳，名单 + 候补对外可见。
--      nil = 未公布：公开侧只显示「N 队已报名 + 报名平均 ELO」。
--   3) 第一次加列时存量赛事一律视为已公布（保留老行为）；之后新建赛事
--      默认 NULL（未公布）。DO 块保证 UPDATE 只在加列那一次执行，
--      重复跑不会把后来未公布的赛事误填。
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'tournaments' AND column_name = 'roster_published_at'
  ) THEN
    ALTER TABLE tournaments ADD COLUMN roster_published_at timestamptz;
    UPDATE tournaments SET roster_published_at = created_at WHERE roster_published_at IS NULL;
  END IF;
END $$;