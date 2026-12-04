// 故障恢复（编码计划 13.2 T-R0～T-R9、T-M1）：真实 PostgreSQL + 进程内断连代理。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import request from 'supertest';
import { Pool } from 'pg';
import { createApp } from '../../src/app';
import { loadDbConfig } from '../../src/config';
import { createPool, migrate, migrationsDir, poolConfig, watchPool } from '../../src/db';
import { loadWorkbook } from '../../src/xlsx';
import { INTERRUPT_OWN_UPLOAD_SQL } from '../../e2e/helpers/db-fault-sql';
import { bootstrapAdmin } from '../../src/auth/bootstrap';
import { LoopOptions, runWorkerLoop } from '../../src/worker/loop';
import { acquireWorkerLock } from '../../src/worker/lock';
import { goodRow, makeXlsx } from '../fixtures/make';
import { setupTestDb, TestDb } from './helpers';
import { startPgProxy, PgProxy } from './pg-proxy';
import { ADMIN_PW, Agent, createFinance, FinanceUser } from './session-helpers';

let db: TestDb;
let app: Express;
let fa: FinanceUser;
let proxy: PgProxy;
const MONTH = '2026-11';
const FAST = { stableCheckMs: 300 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function upload(agent: Agent, buf: Buffer, fileName: string, fields: Record<string, string> = {}): Promise<string> {
  let req = agent.post('/api/uploads').field('checkMonth', fields.checkMonth ?? MONTH).field('mode', fields.mode ?? 'new');
  if (fields.replacesUploadId) req = req.field('replacesUploadId', fields.replacesUploadId);
  const r = await req.attach('file', buf, fileName);
  expect(r.status).toBe(201);
  return r.body.upload.id;
}

interface State { status: string; processed_rows: number; total_rows: number | null; attempts: number; failure: { code: string } | null }
async function state(id: string): Promise<State> {
  return (await db.pool.query<State>('SELECT status, processed_rows, total_rows, attempts, failure FROM uploads WHERE id = $1', [id])).rows[0];
}
async function waitFor(fn: () => Promise<boolean>, ms: number, step = 100): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(step); }
  return fn();
}

/** 被测 worker：经代理连接真实数据库的连接池 + 进程内主循环 */
function startWorker(opts: LoopOptions = {}): { pool: Pool; stop: () => Promise<void> } {
  const pool = watchPool(new Pool(proxy.config(db.schema, { max: 3, application_name: 'rbc-worker', query_timeout: 120000 })));
  let stopped = false;
  const loop = runWorkerLoop(pool, { rowDelayMs: 1, ...FAST, ...opts }, () => stopped);
  return {
    pool,
    stop: async () => { stopped = true; proxy.restore(); await loop.catch(() => undefined); await pool.end().catch(() => undefined); },
  };
}

let seq = 0;
function bigRows(n: number, prefix: string) {
  return Array.from({ length: n }, (_, i) => goodRow(i + 1, {}, `${prefix}-`));
}

beforeAll(async () => {
  db = await setupTestDb();
  await bootstrapAdmin(db.pool, ADMIN_PW);
  app = createApp({ pool: db.pool });
  fa = await createFinance(app, 'rec-a', '张敏');
  proxy = await startPgProxy();
});
afterAll(async () => { await proxy?.close(); await db.cleanup(); });

describe('T-R0 复现：标记失败的写库也失败后不再卡在“处理中”', () => {
  it('cut while processing (fail-mark also fails), restore without restarting the loop → completes', async () => {
    seq++;
    const id = await upload(fa.agent, await makeXlsx(bigRows(3000, `R0${seq}`)), 'r0.xlsx');
    const w = startWorker({ rowDelayMs: 2 });
    try {
      expect(await waitFor(async () => (await state(id)).processed_rows >= 500, 30000)).toBe(true);
      proxy.cut();
      await sleep(3000);
      proxy.restore();
      const ok = await waitFor(async () => (await state(id)).status === 'completed', 60000, 500);
      const s = await state(id);
      expect(ok, `status=${s.status} processed=${s.processed_rows}`).toBe(true);
    } finally { await w.stop(); }
  }, 120000);
});

