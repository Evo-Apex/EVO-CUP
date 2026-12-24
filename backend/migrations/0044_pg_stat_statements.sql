-- 波 P47：慢查询可观测。
-- 前置：postgres 容器 shared_preload_libraries=pg_stat_statements（compose command），
-- 需要容器重建（数据卷不动）。本文件在重建后执行一次即可。
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
