// 后台 worker 线程（编码计划 6.2）：取得 advisory lock 后才处理，多副本时也只有一个处理者。
import { loadConfig } from '../config';
import { createPool } from '../db';
import { log } from '../log';
import { claimNext, processUpload, recoverInterrupted } from './process';

export const WORKER_LOCK = 727001;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.db, { max: 3 });
  const lockClient = await pool.connect();
  lockClient.on('error', (e) => {
    log('error', 'worker.lock_connection_lost', 'worker lock connection lost', { errorName: e.name });
    process.exit(1);
  });
  await lockClient.query('SELECT pg_advisory_lock($1)', [WORKER_LOCK]);
  const recovered = await recoverInterrupted(pool);
  log('info', 'worker.started', 'background worker acquired lock', { count: recovered });
  for (;;) {
    let id: string | null = null;
    try {
      id = await claimNext(pool);
    } catch (e) {
      log('error', 'worker.claim_failed', 'failed to claim next upload', { errorName: e instanceof Error ? e.name : 'unknown' });
      await sleep(5000);
      continue;
    }
    if (!id) { await sleep(1000); continue; }
    await processUpload(pool, id, { rowDelayMs: config.processingRowDelayMs });
  }
}

run().catch((e: unknown) => {
  log('error', 'worker.failed', 'background worker stopped', { errorName: e instanceof Error ? e.name : 'unknown' });
  process.exit(1);
});