/** 含多类问题的表格：金额不正确、同表重复、与历史重复、超上限、缺报销人 */
function variedRows(n: number, prefix: string, historyInvoice: string) {
  return Array.from({ length: n }, (_, k) => {
    const i = k + 1;
    const over: Record<string, unknown> = {};
    if (i % 97 === 0) over.金额 = 'abc';
    if (i % 101 === 0) over.发票号码 = `${prefix}-00000001`;
    if (i % 113 === 0) over.发票号码 = historyInvoice;
    if (i % 89 === 0) over.金额 = 500;
    if (i % 131 === 0) over.报销人 = null;
    return goodRow(i, over, `${prefix}-`);
  });
}

async function resultOf(id: string) {
  const u = (await db.pool.query('SELECT total_rows, problem_rows, issue_counts, processed_rows, status FROM uploads WHERE id = $1', [id])).rows[0];
  const issues = (await db.pool.query('SELECT row_number, cells, issues FROM row_issues WHERE upload_id = $1 ORDER BY row_number', [id])).rows;
  const invoices = (await db.pool.query('SELECT row_number, invoice_norm FROM invoice_entries WHERE upload_id = $1 ORDER BY row_number', [id])).rows;
  const ann = (await db.pool.query<{ annotated: Buffer }>('SELECT annotated FROM upload_files WHERE upload_id = $1', [id])).rows[0].annotated;
  const ws = (await loadWorkbook(ann)).getWorksheet('检查结果')!;
  const sheet: unknown[] = [];
  ws.eachRow({ includeEmpty: true }, (row, r) => row.eachCell({ includeEmpty: true }, (c, col) => {
    sheet.push([r, col, JSON.stringify(c.value), JSON.stringify(c.fill ?? null)]);
  }));
  return { u, issues, invoices, sheet };
}

describe('T-R1 短暂故障后接着处理完，结果与不中断相同（AC-1、AC-4）', () => {
  it('cut 5s mid-way, restore → completed, attempts 1, identical results, progress never decreases', async () => {
    seq++;
    const P = `R1${seq}`;
    await expect(fa.agent.post('/api/limits').send({ name: '交通费', limit: '300' })).resolves.toMatchObject({ status: 201 });
    const hist = await upload(fa.agent, await makeXlsx([goodRow(1, {}, `${P}H-`)]), 'hist.xlsx');
    const file = await makeXlsx(variedRows(3000, P, `${P}H-00000001`));
    const a = await upload(fa.agent, file, 'base.xlsx');
    const w = startWorker({ rowDelayMs: 2 });
    try {
      expect(await waitFor(async () => (await state(a)).status === 'completed', 60000)).toBe(true);
      expect((await state(hist)).status).toBe('completed');
      const b = await upload(fa.agent, file, 'resumed.xlsx', { mode: 'replace', replacesUploadId: a });
      const samples: { t: number; x: number; y: number | null }[] = [];
      let sampling = true;
      const sampler = (async () => {
        while (sampling) {
          const s = await state(b).catch(() => null);
          if (s) samples.push({ t: Date.now(), x: s.processed_rows, y: s.total_rows });
          await sleep(100);
        }
      })();
      expect(await waitFor(async () => (await state(b)).processed_rows >= 800, 60000, 50)).toBe(true);
      const beforeCut = (await state(b)).processed_rows;
      proxy.cut();
      await sleep(5000);
      proxy.restore();
      const restoredAt = Date.now();
      expect(await waitFor(async () => (await state(b)).status === 'completed', 60000)).toBe(true);
      sampling = false; await sampler;
      for (let i = 1; i < samples.length; i++) expect(samples[i].x).toBeGreaterThanOrEqual(samples[i - 1].x);
      const afterRestore = samples.filter((s) => s.t >= restoredAt);
      expect(afterRestore.length).toBeGreaterThan(0);
      expect(afterRestore[0].x).toBeGreaterThanOrEqual(beforeCut);
      expect((await state(b)).attempts).toBe(1);
      const ra = await resultOf(a);
      const rb = await resultOf(b);
      expect(rb.u).toEqual(ra.u);
      expect(rb.u.problem_rows).toBeGreaterThan(50);
      expect(rb.issues).toEqual(ra.issues);
      expect(rb.invoices).toEqual(ra.invoices);
      expect(rb.sheet).toEqual(ra.sheet);
    } finally { await w.stop(); }
  }, 180000);
});

