import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { bootstrapAdmin } from '../../src/auth/bootstrap';
import { claimNext, processUpload, takeOverInterrupted } from '../../src/worker/process';
import { currentMonth } from '../../src/uploads/months';
import { loadWorkbook } from '../../src/xlsx';
import { goodRow, makeXlsx } from '../fixtures/make';
import { setupTestDb, TestDb } from './helpers';
import { ADMIN_PW, Agent, createFinance, FinanceUser } from './session-helpers';

let db: TestDb;
let app: Express;
let fa: FinanceUser;
let fb: FinanceUser;
const MONTH = '2026-11';

/** 只有本文件的 schema，可以放心地清空队列 */
async function drain(): Promise<void> {
  for (;;) {
    const id = await claimNext(db.pool);
    if (!id) return;
    await processUpload(db.pool, id);
  }
}

async function upload(agent: Agent, buf: Buffer, fileName: string, fields: Record<string, string> = {}) {
  let req = agent.post('/api/uploads').field('checkMonth', fields.checkMonth ?? MONTH).field('mode', fields.mode ?? 'new');
  if (fields.replacesUploadId) req = req.field('replacesUploadId', fields.replacesUploadId);
  return req.attach('file', buf, fileName);
}

async function detail(agent: Agent, id: string) {
  const r = await agent.get(`/api/uploads/${id}`);
  expect(r.status).toBe(200);
  return r.body.upload;
}

async function issuesOf(agent: Agent, id: string, query = '') {
  const r = await agent.get(`/api/uploads/${id}/issues${query}`);
  expect(r.status).toBe(200);
  return r.body;
}

let seq = 0;
const inv = (s: string) => `${s}-${seq}`;

beforeAll(async () => {
  db = await setupTestDb();
  await bootstrapAdmin(db.pool, ADMIN_PW);
  app = createApp({ pool: db.pool });
  fa = await createFinance(app, 'up-a', '张敏');
  fb = await createFinance(app, 'up-b', '李华');
  for (const [name, limit] of [['交通费', '300'], ['住宿费', '600'], ['差旅费', '5000']]) {
    expect((await fa.agent.post('/api/limits').send({ name, limit })).status).toBe(201);
  }
});
afterAll(async () => { await db.cleanup(); });

describe('AC4 上传接收', () => {
  it('201 queued, appears in list with month and uploader; chinese file name kept', async () => {
    const buf = await makeXlsx([goodRow(1)]);
    const r = await upload(fa.agent, buf, '销售部_11月报销.xlsx');
    expect(r.status).toBe(201);
    expect(r.body.upload).toMatchObject({
      fileName: '销售部_11月报销.xlsx', status: 'queued', checkMonth: MONTH, uploader: { id: fa.id, displayName: '张敏' },
      replaced: false, totalRows: null, processedRows: 0, problemRows: null, replaces: null, replacedBy: null,
    });
    const list = await fb.agent.get('/api/uploads');
    expect(list.body.items[0]).toMatchObject({ id: r.body.upload.id, checkMonth: MONTH, status: 'queued' });
    await drain();
  });

  it('rejects without creating records', async () => {
    const before = (await db.pool.query('SELECT count(*)::int AS n FROM uploads')).rows[0].n;
    const noFile = await fa.agent.post('/api/uploads').field('checkMonth', MONTH).field('mode', 'new');
    expect(noFile.status).toBe(400);
    expect(noFile.body.error.code).toBe('FILE_REQUIRED');
    const pdf = await upload(fa.agent, Buffer.from('%PDF'), '行政部报销.pdf');
    expect(pdf.status).toBe(400);
    expect(pdf.body.error.code).toBe('NOT_XLSX');
    const xls = await upload(fa.agent, Buffer.from('x'), 'old.XLS');
    expect(xls.body.error.code).toBe('NOT_XLSX');
    const big = await upload(fa.agent, Buffer.alloc(20 * 1024 * 1024 + 1), '全公司报销汇总.xlsx');
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('FILE_TOO_LARGE');
    expect(big.body.error.details.maxBytes).toBe(20971520);
    const buf = await makeXlsx([goodRow(1)]);
    const future = await upload(fa.agent, buf, 'a.xlsx', { checkMonth: '2999-01' });
    expect(future.status).toBe(400);
    expect(future.body.error.details.fields.checkMonth).toBe('OUT_OF_RANGE');
    const old = await upload(fa.agent, buf, 'a.xlsx', { checkMonth: '2020-01' });
    expect(old.body.error.details.fields.checkMonth).toBe('OUT_OF_RANGE');
    const bad = await upload(fa.agent, buf, 'a.xlsx', { checkMonth: 'nope' });
    expect(bad.status).toBe(400);
    const noTarget = await upload(fa.agent, buf, 'a.xlsx', { mode: 'replace' });
    expect(noTarget.body.error.details.fields.replacesUploadId).toBe('REQUIRED');
    const after = (await db.pool.query('SELECT count(*)::int AS n FROM uploads')).rows[0].n;
    expect(after).toBe(before);
  });

  it('current month accepted', async () => {
    const r = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'cur.xlsx', { checkMonth: currentMonth() });
    expect(r.status).toBe(201);
    await drain();
  });
});

