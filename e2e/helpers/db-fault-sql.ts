// 端到端故障注入语句（编码计划 12.1）。无依赖，供 e2e/helpers/db-fault.ts 与集成测试 T-R9 共用同一份。
// $1 = 本用例自己创建的上传 id；$2 = 余量行数。
// 只在“这份上传正在处理、总行数已知且至少还剩 $2 行未检查”时，断开 worker 处理用的连接（rbc-worker）；
// web 连接（rbc-web）与 worker 锁连接（rbc-worker-lock）不受影响。
export const INTERRUPT_OWN_UPLOAD_SQL = `
SELECT count(pg_terminate_backend(a.pid))::int AS terminated
  FROM pg_stat_activity a
 WHERE a.datname = current_database()
   AND a.application_name = 'rbc-worker'
   AND EXISTS (SELECT 1 FROM uploads u
                WHERE u.id = $1 AND u.status = 'processing'
                  AND u.total_rows IS NOT NULL
                  AND u.total_rows - u.processed_rows >= $2)`;

/** 只读观察（编码计划 12）：只读本用例那份上传的状态与进度字段 */
export const OBSERVE_UPLOAD_SQL = `SELECT status, processed_rows, total_rows, attempts FROM uploads WHERE id = $1`;

export const INTERRUPT_MARGIN_ROWS = 500;