describe('T-R2 三次尝试仍不成功 → 处理时出错（AC-2）', () => {
  it('3 interruptions → failed PROCESSING_ERROR, attempts 3, not processed again', async () => {
    seq++;
    const id = await upload(fa.agent, await makeXlsx(bigRows(6000, `R2${seq}`)), 'r2.xlsx');
    const w = startWorker({ rowDelayMs: 2 });
    try {
      let last = 0;
      for (let k = 0; k < 3; k++) {
        const from = last;
        expect(await waitFor(async () => (await state(id)).processed_rows >= from + 100, 60000, 50)).toBe(true);
        last = (await state(id)).processed_rows;
        proxy.cut();
        await sleep(1000);
        proxy.restore();
      }
      expect(await waitFor(async () => (await state(id)).status === 'failed', 60000)).toBe(true);
      const s = await state(id);
      expect(s).toMatchObject({ status: 'failed', attempts: 3, failure: { code: 'PROCESSING_ERROR' } });
      const d = (await fa.agent.get(`/api/uploads/${id}`)).body.upload;
      expect(d).toMatchObject({ status: 'failed', failureSummary: '系统处理时出错，请重新上传', failure: { code: 'PROCESSING_ERROR' } });
      const p = s.processed_rows;
      await sleep(2000);
      expect(await state(id)).toMatchObject({ status: 'failed', processed_rows: p });
    } finally { await w.stop(); }
  }, 180000);
});

describe('T-R3 恢复后处理中那份接着推进，排队中照常按顺序处理（AC-3）', () => {
  it('processing resumes within 60s of restore; queued complete in order, never failed', async () => {
    seq++;
    const big = await upload(fa.agent, await makeXlsx(bigRows(3000, `R3${seq}`)), 'r3-big.xlsx');
    const q1 = await upload(fa.agent, await makeXlsx(bigRows(20, `R3${seq}q1`)), 'r3-q1.xlsx');
    const q2 = await upload(fa.agent, await makeXlsx(bigRows(20, `R3${seq}q2`)), 'r3-q2.xlsx');
    const w = startWorker({ rowDelayMs: 2 });
    try {
      expect(await waitFor(async () => (await state(big)).processed_rows >= 300, 60000, 50)).toBe(true);
      proxy.cut();
      await sleep(3000);
      const atCut = (await state(big)).processed_rows;
      expect((await state(q1)).status).toBe('queued');
      proxy.restore();
      const t0 = Date.now();
      expect(await waitFor(async () => (await state(big)).processed_rows > atCut, 60000, 100)).toBe(true);
      expect(Date.now() - t0).toBeLessThan(60000);
      expect(await waitFor(async () => (await state(q2)).status === 'completed', 60000)).toBe(true);
      const fin = (await db.pool.query<{ id: string; status: string; attempts: number }>(
        'SELECT id, status, attempts FROM uploads WHERE id = ANY($1) ORDER BY finished_at', [[big, q1, q2]])).rows;
      expect(fin.map((x) => x.id)).toEqual([big, q1, q2]);
      expect(fin.map((x) => x.status)).toEqual(['completed', 'completed', 'completed']);
      expect(fin.map((x) => x.attempts)).toEqual([1, 0, 0]);
    } finally { await w.stop(); }
  }, 180000);
});

