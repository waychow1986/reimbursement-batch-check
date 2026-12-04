// 搜索（编码计划第 3、8 节，13.2 T-S1～T-S3；AC-11～AC-13）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { bootstrapAdmin } from '../../src/auth/bootstrap';
import { claimNext, processUpload } from '../../src/worker/process';
import { goodRow, makeXlsx } from '../fixtures/make';
import { setupTestDb, TestDb } from './helpers';
import { ADMIN_PW, Agent, createFinance, FinanceUser } from './session-helpers';

let db: TestDb;
let app: Express;
let fa: FinanceUser;
let fb: FinanceUser;
const ids: Record<string, string> = {};

async function drain(): Promise<void> {
  for (;;) { const id = await claimNext(db.pool); if (!id) return; await processUpload(db.pool, id); }
}
async function upload(agent: Agent, buf: Buffer, fileName: string, checkMonth = '2026-11'): Promise<string> {
  const r = await agent.post('/api/uploads').field('checkMonth', checkMonth).field('mode', 'new').attach('file', buf, fileName);
  expect(r.status).toBe(201);
  return r.body.upload.id;
}
const enc = encodeURIComponent;
const names = (b: { items: { fileName: string }[] }) => b.items.map((x) => x.fileName).sort();

const FILES: [string, 'a' | 'b', string][] = [
  ['销售部_11月报销.xlsx', 'a', '2026-11'],
  ['行政部_11月报销.xlsx', 'a', '2026-11'],
  ['Sales_Nov.xlsx', 'a', '2026-11'],
  ['100%_报销.xlsx', 'a', '2026-11'],
  [`O'Brien "费用".xlsx`, 'a', '2026-11'],
  ['ab.xlsx', 'b', '2026-11'],
  ['销售 部.xlsx', 'b', '2026-11'],
  ['销售部_10月.xlsx', 'b', '2026-10'],
];

beforeAll(async () => {
  db = await setupTestDb();
  await bootstrapAdmin(db.pool, ADMIN_PW);
  app = createApp({ pool: db.pool });
  fa = await createFinance(app, 'srch-a', '张敏');
  fb = await createFinance(app, 'srch-b', '李华');
  let i = 0;
  for (const [n, who, m] of FILES) {
    i++;
    ids[n] = await upload(who === 'a' ? fa.agent : fb.agent, await makeXlsx([goodRow(1, { 报销日期: m === '2026-10' ? '2026-10-05' : '2026-11-05' }, `F${i}-`)]), n, m);
  }
  await drain();
});
afterAll(async () => { await db.cleanup(); });

describe('T-S1 上传记录按文件名搜索（AC-11）', () => {
  it('contains match over all records, combined with filters; total and allTotal', async () => {
    const all = (await fa.agent.get('/api/uploads')).body;
    expect(all.allTotal).toBe(FILES.length);
    expect(all.total).toBe(FILES.length);

    const r = (await fa.agent.get(`/api/uploads?q=${enc('销售部')}`)).body;
    expect(names(r)).toEqual(['销售部_10月.xlsx', '销售部_11月报销.xlsx']);
    expect(r).toMatchObject({ total: 2, allTotal: FILES.length, page: 1, pageSize: 20 });

    expect(names((await fa.agent.get('/api/uploads?q=sales')).body)).toEqual(['Sales_Nov.xlsx']);
    expect(names((await fa.agent.get('/api/uploads?q=SALES_NOV.XLSX')).body)).toEqual(['Sales_Nov.xlsx']);
    expect(names((await fa.agent.get('/api/uploads?q=.xlsx')).body)).toHaveLength(FILES.length);

    expect(names((await fa.agent.get(`/api/uploads?q=${enc('销售部')}&month=2026-10`)).body)).toEqual(['销售部_10月.xlsx']);
    expect(names((await fa.agent.get(`/api/uploads?q=${enc('销售部')}&uploaderId=${fa.id}`)).body)).toEqual(['销售部_11月报销.xlsx']);
    const st = (await fa.agent.get(`/api/uploads?q=${enc('销售部')}&status=completed&uploaderId=${fb.id}&month=2026-10`)).body;
    expect(st).toMatchObject({ total: 1, allTotal: FILES.length });
    expect((await fa.agent.get(`/api/uploads?q=${enc('销售部')}&status=failed`)).body).toMatchObject({ total: 0, items: [], allTotal: FILES.length });

    // 跨页：按搜索结果计算总条数与分页
    const p1 = (await fa.agent.get(`/api/uploads?q=${enc('报销')}&pageSize=2&page=1`)).body;
    const p2 = (await fa.agent.get(`/api/uploads?q=${enc('报销')}&pageSize=2&page=2`)).body;
    expect(p1.total).toBe(3);
    expect(p1.items).toHaveLength(2);
    expect(p2.items).toHaveLength(1);
    expect([...names(p1), ...names(p2)].sort()).toEqual(['100%_报销.xlsx', '行政部_11月报销.xlsx', '销售部_11月报销.xlsx'].sort());

    // 只有空白 = 不搜索；首尾空白忽略
    expect((await fa.agent.get(`/api/uploads?q=${enc('  　 ')}`)).body.total).toBe(FILES.length);
    expect(names((await fa.agent.get(`/api/uploads?q=${enc(' sales ')}`)).body)).toEqual(['Sales_Nov.xlsx']);

    const long = await fa.agent.get(`/api/uploads?q=${enc('报'.repeat(101))}`);
    expect(long.status).toBe(400);
    expect(long.body.error).toMatchObject({ code: 'VALIDATION_FAILED', details: { fields: { q: 'TOO_LONG' } } });
    expect((await fa.agent.get(`/api/uploads?q=${enc('报'.repeat(100))}`)).status).toBe(200);
  });
});

