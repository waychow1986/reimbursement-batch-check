// 进度数字（编码计划第 6 节、13.2 T-P1～T-P4；规格 FR-012～FR-016；AC-5）。
// 这组测试守护“已检查 X / 共 Y 行”的计算：以后改版若把进度算错，测试不通过（FR-016）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { bootstrapAdmin } from '../../src/auth/bootstrap';
import { claimNext, processUpload, PROGRESS_EVERY_MS } from '../../src/worker/process';
import { goodRow, makeXlsx } from '../fixtures/make';
import { setupTestDb, TestDb } from './helpers';
import { ADMIN_PW, Agent, createFinance, FinanceUser } from './session-helpers';

let db: TestDb;
let app: Express;
let fa: FinanceUser;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 0;

async function upload(agent: Agent, buf: Buffer, fileName: string): Promise<string> {
  const r = await agent.post('/api/uploads').field('checkMonth', '2026-11').field('mode', 'new').attach('file', buf, fileName);
  expect(r.status).toBe(201);
  return r.body.upload.id;
}
const rowsOf = (n: number, p: string) => Array.from({ length: n }, (_, i) => goodRow(i + 1, i % 7 === 0 ? { 金额: 'x' } : {}, `${p}-`));

beforeAll(async () => {
  db = await setupTestDb();
  await bootstrapAdmin(db.pool, ADMIN_PW);
  app = createApp({ pool: db.pool });
  fa = await createFinance(app, 'prog-a', '张敏');
});
afterAll(async () => { await db.cleanup(); });

describe('T-P1 X ≤ Y、X ≤ 实际、滞后 ≤ 最近 3 秒、X 不减、Y 恒定、完成时 X = Y', () => {
  it('sampled every 50ms against the actual checked-row count', async () => {
    seq++;
    const id = await upload(fa.agent, await makeXlsx(rowsOf(3000, `P1${seq}`)), 'p1.xlsx');
    expect(await claimNext(db.pool)).toBe(id);
    const actual: { t: number; n: number }[] = [{ t: Date.now(), n: 0 }];
    const actualAt = (t: number) => { let n = 0; for (const a of actual) { if (a.t <= t) n = a.n; else break; } return n; };
    const samples: { sent: number; recv: number; x: number; y: number | null; status: string }[] = [];
    let running = true;
    const sampler = (async () => {
      while (running) {
        const sent = Date.now();
        const r = (await db.pool.query('SELECT processed_rows AS x, total_rows AS y, status FROM uploads WHERE id = $1', [id])).rows[0];
        samples.push({ sent, recv: Date.now(), x: r.x, y: r.y, status: r.status });
        await sleep(50);
      }
    })();
    await processUpload(db.pool, id, { rowDelayMs: 2, onRowChecked: (n) => actual.push({ t: Date.now(), n }) });
    running = false; await sampler;
    const fin = (await db.pool.query('SELECT processed_rows AS x, total_rows AS y, status FROM uploads WHERE id = $1', [id])).rows[0];
    expect(fin).toEqual({ x: 3000, y: 3000, status: 'completed' });
    expect(samples.length).toBeGreaterThan(50);
    let prev = 0;
    for (const s of samples) {
      if (s.y !== null) {
        expect(s.y).toBe(3000);
        expect(s.x).toBeLessThanOrEqual(s.y);
      }
      expect(s.x).toBeLessThanOrEqual(actualAt(s.recv));
      expect(s.x).toBeGreaterThanOrEqual(actualAt(s.sent - 3000));
      expect(s.x).toBeGreaterThanOrEqual(prev);
      prev = s.x;
      if (s.status === 'completed') expect(s.x).toBe(s.y);
    }
    // Y 一出现就不再变为空
    const firstY = samples.findIndex((s) => s.y !== null);
    expect(firstY).toBeGreaterThanOrEqual(0);
    expect(samples.slice(firstY).every((s) => s.y === 3000)).toBe(true);
  }, 120000);
});

