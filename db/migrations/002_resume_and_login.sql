-- 迭代 2（编码计划第 4 节）

-- 不存在的用户名的失败计次与锁定（规格 FR-020、A-4、A-9）。只存用户名散列，不存明文。
CREATE TABLE login_failures (
  username_hash text PRIMARY KEY,          -- hex(SHA-256(用户名.trim().toLowerCase()))
  failed_attempts int NOT NULL DEFAULT 0,  -- 与 users.failed_attempts 同义：达到 5 时清 0 并锁定
  locked_until timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 升级时：旧版本留下的“处理中”没有检查点（没有逐批落库的问题行），无法接着处理；
-- 一次性按旧的恢复方式重新排队（计一次尝试，满 3 次失败），之后由新逻辑处理。
UPDATE uploads SET
  attempts = attempts + 1,
  status = CASE WHEN attempts + 1 >= 3 THEN 'failed' ELSE 'queued' END,
  failure = CASE WHEN attempts + 1 >= 3 THEN '{"code":"PROCESSING_ERROR"}'::jsonb ELSE NULL END,
  finished_at = CASE WHEN attempts + 1 >= 3 THEN now() ELSE NULL END,
  processed_rows = 0, total_rows = NULL, started_at = NULL, limits_snapshot = NULL
WHERE status = 'processing';
