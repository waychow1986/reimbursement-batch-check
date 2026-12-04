// 端到端故障注入语句（编码计划 12.1）。无依赖，供 e2e/helpers/db-fault.ts 与集成测试 T-R9 共用同一份。
// $1 = 本用例自己创建的上传 id；$2 = 余量行数；$3 = 注入前至少已检查的行数。
// 只在“这份上传正在处理、总行数已知、已检查不少于 $3 行且至少还剩 $2 行未检查”时，断开 worker 处理用的连接（rbc-worker）；
// web 连接（rbc-web）与 worker 锁连接（rbc-worker-lock）不受影响。
// 判断与断开在同一条语句（同一快照）内完成；同时返回判断时的状态，供调用方记录注入点与诊断。
export const INTERRUPT_OWN_UPLOAD_SQL = `
WITH target AS (
  SELECT u.status, u.processed_rows, u.total_rows, u.attempts
    FROM uploads u
   WHERE u.id = $1 AND u.status = 'processing'
     AND u.total_rows IS NOT NULL
     AND u.processed_rows >= $3
     AND u.total_rows - u.processed_rows >= $2)
SELECT (SELECT count(*) FROM target)::int AS injectable,
       (SELECT count(pg_terminate_backend(a.pid))
          FROM pg_stat_activity a
         WHERE a.datname = current_database()
           AND a.application_name = 'rbc-worker'
           AND EXISTS (SELECT 1 FROM target))::int AS terminated,
       (SELECT status FROM target) AS status,
       (SELECT processed_rows FROM target) AS processed_rows,
       (SELECT total_rows FROM target) AS total_rows,
       (SELECT attempts FROM target) AS attempts`;

/** 只读观察（编码计划 12）：只读本用例那份上传的状态与进度字段 */
export const OBSERVE_UPLOAD_SQL = `SELECT status, processed_rows, total_rows, attempts FROM uploads WHERE id = $1`;

/** 注入失败时的诊断（只读）：本数据库中各连接名的会话数（不含本连接），以及持有 worker 锁（727001）的会话的连接名 */
export const DIAG_SESSIONS_SQL = `
SELECT coalesce(nullif(application_name, ''), '(empty)') AS app, count(*)::int AS n
  FROM pg_stat_activity
 WHERE datname = current_database() AND pid <> pg_backend_pid()
 GROUP BY 1 ORDER BY 1`;
export const DIAG_WORKER_LOCK_SQL = `
SELECT coalesce(nullif(a.application_name, ''), '(empty)') AS app
  FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
 WHERE l.locktype = 'advisory' AND l.granted AND l.classid = 0 AND l.objid = 727001
   AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())`;

export const INTERRUPT_MARGIN_ROWS = 500;
