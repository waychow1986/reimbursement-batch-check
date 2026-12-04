// 测试环境故障注入与只读观察（编码计划 12、12.1）。只在测试中使用，不加产品端点。
// 用平台注入的 AIDH_DEP_DB_* 连库；只断开 worker 正在处理“本用例自己那份上传”的连接，只读该上传的状态字段。
import { Client } from 'pg';
import { INTERRUPT_MARGIN_ROWS, INTERRUPT_OWN_UPLOAD_SQL, OBSERVE_UPLOAD_SQL } from './db-fault-sql';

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

/**
 * 断开 worker 处理本用例那份上传所用的数据库连接（编码计划 12.1）。
 * 条件（那份正在处理、至少还剩 500 行）不满足时每 200 ms 重新判断，最多 60 秒，超时则明确失败。
 * 返回注入时那份上传的状态。
 */
export async function interruptOwnUpload(uploadId: string, timeoutMs = 60_000): Promise<UploadState> {
  return withClient(async (c) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const before = (await c.query<UploadState>(OBSERVE_UPLOAD_SQL, [uploadId])).rows[0];
      const r = await c.query<{ terminated: number }>(INTERRUPT_OWN_UPLOAD_SQL, [uploadId, INTERRUPT_MARGIN_ROWS]);
      if (r.rows[0].terminated > 0) return before;
      if (Date.now() > deadline) {
        throw new Error(`upload ${uploadId} was not in an injectable processing state within ${timeoutMs} ms (status=${before?.status}, processed=${before?.processed_rows}, total=${before?.total_rows})`);
      }
      await new Promise((res) => setTimeout(res, 200));
    }
  });
}