describe('T-R4 非短暂故障不重试（FR-006）', () => {
  it('program error → failed immediately, attempts 0', async () => {
    seq++;
    const id = await upload(fa.agent, await makeXlsx(bigRows(200, `R4${seq}`)), 'r4.xlsx');
    const w = startWorker({ progressEveryRows: 50, onProgress: () => { throw new TypeError('boom'); } });
    try {
      expect(await waitFor(async () => (await state(id)).status === 'failed', 30000)).toBe(true);
      expect(await state(id)).toMatchObject({ status: 'failed', attempts: 0, failure: { code: 'PROCESSING_ERROR' } });
    } finally { await w.stop(); }
  }, 60000);
});

describe('T-R6 抖动不耗尽尝试', () => {
  it('3 cut/restore within 2s then stable → completed, attempts 1', async () => {
    seq++;
    const id = await upload(fa.agent, await makeXlsx(bigRows(3000, `R6${seq}`)), 'r6.xlsx');
    const w = startWorker({ rowDelayMs: 2, stableCheckMs: 1000 });
    try {
      expect(await waitFor(async () => (await state(id)).processed_rows >= 300, 60000, 50)).toBe(true);
      for (let k = 0; k < 3; k++) { proxy.cut(); await sleep(350); proxy.restore(); await sleep(300); }
      expect(await waitFor(async () => (await state(id)).status === 'completed', 60000)).toBe(true);
      expect((await state(id)).attempts).toBe(1);
    } finally { await w.stop(); }
  }, 120000);
});

describe('T-R7 数据库断开时接口快速返回 5xx，进程不崩溃（FR-008 服务端一侧）', () => {
  it('GET /api/uploads/:id → 5xx within 10s while cut, 200 after restore', async () => {
    seq++;
    const id = await upload(fa.agent, await makeXlsx(bigRows(5, `R7${seq}`)), 'r7.xlsx');
    const webPool = watchPool(new Pool(proxy.config(db.schema, { max: 3 })));
    try {
      const webApp = createApp({ pool: webPool });
      const agent = request.agent(webApp);
      expect((await agent.post('/api/auth/login').send({ username: fa.username, password: fa.password })).status).toBe(200);
      expect((await agent.get(`/api/uploads/${id}`)).status).toBe(200);
      proxy.cut();
      const t0 = Date.now();
      const r = await agent.get(`/api/uploads/${id}`);
      expect(r.status).toBeGreaterThanOrEqual(500);
      expect(Date.now() - t0).toBeLessThan(10000);
      await sleep(500);
      proxy.restore();
      expect(await waitFor(async () => (await agent.get(`/api/uploads/${id}`)).status === 200, 15000, 300)).toBe(true);
    } finally { proxy.restore(); await webPool.end().catch(() => undefined); }
  }, 60000);
});