describe('处理结果（AC7、AC9–AC14）', () => {
  it('completed with issues, counts, paging and type filter', async () => {
    seq++;
    const rows = [
      goodRow(1, { 发票号码: inv('D1') }),                 // 2 dup
      goodRow(2, { 发票号码: inv('D1') }),                 // 3 dup
      null,                                                // 4 blank
      goodRow(4, { 类别: '住宿费', 金额: 980 }),            // 5 over
      goodRow(5, { 类别: '住宿费', 金额: 600 }),            // 6 equal ok
      goodRow(6, { 报销日期: '2026-10-28' }),               // 7 month
      goodRow(7, { 报销人: null, 部门: '' }),               // 8 missing
      goodRow(8, { 类别: '培训费' }),                      // 9 no limit
      goodRow(9),                                         // 10 ok
    ];
    const r = await upload(fa.agent, await makeXlsx(rows), '结果.xlsx');
    await drain();
    const d = await detail(fb.agent, r.body.upload.id);
    expect(d).toMatchObject({ status: 'completed', totalRows: 8, processedRows: 8, problemRows: 6, failure: null, queue: null });
    expect(d.issueCounts).toEqual({ DUPLICATE_INVOICE: 2, OVER_LIMIT: 1, NO_LIMIT: 1, DATE_NOT_IN_MONTH: 1, DATE_INVALID: 0, MISSING_REQUIRED: 1, AMOUNT_INVALID: 0 });
    expect(d.limitsSnapshot.map((l: { name: string }) => l.name).sort()).toEqual(['交通费', '住宿费', '差旅费'].sort());
    const all = await issuesOf(fb.agent, d.id);
    expect(all.total).toBe(6);
    expect(all.items.map((x: { rowNumber: number }) => x.rowNumber)).toEqual([2, 3, 5, 7, 8, 9]);
    expect(all.items[0].issues[0]).toMatchObject({ type: 'DUPLICATE_INVOICE', sameFileRows: [3], message: '与本表格第 3 行重复' });
    expect(all.items[4].cells.报销人).toBe('');
    const dup = await issuesOf(fb.agent, d.id, '?type=DUPLICATE_INVOICE');
    expect(dup.total).toBe(2);
    const page2 = await issuesOf(fb.agent, d.id, '?pageSize=4&page=2');
    expect(page2.items.map((x: { rowNumber: number }) => x.rowNumber)).toEqual([8, 9]);
    expect((await fb.agent.get(`/api/uploads/${d.id}/issues?type=BOGUS`)).status).toBe(400);

    const dl = await fb.agent.get(`/downloads/uploads/${d.id}/annotated`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toContain(`filename*=UTF-8''${encodeURIComponent('结果_核对结果.xlsx')}`);
    const wb = await loadWorkbook(dl.body as Buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['检查结果', '核对摘要']);
    expect(String(wb.worksheets[0].getRow(5).getCell(8).value)).toContain('金额超过类别上限');
  });

  it('all-pass upload has problemRows 0', async () => {
    seq++;
    const r = await upload(fa.agent, await makeXlsx([goodRow(1, { 发票号码: inv('P1') }), goodRow(2, { 发票号码: inv('P2') })]), 'pass.xlsx');
    await drain();
    const d = await detail(fa.agent, r.body.upload.id);
    expect(d).toMatchObject({ status: 'completed', problemRows: 0, totalRows: 2 });
    expect((await issuesOf(fa.agent, d.id)).total).toBe(0);
  });
});

describe('AC18 无法处理', () => {
  it('unreadable and missing columns → failed, no issues, no download', async () => {
    const a = await upload(fa.agent, Buffer.from('%PDF-1.4 fake'), '改了扩展名.xlsx');
    const b = await upload(fa.agent, await makeXlsx([goodRow(1)], { headers: ['部门', '报销人', '报销日期', '类别', '票据号', '金额', '事由'] }), '缺列.xlsx');
    await drain();
    const da = await detail(fa.agent, a.body.upload.id);
    expect(da).toMatchObject({ status: 'failed', failure: { code: 'UNREADABLE' }, failureSummary: '文件不是可读的 Excel 表格', problemRows: null });
    const dbb = await detail(fa.agent, b.body.upload.id);
    expect(dbb.failure).toEqual({ code: 'MISSING_COLUMNS', missing: ['发票号码'], actualHeaders: ['部门', '报销人', '报销日期', '类别', '票据号', '金额', '事由'], expectedHeaders: ['部门', '报销人', '报销日期', '类别', '发票号码', '金额', '事由'] });
    expect(dbb.failureSummary).toBe('缺少列：发票号码');
    expect((await fa.agent.get(`/api/uploads/${dbb.id}/issues`)).status).toBe(409);
    const dl = await fa.agent.get(`/downloads/uploads/${dbb.id}/annotated`);
    expect(dl.status).toBe(409);
    const list = await fa.agent.get('/api/uploads?status=failed');
    expect(list.body.items.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([da.id, dbb.id]));
  });
});

describe('AC8 与历史上传重复 / FR-034', () => {
  it('flags with file name, time and row; ignores failed and later uploads', async () => {
    seq++;
    const first = await upload(fa.agent, await makeXlsx([goodRow(1, { 发票号码: inv('H1') }), goodRow(2, { 发票号码: inv('H1') })]), '销售部_10月报销.xlsx');
    await drain();
    // 无法处理的上传中出现的号码不参与
    await upload(fa.agent, await makeXlsx([goodRow(1, { 发票号码: inv('F1') })], { headers: ['部门'] }), 'failed.xlsx');
    await drain();
    const second = await upload(fb.agent, await makeXlsx([goodRow(1, { 发票号码: `  ${inv('H1')} ` }), goodRow(2, { 发票号码: inv('F1') })]), '第二次.xlsx');
    await drain();
    const f = await detail(fa.agent, first.body.upload.id);
    const items = (await issuesOf(fa.agent, second.body.upload.id)).items;
    expect(items).toHaveLength(1);
    const d = items[0].issues[0];
    expect(d.type).toBe('DUPLICATE_INVOICE');
    expect(d.history).toEqual([{ uploadId: f.id, fileName: '销售部_10月报销.xlsx', uploadedAt: f.uploadedAt, rowNumbers: [2, 3] }]);
    expect(d.message).toMatch(/^与上传「销售部_10月报销\.xlsx」（\d{4}-\d\d-\d\d \d\d:\d\d）第 2 行、第 3 行重复$/);
    // 第一次的结果不会因为之后的上传改变
    const firstItems = (await issuesOf(fa.agent, f.id)).items;
    expect(firstItems.every((x: { issues: { history: unknown[] }[] }) => x.issues[0].history!.length === 0)).toBe(true);
  });
});

describe('AC19 替换', () => {
  it('replacement takes effect on completion; replaced kept, not compared again', async () => {
    seq++;
    const old = await upload(fa.agent, await makeXlsx([goodRow(1, { 发票号码: inv('R1') }), goodRow(2, { 发票号码: inv('R2') })]), '销售部_11月报销(初版).xlsx');
    await drain();
    const oldId = old.body.upload.id;
    const repl = await fa.agent.get('/api/uploads/replaceable');
    expect(repl.body.items.map((x: { id: string }) => x.id)).toContain(oldId);

    const neu = await upload(fb.agent, await makeXlsx([goodRow(1, { 发票号码: inv('R1') }), goodRow(2, { 发票号码: inv('R3') })]), '销售部_11月报销.xlsx', { mode: 'replace', replacesUploadId: oldId });
    expect(neu.status).toBe(201);
    expect(neu.body.upload.replaces).toMatchObject({ id: oldId, fileName: '销售部_11月报销(初版).xlsx' });
    // 已被未完成的上传选中 → 不能再选
    const again = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'x.xlsx', { mode: 'replace', replacesUploadId: oldId });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('REPLACE_TARGET_UNAVAILABLE');
    expect((await fa.agent.get('/api/uploads/replaceable')).body.items.map((x: { id: string }) => x.id)).not.toContain(oldId);
    // 尚未完成：旧的还未被替换
    expect((await detail(fa.agent, oldId)).replaced).toBe(false);

    await drain();
    const n = await detail(fa.agent, neu.body.upload.id);
    expect(n.problemRows).toBe(0); // R1 不与被替换的那次比较
    const o = await detail(fa.agent, oldId);
    expect(o).toMatchObject({ status: 'completed', replaced: true });
    expect(o.replacedBy).toMatchObject({ id: n.id, fileName: '销售部_11月报销.xlsx', uploaderName: '李华' });
    // 仍可回看、下载
    expect((await issuesOf(fa.agent, oldId)).total).toBe(0);
    expect((await fa.agent.get(`/downloads/uploads/${oldId}/annotated`)).status).toBe(200);
    // 列表状态筛选
    const replacedList = await fa.agent.get('/api/uploads?status=replaced');
    expect(replacedList.body.items.map((x: { id: string }) => x.id)).toEqual([oldId]);
    const completedList = await fa.agent.get('/api/uploads?status=completed');
    expect(completedList.body.items.map((x: { id: string }) => x.id)).not.toContain(oldId);
    // 已被替换的不能再被替换
    const r3 = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'y.xlsx', { mode: 'replace', replacesUploadId: oldId });
    expect(r3.status).toBe(409);

    // 之后的上传：R2 只在被替换的那次出现 → 不重复；R1、R3 在新的那次出现 → 重复
    const third = await upload(fa.agent, await makeXlsx([goodRow(1, { 发票号码: inv('R2') }), goodRow(2, { 发票号码: inv('R3') })]), 'third.xlsx');
    await drain();
    const items = (await issuesOf(fa.agent, third.body.upload.id)).items;
    expect(items.map((x: { rowNumber: number }) => x.rowNumber)).toEqual([3]);
    expect(items[0].issues[0].history[0].uploadId).toBe(n.id);
  });

  it('failed replacement does not take effect; target can be chosen again', async () => {
    seq++;
    const old = await upload(fa.agent, await makeXlsx([goodRow(1, { 发票号码: inv('Q1') })]), 'q-old.xlsx');
    await drain();
    const bad = await upload(fa.agent, Buffer.from('broken'), 'q-new.xlsx', { mode: 'replace', replacesUploadId: old.body.upload.id });
    expect(bad.status).toBe(201);
    await drain();
    expect((await detail(fa.agent, bad.body.upload.id)).status).toBe('failed');
    expect((await detail(fa.agent, old.body.upload.id)).replaced).toBe(false);
    const ok = await upload(fa.agent, await makeXlsx([goodRow(1, { 发票号码: inv('Q2') })]), 'q-new2.xlsx', { mode: 'replace', replacesUploadId: old.body.upload.id });
    expect(ok.status).toBe(201);
    await drain();
  });

  it('cannot replace a queued, failed or missing upload', async () => {
    const q = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'queued.xlsx');
    const r = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'z.xlsx', { mode: 'replace', replacesUploadId: q.body.upload.id });
    expect(r.status).toBe(409);
    const m = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'z.xlsx', { mode: 'replace', replacesUploadId: '00000000-0000-0000-0000-000000000000' });
    expect(m.status).toBe(409);
    await drain();
  });

  it('concurrent selection of the same target: only one succeeds', async () => {
    const t = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'target.xlsx');
    await drain();
    const buf = await makeXlsx([goodRow(1)]);
    const rs = await Promise.all([1, 2, 3].map((i) => upload(fa.agent, buf, `c${i}.xlsx`, { mode: 'replace', replacesUploadId: t.body.upload.id })));
    expect(rs.map((x) => x.status).sort()).toEqual([201, 409, 409]);
    await drain();
  });
});