describe('T-S3 字面匹配（AC-13）', () => {
  it('%, _, \\, quotes and inner spaces match literally', async () => {
    const q = async (s: string) => names((await fa.agent.get(`/api/uploads?q=${enc(s)}`)).body);
    expect(await q('%')).toEqual(['100%_报销.xlsx']);
    expect(await q('%_')).toEqual(['100%_报销.xlsx']);
    expect(await q('_')).toEqual(['100%_报销.xlsx', 'Sales_Nov.xlsx', '行政部_11月报销.xlsx', '销售部_10月.xlsx', '销售部_11月报销.xlsx'].sort());
    // 上传时文件名中的路径部分会被去掉，文件名不会含反斜杠：搜反斜杠不报错、也不匹配全部
    expect(await q('\\')).toEqual([]);
    expect(await q("'")).toEqual([`O'Brien "费用".xlsx`]);
    expect(await q('"')).toEqual([`O'Brien "费用".xlsx`]);
    expect(await q('销售 部')).toEqual(['销售 部.xlsx']);
    expect(await q("' OR '1'='1")).toEqual([]);
  });
});

describe('T-S2 结果页按报销人或发票号码搜索（AC-12、AC-13）', () => {
  let id: string;
  beforeAll(async () => {
    // 没有设置类别上限：每行都有“没有设置上限”问题，都是问题行
    const rows: unknown[][] = [];
    for (let i = 1; i <= 30; i++) {
      const over: Record<string, unknown> = { 报销人: i % 3 === 0 ? '张三丰' : i % 3 === 1 ? 'Li Si' : '王五', 发票号码: `FP ${String(1000 + i)} 88` };
      if (i === 7) over.发票号码 = 'FP 0448 12';
      if (i === 8) over.发票号码 = 'FP 0448 12'; // 同表重复
      if (i === 9) { over.发票号码 = null; over.报销人 = '空票 人'; }
      if (i === 10) over.报销人 = '100%_张';
      if (i === 11) over.报销人 = 'A\\B';
      rows.push(goodRow(i, over));
    }
    id = await upload(fa.agent, await makeXlsx(rows), 'issues.xlsx');
    await drain();
  });
  const get = async (qs: string) => {
    const r = await fb.agent.get(`/api/uploads/${id}/issues?${qs}`);
    expect(r.status).toBe(200);
    return r.body as { items: { rowNumber: number; cells: Record<string, string> }[]; total: number; page: number; pageSize: number };
  };
  const rowsOf = (b: { items: { rowNumber: number }[] }) => b.items.map((x) => x.rowNumber);

  it('by reimburser fragment, case-insensitive, across pages', async () => {
    const all = await get('');
    expect(all.total).toBe(30);
    const z = await get(`q=${enc('张三')}`);
    expect(z.total).toBe(9);
    expect(rowsOf(z)).toEqual([4, 7, 13, 16, 19, 22, 25, 28, 31]);
    expect(z.items.every((x) => x.cells.报销人 === '张三丰')).toBe(true);
    expect((await get('q=li%20si')).total).toBe(9);
    const p2 = await get(`q=${enc('张三')}&pageSize=4&page=3`);
    expect(p2).toMatchObject({ total: 9, page: 3, pageSize: 4 });
    expect(rowsOf(p2)).toEqual([31]);
  });

  it('by invoice number ignoring whitespace in term and value', async () => {
    expect(rowsOf(await get(`q=${enc('0448 12')}`))).toEqual([8, 9]);
    expect(rowsOf(await get(`q=${enc('fp044812')}`))).toEqual([8, 9]);
    expect(rowsOf(await get(`q=${enc(' 1012 ')}`))).toEqual([13]);
  });

  it('combined with type; no match; empty invoice only via reimburser; literal special chars', async () => {
    const dup = await get(`type=DUPLICATE_INVOICE&q=${enc('0448')}`);
    expect(rowsOf(dup)).toEqual([8, 9]);
    expect(rowsOf(await get(`type=DUPLICATE_INVOICE&q=${enc('LI SI')}`))).toEqual([8]);
    expect((await get(`type=DUPLICATE_INVOICE&q=${enc('张三丰')}`)).total).toBe(0);
    expect(await get(`q=${enc('不存在的人')}`)).toMatchObject({ total: 0, items: [] });
    expect(rowsOf(await get(`q=${enc('空票')}`))).toEqual([10]);
    expect(rowsOf(await get(`q=${enc('空票 人')}`))).toEqual([10]);
    expect(rowsOf(await get(`q=${enc('%')}`))).toEqual([11]);
    expect(rowsOf(await get(`q=${enc('_')}`))).toEqual([11]);
    expect(rowsOf(await get(`q=${enc('\\')}`))).toEqual([12]);
    expect((await get(`q=${enc("'")}`)).total).toBe(0);
    expect((await get(`q=${enc('   ')}`)).total).toBe(30);
    const long = await fb.agent.get(`/api/uploads/${id}/issues?q=${enc('x'.repeat(101))}`);
    expect(long.status).toBe(400);
    expect(long.body.error.details.fields).toEqual({ q: 'TOO_LONG' });
  });
});