describe('T-R9 端到端注入语句只影响本用例那份上传（编码计划 12.1）', () => {
  it('no-op for other/near-finished uploads; terminates only rbc-worker connections', async () => {
    seq++;
    const b = await upload(fa.agent, await makeXlsx(bigRows(4000, `R9${seq}b`)), 'r9-b.xlsx');
    const a = await upload(fa.agent, await makeXlsx(bigRows(50, `R9${seq}a`)), 'r9-a.xlsx');
    const lockLike = new Pool(proxy.config(db.schema, { max: 1, application_name: 'rbc-worker-lock' }));
    const lockClient = await lockLike.connect();
    lockClient.on('error', () => undefined);
    const lockPid = (await lockClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const webPid = (await db.pool.query<{ pid: number; app: string }>("SELECT pg_backend_pid() AS pid, current_setting('application_name') AS app")).rows[0];
    expect(webPid.app).toBe('rbc-web');
    const w = startWorker({ rowDelayMs: 2 });
    try {
      expect(await waitFor(async () => (await state(b)).processed_rows >= 300, 60000, 50)).toBe(true);
      expect((await db.pool.query(INTERRUPT_OWN_UPLOAD_SQL, [a, 500, 0])).rows[0].terminated).toBe(0);
      expect((await db.pool.query(INTERRUPT_OWN_UPLOAD_SQL, [b, 1_000_000, 0])).rows[0].terminated).toBe(0);
      const xb = (await state(b)).processed_rows;
      const t = (await db.pool.query(INTERRUPT_OWN_UPLOAD_SQL, [b, 500, 0])).rows[0].terminated;
      expect(t).toBeGreaterThanOrEqual(1);
      const alive = (await db.pool.query<{ pid: number }>('SELECT pid FROM pg_stat_activity WHERE pid = ANY($1)', [[lockPid, webPid.pid]])).rows;
      expect(alive).toHaveLength(2);
      expect((await lockClient.query('SELECT 1 AS ok')).rows[0].ok).toBe(1);
      expect((await state(b)).processed_rows).toBeGreaterThanOrEqual(xb);
      expect(await waitFor(async () => (await state(a)).status === 'completed', 90000)).toBe(true);
      expect(await state(b)).toMatchObject({ status: 'completed', attempts: 1 });
      expect(await state(a)).toMatchObject({ status: 'completed', attempts: 0 });
    } finally {
      await w.stop();
      lockClient.release(); await lockLike.end().catch(() => undefined);
    }
  }, 180000);
});

describe('T-R10 等待 worker 锁不受查询时限影响，也不留下等锁的会话（测试环境退回的复现）', () => {
  // 别的实例长时间持有 worker 锁时：旧实现的 pg_advisory_lock 受处理用连接池的 query_timeout 约束，
  // 超时后线程退出、5 秒后重启，而服务端那次等锁并不会结束——每次重启留下一个等锁的会话，并写出 error 日志。
  const KEY = 727091; // 与真实 worker 锁不同的键，不影响同库上的应用实例
  async function waiters(): Promise<number> {
    return (await db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = 0 AND objid = $1 AND NOT granted`, [KEY])).rows[0].n;
  }
  it('keeps waiting past query_timeout without leaving a waiting backend; acquires once released', async () => {
    const holder = new Pool(poolConfig(loadDbConfig(), { max: 1, application_name: 'rbc-test-holder' }));
    const hc = await holder.connect();
    await hc.query('SELECT pg_advisory_lock($1)', [KEY]);
    const pool = watchPool(new Pool(poolConfig(loadDbConfig(), { max: 3, application_name: 'rbc-worker', query_timeout: 1000 })));
    let outcome: 'pending' | 'acquired' | 'rejected' = 'pending';
    const p = acquireWorkerLock(pool, { key: KEY, pollMs: 200 }).then(
      (c) => { outcome = 'acquired'; return c; },
      (e: unknown) => { outcome = 'rejected'; throw e; });
    p.catch(() => undefined);
    try {
      await sleep(2500);
      expect(outcome).toBe('pending');
      expect(await waiters()).toBe(0);
      await hc.query('SELECT pg_advisory_unlock($1)', [KEY]);
      expect(await waitFor(async () => outcome === 'acquired', 3000, 50)).toBe(true);
      const lc = await p;
      const me = (await lc.query<{ app: string; held: number }>(
        `SELECT current_setting('application_name') AS app,
                (SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND granted AND pid = pg_backend_pid()) AS held`, [KEY])).rows[0];
      expect(me).toEqual({ app: 'rbc-worker-lock', held: 1 });
      expect(await waiters()).toBe(0);
      await lc.query('SELECT pg_advisory_unlock_all()');
      lc.release();
    } finally {
      await hc.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
      hc.release();
      await holder.end().catch(() => undefined);
      // 旧实现下锁连接从未归还，pool.end() 会一直等；限时结束
      await Promise.race([pool.end().catch(() => undefined), sleep(2000)]);
    }
  }, 30000);
});

describe('T-R5 锁连接断开：线程退出，新线程接管接着处理（A-8、FR-004）', () => {
  const workerJs = path.resolve(__dirname, '../../dist/worker/worker.js');
  it.skipIf(!fs.existsSync(workerJs))('lock connection terminated → thread exits; new thread takes over (attempts 1)', async () => {
    seq++;
    // worker 锁按数据库计（单处理者）：同一数据库上若有别的应用实例在运行，本用例的线程拿不到锁
    const held = await db.pool.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 727001 AND granted`);
    expect(held.rows[0].n, 'another app instance holds the worker lock on this database; stop it before running T-R5').toBe(0);
    const id = await upload(fa.agent, await makeXlsx(bigRows(3000, `R5${seq}`)), 'r5.xlsx');
    const env = { ...process.env, PGOPTIONS: `-c search_path=${db.schema}`, AIDH_SECRET_PROCESSING_ROW_DELAY_MS: '2' };
    const spawn = () => {
      const t = new Worker(workerJs, { env, stdout: true, stderr: true });
      t.stdout.resume(); t.stderr.resume();
      return { t, exited: new Promise<number>((r) => t.on('exit', r)) };
    };
    const first = spawn();
    let second: ReturnType<typeof spawn> | null = null;
    try {
      expect(await waitFor(async () => (await state(id)).processed_rows >= 300, 60000, 50)).toBe(true);
      const term = await db.pool.query<{ n: number }>(
        `SELECT count(pg_terminate_backend(a.pid))::int AS n FROM pg_stat_activity a
          WHERE a.datname = current_database() AND a.application_name = 'rbc-worker-lock'
            AND a.pid IN (SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objid = 727001 AND granted)`);
      expect(term.rows[0].n).toBe(1);
      const code = await Promise.race([first.exited, sleep(15000).then(() => 'timeout' as const)]);
      expect(code).toBe(1);
      const atExit = (await state(id)).processed_rows;
      expect((await state(id)).status).toBe('processing');
      second = spawn();
      expect(await waitFor(async () => (await state(id)).status === 'completed', 90000)).toBe(true);
      expect((await state(id)).attempts).toBe(1);
      expect(atExit).toBeGreaterThan(0);
    } finally {
      await first.t.terminate();
      if (second) await second.t.terminate();
    }
  }, 180000);
});

