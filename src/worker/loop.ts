// worker 主循环（编码计划 5.1）。从 worker.ts 抽出，以便集成测试在进程内运行。
// 每一轮先接管残留的“处理中”，因此短暂故障后不依赖线程或进程重启就能接着处理（规格 FR-004）。
import { Pool } from 'pg';
import { log } from '../log';
import { claimNext, processUpload, ProcessOptions, takeOverInterrupted } from './process';

export interface LoopOptions extends ProcessOptions {
  /** 数据库稳定判定：每隔 stableCheckMs 执行一次 SELECT 1，连续成功 stableChecks 次（编码计划 5.5） */
  stableCheckMs?: number;
  stableChecks?: number;
  /** 没有排队时的轮询间隔 */
  idleMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 等数据库连续可用一段时间再计尝试，避免一次“抖动”耗尽 3 次尝试（编码计划 5.5、D3）。 */
export async function waitDbStable(pool: Pool, opts: LoopOptions = {}, shouldStop: () => boolean = () => false): Promise<void> {
  const every = opts.stableCheckMs ?? 1000;
  const need = opts.stableChecks ?? 3;
  let ok = 0;
  while (ok < need && !shouldStop()) {
    try {
      await pool.query('SELECT 1');
      ok += 1;
    } catch {
      ok = 0;
    }
    if (ok < need) await sleep(every);
  }
}

export async function runWorkerLoop(pool: Pool, opts: LoopOptions = {}, shouldStop: () => boolean = () => false): Promise<void> {
  const idle = opts.idleMs ?? 1000;
  // 启动（含线程或进程重启）后先等数据库稳定，再接管上次留下的“处理中”（编码计划 5.3）
  await waitDbStable(pool, opts, shouldStop);
  while (!shouldStop()) {
    try {
      // 单处理者（advisory lock）：表中的“处理中”一定属于本循环；有残留先接管，再取新排队（FR-005 顺序不变）
      let id = await takeOverInterrupted(pool);
      if (!id) id = await claimNext(pool);
      if (!id) { await sleep(idle); continue; }
      const outcome = await processUpload(pool, id, opts);
      if (outcome === 'interrupted') await waitDbStable(pool, opts, shouldStop);
    } catch (e) {
      log('error', 'worker.claim_failed', 'failed to claim next upload', { errorName: e instanceof Error ? e.name : 'unknown' });
      await waitDbStable(pool, opts, shouldStop);
    }
  }
}
