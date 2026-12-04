// worker 锁（迭代 1 编码计划 6.2）：取得 advisory lock 后才处理，多副本时也只有一个处理者。
import { Pool, PoolClient } from 'pg';

export const WORKER_LOCK = 727001;

export interface LockOptions {
  /** advisory lock 键（缺省 WORKER_LOCK；集成测试用别的键，避免与同库上的应用实例相互影响） */
  key?: number;
  /** 锁连接断开时的处理（worker 线程中为记录并退出） */
  onLost?: (e: Error) => void;
  /** 锁被别的实例持有时，多久再试一次（缺省 2000 ms） */
  pollMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 取一个专用连接（永不归还连接池），改名为 rbc-worker-lock，等到取得 worker 锁后返回该连接。
 * 用 pg_try_advisory_lock 定时再试，而不是在服务端阻塞等锁：阻塞等待受连接池 query_timeout 约束，
 * 超时后线程退出重启，服务端那次等锁却不会结束，每次重启都会留下一个等锁的会话。
 */
export async function acquireWorkerLock(pool: Pool, opts: LockOptions = {}): Promise<PoolClient> {
  const key = opts.key ?? WORKER_LOCK;
  const lockClient = await pool.connect();
  lockClient.on('error', (e) => opts.onLost?.(e));
  // 锁连接永不归还连接池，改名只作用于它，使其在 pg_stat_activity 中与处理用连接可区分（编码计划 D13）
  await lockClient.query("SET application_name = 'rbc-worker-lock'");
  const pollMs = opts.pollMs ?? 2000;
  for (;;) {
    const r = await lockClient.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [key]);
    if (r.rows[0].ok) return lockClient;
    await sleep(pollMs);
  }
}
