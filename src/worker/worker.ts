// 后台 worker 线程（迭代 1 编码计划 6.2；迭代 2 编码计划 S3）：取得 advisory lock 后才处理，多副本时也只有一个处理者。
import { loadConfig } from '../config';
import { createPool } from '../db';
import { log } from '../log';
import { acquireWorkerLock } from './lock';
import { runWorkerLoop } from './loop';

export { WORKER_LOCK } from './lock';

async function run(): Promise<void> {
  const config = loadConfig();
  // 处理用连接名 rbc-worker；挂起的查询最多 2 分钟即报错并按短暂故障处理（编码计划 5.4、D11）
  const pool = createPool(config.db, { max: 3, application_name: 'rbc-worker', query_timeout: 120000 });
  await acquireWorkerLock(pool, {
    onLost: (e) => {
      log('error', 'worker.lock_connection_lost', 'worker lock connection lost', { errorName: e.name });
      process.exit(1);
    },
  });
  log('info', 'worker.started', 'background worker acquired lock');
  await runWorkerLoop(pool, { rowDelayMs: config.processingRowDelayMs });
}

run().catch((e: unknown) => {
  log('error', 'worker.failed', 'background worker stopped', { errorName: e instanceof Error ? e.name : 'unknown' });
  process.exit(1);
});