describe('AC16 上限快照', () => {
  it('new limit applies to later uploads; old results unchanged', async () => {
    seq++;
    const lim = await fa.agent.post('/api/limits').send({ name: '通讯费', limit: '200' });
    const first = await upload(fa.agent, await makeXlsx([goodRow(1, { 类别: '通讯费', 金额: 250, 发票号码: inv('L1') })]), 'l1.xlsx');
    await drain();
    expect((await detail(fa.agent, first.body.upload.id)).problemRows).toBe(1);
    await fa.agent.put(`/api/limits/${lim.body.limit.id}`).send({ limit: '300' });
    const second = await upload(fa.agent, await makeXlsx([goodRow(1, { 类别: '通讯费', 金额: 250, 发票号码: inv('L2') })]), 'l2.xlsx');
    await drain();
    expect((await detail(fa.agent, second.body.upload.id)).problemRows).toBe(0);
    const f = await detail(fa.agent, first.body.upload.id);
    expect(f.problemRows).toBe(1);
    expect(f.limitsSnapshot.find((l: { name: string }) => l.name === '通讯费').limit).toBe('200.00');
  });

  it('limit snapshot is taken when checking starts (claim), not at upload', async () => {
    seq++;
    const lim = await fa.agent.post('/api/limits').send({ name: '快递费', limit: '10' });
    const up = await upload(fa.agent, await makeXlsx([goodRow(1, { 类别: '快递费', 金额: 20, 发票号码: inv('S1') })]), 's.xlsx');
    await fa.agent.put(`/api/limits/${lim.body.limit.id}`).send({ limit: '50' });
    await drain();
    expect((await detail(fa.agent, up.body.upload.id)).problemRows).toBe(0);
  });
});