describe('T-P2 同一时刻各处数字一致（FR-015）', () => {
  it('detail, list item and queue.current of a queued upload agree while paused between checkpoints', async () => {
    seq++;
    const id = await upload(fa.agent, await makeXlsx(rowsOf(2000, `P2${seq}`)), 'p2.xlsx');
    const queued = await upload(fa.agent, await makeXlsx(rowsOf(3, `P2q${seq}`)), 'p2-q.xlsx');
    expect(await claimNext(db.pool)).toBe(id);
    let release!: () => void;
    let paused!: () => void;
    const pausedP = new Promise<void>((r) => { paused = r; });
    let n = 0;
    const done = processUpload(db.pool, id, {
      rowDelayMs: 1, progressEveryRows: 250,
      onProgress: (x) => { n++; if (n === 3) { paused(); return new Promise<void>((r) => { release = r; }); } return x; },
    });
    await pausedP;
    const d = (await fa.agent.get(`/api/uploads/${id}`)).body.upload;
    const list = (await fa.agent.get('/api/uploads?pageSize=100')).body.items.find((x: { id: string }) => x.id === id);
    const q = (await fa.agent.get(`/api/uploads/${queued}`)).body.upload;
    release();
    await done;
    expect(d.status).toBe('processing');
    expect(d.processedRows).toBeGreaterThan(0);
    expect(d.processedRows).toBeLessThan(2000);
    expect(d.totalRows).toBe(2000);
    expect({ processedRows: list.processedRows, totalRows: list.totalRows }).toEqual({ processedRows: d.processedRows, totalRows: d.totalRows });
    expect(q.queue.current).toEqual({ fileName: 'p2.xlsx', processedRows: d.processedRows, totalRows: d.totalRows });
    expect(await claimNext(db.pool)).toBe(queued);
    await processUpload(db.pool, queued);
  }, 60000);
});

describe('T-P3 总行数不含标题行与完全空白的行（FR-012）', () => {
  it('totalRows equals non-blank data rows while processing and after', async () => {
    seq++;
    const rows: (unknown[] | null)[] = [];
    for (let i = 1; i <= 600; i++) { rows.push(goodRow(i, {}, `P3${seq}-`)); if (i % 100 === 0) rows.push(null); }
    const id = await upload(fa.agent, await makeXlsx(rows), 'p3.xlsx');
    expect(await claimNext(db.pool)).toBe(id);
    let mid: { totalRows: number; processedRows: number } | null = null;
    await processUpload(db.pool, id, {
      progressEveryRows: 200,
      onProgress: async (x) => { if (!mid && x < 600) mid = (await fa.agent.get(`/api/uploads/${id}`)).body.upload; },
    });
    expect(mid).toMatchObject({ totalRows: 600 });
    const d = (await fa.agent.get(`/api/uploads/${id}`)).body.upload;
    expect(d).toMatchObject({ status: 'completed', totalRows: 600, processedRows: 600 });
  }, 60000);
});

describe('T-P4 进度写入间隔（FR-013）', () => {
  it(`checkpoints are written at most ${PROGRESS_EVERY_MS} ms apart (+ one row of checking and delay)`, async () => {
    seq++;
    const id = await upload(fa.agent, await makeXlsx(rowsOf(2000, `P4${seq}`)), 'p4.xlsx');
    expect(await claimNext(db.pool)).toBe(id);
    const delay = 2;
    const times: number[] = [];
    const t0 = Date.now();
    await processUpload(db.pool, id, { rowDelayMs: delay, onProgress: () => { times.push(Date.now()); } });
    expect(times.length).toBeGreaterThan(3);
    const gaps = [times[0] - t0, ...times.slice(1).map((t, i) => t - times[i])];
    // 行延时按 20 行合并等待（20 × delay），再加一次写库的耗时余量
    const limit = 500 + 20 * delay + 150;
    expect(Math.max(...gaps.slice(1))).toBeLessThanOrEqual(limit);
    expect(PROGRESS_EVERY_MS).toBeLessThanOrEqual(500);
  }, 60000);
});