describe('T-M1 迁移 002 处理旧版本留下的“处理中”', () => {
  it('attempts 0 → queued attempts 1; attempts 2 → failed', async () => {
    const cfg = loadDbConfig();
    const schema = db.schema + '_m';
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
    fs.copyFileSync(path.join(migrationsDir(), '001_init.sql'), path.join(tmp, '001_init.sql'));
    const admin = createPool(cfg, { max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = createPool(cfg, { max: 2, options: `-c search_path=${schema}` });
    try {
      await migrate(pool, tmp);
      const uid = (await pool.query<{ id: string }>(
        `INSERT INTO users(username, display_name, role, password_hash) VALUES ('m1', 'm1', 'finance', 'x') RETURNING id`)).rows[0].id;
      const ins = async (attempts: number) => (await pool.query<{ id: string }>(
        `INSERT INTO uploads(file_name, uploader_id, check_month, status, attempts, processed_rows, total_rows, started_at)
         VALUES ('m.xlsx', $1, '2026-11', 'processing', $2, 10, 20, now()) RETURNING id`, [uid, attempts])).rows[0].id;
      const u0 = await ins(0);
      const u2 = await ins(2);
      await migrate(pool);
      const rows = (await pool.query('SELECT id, status, attempts, processed_rows, total_rows, failure FROM uploads')).rows;
      expect(rows.find((x) => x.id === u0)).toMatchObject({ status: 'queued', attempts: 1, processed_rows: 0, total_rows: null, failure: null });
      expect(rows.find((x) => x.id === u2)).toMatchObject({ status: 'failed', attempts: 3, failure: { code: 'PROCESSING_ERROR' } });
      expect((await pool.query("SELECT to_regclass('login_failures') AS t")).rows[0].t).toBe('login_failures');
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