describe('AC5、AC6 后台处理、进度、排队与恢复', () => {
  it('5000 rows complete with full results and monotonic progress', async () => {
    seq++;
    const rows = Array.from({ length: 5000 }, (_, i) => goodRow(i + 1, i === 4999 ? { 发票号码: inv('BIG1') } : i === 0 ? { 发票号码: inv('BIG1') } : {}, `B${seq}-`));
    const r = await upload(fa.agent, await makeXlsx(rows), '5000行.xlsx');
    const id = await claimNext(db.pool);
    expect(id).toBe(r.body.upload.id);
    const seen: number[] = [];
    await processUpload(db.pool, id!, { onProgress: (n) => seen.push(n), progressEveryRows: 500 });
    expect(seen.length).toBeGreaterThan(3);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    const d = await detail(fa.agent, id!);
    expect(d).toMatchObject({ status: 'completed', totalRows: 5000, processedRows: 5000, problemRows: 2 });
    const items = (await issuesOf(fa.agent, id!)).items;
    expect(items.map((x: { rowNumber: number }) => x.rowNumber)).toEqual([2, 5001]);
  });

  it('queue position and progress fields', async () => {
    const a = await upload(fa.agent, await makeXlsx([goodRow(1), goodRow(2)]), 'qa.xlsx');
    const b = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'qb.xlsx');
    const c = await upload(fa.agent, await makeXlsx([goodRow(1)]), 'qc.xlsx');
    expect((await detail(fa.agent, c.body.upload.id)).queue).toMatchObject({ ahead: 2, current: null });
    const id = await claimNext(db.pool);
    expect(id).toBe(a.body.upload.id);
    const da = await detail(fa.agent, a.body.upload.id);
    expect(da.status).toBe('processing');
    const dc = await detail(fa.agent, c.body.upload.id);
    expect(dc.queue.ahead).toBe(2);
    expect(dc.queue.current).toMatchObject({ fileName: 'qa.xlsx', processedRows: 0 });
    const lst = await fa.agent.get('/api/uploads?status=processing');
    expect(lst.body.items.map((x: { id: string }) => x.id)).toEqual([a.body.upload.id]);
    await processUpload(db.pool, id!);
    expect((await detail(fa.agent, b.body.upload.id)).queue.ahead).toBe(0);
    await drain();
  });

  // 迭代 2 有意改变（编码计划 S3、T-R8；规格 FR-002、FR-007）：中断后不再重新排队、从 0 开始，而是保持处理中、从检查点接着。
  it('interrupted processing stays processing, resumes from checkpoint with the same result; 3rd interruption fails', async () => {
    seq++;
    const transient = () => Object.assign(new Error('Connection terminated unexpectedly'), {});
    const rows = Array.from({ length: 300 }, (_, i) => goodRow(i + 1, i % 50 === 0 ? { 金额: 'abc' } : {}, `CR${seq}-`));
    const r = await upload(fa.agent, await makeXlsx(rows), 'crash.xlsx');
    const id = (await claimNext(db.pool))!;
    expect(id).toBe(r.body.upload.id);
    const out1 = await processUpload(db.pool, id, { progressEveryRows: 100, onProgress: (n) => { if (n === 200) throw transient(); } });
    expect(out1).toBe('interrupted');
    let d = await detail(fa.agent, id);
    expect(d).toMatchObject({ status: 'processing', processedRows: 200, totalRows: 300 });
    expect(await takeOverInterrupted(db.pool)).toBe(id);
    d = await detail(fa.agent, id);
    expect(d).toMatchObject({ status: 'processing', processedRows: 200, totalRows: 300 });
    const seen: number[] = [];
    expect(await processUpload(db.pool, id, { progressEveryRows: 100, onProgress: (n) => { seen.push(n); } })).toBe('completed');
    expect(Math.min(...seen)).toBeGreaterThan(200);
    d = await detail(fa.agent, id);
    expect(d).toMatchObject({ status: 'completed', totalRows: 300, processedRows: 300, problemRows: 6 });
    const items = (await issuesOf(fa.agent, id)).items;
    expect(items.map((x: { rowNumber: number }) => x.rowNumber)).toEqual([2, 52, 102, 152, 202, 252]);
    expect((await db.pool.query('SELECT attempts FROM uploads WHERE id = $1', [id])).rows[0].attempts).toBe(1);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM invoice_entries WHERE upload_id = $1', [id])).rows[0].n).toBe(300);

    const r2 = await upload(fa.agent, await makeXlsx(rows.map((x) => [...x])), 'crash2.xlsx');
    const id2 = (await claimNext(db.pool))!;
    expect(id2).toBe(r2.body.upload.id);
    for (let i = 0; i < 3; i++) {
      expect(await processUpload(db.pool, id2, { progressEveryRows: 50, onProgress: () => { throw transient(); } })).toBe('interrupted');
      const next = await takeOverInterrupted(db.pool);
      expect(next).toBe(i < 2 ? id2 : null);
    }
    d = await detail(fa.agent, id2);
    expect(d).toMatchObject({ status: 'failed', failure: { code: 'PROCESSING_ERROR' }, failureSummary: '系统处理时出错，请重新上传' });
  });
});

