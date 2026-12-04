// 后台 worker 线程（迭代 1 编码计划 6.2；迭代 2 编码计划 S3）：取得 advisory lock 后才处理，多副本时也只有一个处理者。
import { loadConfig } from '../config';
import { createPool } from '../db';
import { log } from '../log';
import { runWorkerLoop } from './loop';

export const WORKER_LOCK = 727001;

async function run(): Promise<void> {
  const config = loadConfig();
  // 处理用连接名 rbc-worker；挂起的查询最多 2 分钟即报错并按短暂故障处理（编码计划 5.4、D11）
  const pool = createPool(config.db, { max: 3, application_name: 'rbc-worker', query_timeout: 120000 });
  const lockClient = await pool.connect();
  lockClient.on('error', (e) => {
    log('error', 'worker.lock_connection_lost', 'worker lock connection lost', { errorName: e.name });
    process.exit(1);
  });
  // 锁连接永不归还连接池，改名只作用于它，使其在 pg_stat_activity 中与处理用连接可区分（编码计划 D13）
  await lockClient.query("SET application_name = 'rbc-worker-lock'");
  await lockClient.query('SELECT pg_advisory_lock($1)', [WORKER_LOCK]);
  log('info', 'worker.started', 'background worker acquired lock');
  await runWorkerLoop(pool, { rowDelayMs: config.processingRowDelayMs });
}

run().catch((e: unknown) => {
  log('error', 'worker.failed', 'background worker stopped', { errorName: e instanceof Error ? e.name : 'unknown' });
  process.exit(1);
});
