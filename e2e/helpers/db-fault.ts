// 测试环境故障注入与只读观察（编码计划 12、12.1）。只在测试中使用，不加产品端点。
// 用平台注入的 AIDH_DEP_DB_* 连库；只断开 worker 正在处理“本用例自己那份上传”的连接，只读该上传的状态字段。
import { Client } from 'pg';
import { DIAG_SESSIONS_SQL, DIAG_WORKER_LOCK_SQL, INTERRUPT_MARGIN_ROWS, INTERRUPT_OWN_UPLOAD_SQL, OBSERVE_UPLOAD_SQL } from './db-fault-sql';

function dbConfig() {
  const address = process.env.AIDH_DEP_DB_ADDRESS;
  if (!address) {
    throw new Error('AIDH_DEP_DB_ADDRESS is required: fault-injection cases connect to the test database (AIDH_DEP_DB_*) to interrupt only their own upload');
  }
  const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(address.trim());
  if (!m) throw new Error('AIDH_DEP_DB_ADDRESS is not host[:port]');
  const sslmode = (process.env.AIDH_DEP_DB_SSLMODE || 'disable').toLowerCase();
  return {
    host: m[1],
    port: m[2] ? Number(m[2]) : 5432,
    database: process.env.AIDH_DEP_DB_DATABASE,
    user: process.env.AIDH_DEP_DB_USER,
    password: process.env.AIDH_DEP_DB_PASSWORD,
    ssl: sslmode === 'require' ? { rejectUnauthorized: true } : undefined,
    application_name: 'rbc-e2e',
  };
}

async function withClient<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client(dbConfig());
  c.on('error', () => undefined);
  await c.connect();
  try { return await fn(c); } finally { await c.end().catch(() => undefined); }
}

export interface UploadState { status: string; processed_rows: number; total_rows: number | null; attempts: number }

/** 只读本用例那份上传的状态、进度与已中断次数。 */
export async function observeUpload(uploadId: string): Promise<UploadState> {
  return withClient(async (c) => {
    const r = await c.query<UploadState>(OBSERVE_UPLOAD_SQL, [uploadId]);
    if (!r.rows[0]) throw new Error(`upload ${uploadId} not found in the test database`);
    return r.rows[0];
  });
}

export interface InterruptOptions {
  /** 注入前那份上传至少已检查的行数（缺省 0） */
  minProcessed?: number;
  /** 等待可注入状态的上限（缺省 60 秒） */
  timeoutMs?: number;
}

/**
 * 断开 worker 处理本用例那份上传所用的数据库连接（编码计划 12.1）。
 * 用同一个连接每 25 ms 执行一次“判断 + 断开”的单条语句，判断与断开之间没有往返间隔；
 * 条件（那份正在处理、已检查不少于 minProcessed 行、至少还剩 500 行）不满足时继续等待。
 * 那份已结束（已完成或无法处理）或超时则立即明确失败，并附诊断（各连接名的会话数、worker 锁持有者）。
 * 返回注入时（同一快照）那份上传的状态。
 */
export async function interruptOwnUpload(uploadId: string, opts: InterruptOptions = {}): Promise<UploadState> {
  const minProcessed = opts.minProcessed ?? 0;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  return withClient(async (c) => {
    const deadline = Date.now() + timeoutMs;
    let injectableSeen = 0;
    for (;;) {
      const r = (await c.query<UploadState & { injectable: number; terminated: number }>(
        INTERRUPT_OWN_UPLOAD_SQL, [uploadId, INTERRUPT_MARGIN_ROWS, minProcessed])).rows[0];
      if (r.terminated > 0) {
        return { status: r.status, processed_rows: r.processed_rows, total_rows: r.total_rows, attempts: r.attempts };
      }
      if (r.injectable > 0) injectableSeen += 1;
      if (r.injectable === 0) {
        const now = (await c.query<UploadState>(OBSERVE_UPLOAD_SQL, [uploadId])).rows[0];
        const ended = !now || (now.status !== 'queued' && now.status !== 'processing');
        if (ended || Date.now() > deadline) {
          throw new Error(await diagnose(c, uploadId, now, minProcessed, injectableSeen, ended ? 'ended before it could be interrupted' : `not interrupted within ${timeoutMs} ms`));
        }
      } else if (Date.now() > deadline) {
        throw new Error(await diagnose(c, uploadId, r, minProcessed, injectableSeen, `not interrupted within ${timeoutMs} ms`));
      }
      await new Promise((res) => setTimeout(res, 25));
    }
  });
}

/**
 * 故障注入的前置条件：本数据库上的 worker 锁由本应用（锁连接名 rbc-worker-lock）持有。
 * 锁被别的连接持有时（例如同一测试数据库上还连着不设连接名的旧版本实例），上传由那个实例处理，
 * 注入找不到 rbc-worker 连接；此时明确失败并说明原因，而不是等那份上传处理完再失败。
 */
export async function expectOwnWorkerHoldsLock(timeoutMs = 30_000): Promise<void> {
  await withClient(async (c) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const holders = (await c.query<{ app: string }>(DIAG_WORKER_LOCK_SQL)).rows.map((x) => x.app);
      if (holders.length === 1 && holders[0] === 'rbc-worker-lock') return;
      if (Date.now() > deadline) {
        const sessions = (await c.query<{ app: string; n: number }>(DIAG_SESSIONS_SQL)).rows.map((x) => `${x.app}=${x.n}`).join(', ');
        throw new Error('test environment precondition: the worker lock on this database is not held by this application ' +
          `(holder: ${holders.join(', ') || '(none)'}; sessions by application_name: ${sessions || '(none)'}). ` +
          'Another application instance connected to the same test database is processing uploads; fault injection cannot target it.');
      }
      await new Promise((res) => setTimeout(res, 500));
    }
  });
}

async function diagnose(c: Client, uploadId: string, s: UploadState | undefined, minProcessed: number, injectableSeen: number, what: string): Promise<string> {
  const sessions = (await c.query<{ app: string; n: number }>(DIAG_SESSIONS_SQL)).rows.map((x) => `${x.app}=${x.n}`).join(', ');
  const lock = (await c.query<{ app: string }>(DIAG_WORKER_LOCK_SQL)).rows.map((x) => x.app).join(', ') || '(none)';
  return `upload ${uploadId} ${what} (status=${s?.status}, processed=${s?.processed_rows}, total=${s?.total_rows}; ` +
    `required processed>=${minProcessed} and remaining>=${INTERRUPT_MARGIN_ROWS}; injectable polls without a matching rbc-worker session=${injectableSeen}; ` +
    `sessions in this database by application_name: ${sessions || '(none)'}; worker lock holder: ${lock})`;
}