describe('AC17 列表', () => {
  it('fields, filters, paging, uploaders (disabled uploader name kept)', async () => {
    const f = await createFinance(app, 'up-c', '王芳');
    const u = await upload(f.agent, await makeXlsx([goodRow(1, { 报销日期: '2026-10-05', 发票号码: 'WF-UNIQUE-1' })]), 'wf.xlsx', { checkMonth: '2026-10' });
    await drain();
    const admin = await (await import('./session-helpers')).login(app, 'admin', ADMIN_PW);
    await admin.post(`/api/admin/users/${f.id}/disable`);
    const byMonth = await fa.agent.get('/api/uploads?month=2026-10');
    expect(byMonth.body.items.map((x: { id: string }) => x.id)).toEqual([u.body.upload.id]);
    expect(byMonth.body.items[0]).toMatchObject({ uploader: { displayName: '王芳' }, checkMonth: '2026-10', status: 'completed', totalRows: 1, problemRows: 0 });
    expect(byMonth.body.items[0].uploadedAt).toMatch(/\+08:00$/);
    const byUser = await fa.agent.get(`/api/uploads?uploaderId=${f.id}`);
    expect(byUser.body.total).toBe(1);
    const ups = await fa.agent.get('/api/uploads/uploaders');
    expect(ups.body.uploaders.map((x: { displayName: string }) => x.displayName)).toEqual(expect.arrayContaining(['张敏', '李华', '王芳']));
    const p = await fa.agent.get('/api/uploads?pageSize=2&page=2');
    expect(p.body).toMatchObject({ page: 2, pageSize: 2 });
    expect(p.body.items).toHaveLength(2);
    expect(p.body.total).toBeGreaterThan(4);
    const all = (await fa.agent.get('/api/uploads?pageSize=100')).body.items;
    const times = all.map((x: { uploadedAt: string }) => x.uploadedAt);
    expect([...times].sort().reverse()).toEqual(times);
    expect((await fa.agent.get('/api/uploads?status=bogus')).status).toBe(400);
    expect((await fa.agent.get('/api/uploads?pageSize=500')).status).toBe(400);
    expect((await fa.agent.get('/api/uploads/00000000-0000-0000-0000-000000000000')).status).toBe(404);
  });
});
