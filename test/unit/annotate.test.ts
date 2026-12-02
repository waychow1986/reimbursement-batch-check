import { describe, expect, it } from 'vitest';
import { annotate, AnnotateSummary } from '../../src/annotate/annotate';
import { readSheet } from '../../src/check/readSheet';
import { checkRows } from '../../src/check/rules';
import { loadWorkbook } from '../../src/xlsx';
import { goodRow, HEADERS, makeXlsx } from '../fixtures/make';

async function run(rows: (unknown[] | null)[], headers = HEADERS) {
  const original = await makeXlsx(rows, { headers, extraSheetAfter: true });
  const read = await readSheet(original);
  if (!read.ok) throw new Error('read failed');
  const results = checkRows(read.rows, { checkMonth: '2026-11', limits: [{ name: '交通费', limit: '100.00' }], history: new Map() });
  const problem = results.filter((r) => r.issues.length);
  const summary: AnnotateSummary = {
    fileName: '销售部_11月报销.xlsx', uploaderName: '张敏', uploadedAt: '2026-12-02T10:15:00+08:00', checkMonth: '2026-11',
    totalRows: results.length, problemRows: problem.length,
    issueCounts: { DUPLICATE_INVOICE: 0, OVER_LIMIT: 1, NO_LIMIT: 0, DATE_NOT_IN_MONTH: 0, DATE_INVALID: 0, MISSING_REQUIRED: 1, AMOUNT_INVALID: 0 },
  };
  const out = await annotate(original, problem, summary);
  return { original, out: await loadWorkbook(out), problem };
}

describe('AC15 标注表格', () => {
  it('keeps all rows/columns, adds result column, highlights problem rows only', async () => {
    const headers = [...HEADERS, '备注'];
    const rows = [
      [...goodRow(1), '额外列'],
      null,
      [...goodRow(3, { 金额: 500, 部门: null })],
      [...goodRow(4)],
    ];
    const { out } = await run(rows, headers);
    expect(out.worksheets.map((w) => w.name)).toEqual(['检查结果', '核对摘要']);
    const ws = out.worksheets[0];
    expect(ws.getRow(1).getCell(9).value).toBe('检查结果');
    expect(ws.getRow(1).getCell(9).font?.bold).toBe(true);
    expect(ws.getRow(2).getCell(8).value).toBe('额外列');
    expect(ws.getRow(2).getCell(9).value ?? null).toBeNull();
    // 空白行保留
    expect(ws.getRow(3).getCell(1).value ?? null).toBeNull();
    // 问题行
    const note = String(ws.getRow(4).getCell(9).value);
    expect(note).toBe('① 金额超过类别上限：金额 500.00 元，交通费上限 100.00 元\n② 必填项缺失：缺少：部门');
    expect(ws.getRow(4).getCell(9).alignment?.wrapText).toBe(true);
    const fill = (r: number, c: number) => (ws.getRow(r).getCell(c).fill as { fgColor?: { argb?: string } } | undefined)?.fgColor?.argb;
    expect(fill(4, 2)).toBe('FFFFF2CC');
    expect(fill(4, 9)).toBe('FFFFF2CC');
    expect(fill(4, 1)).toBe('FFFFC7CE'); // 部门缺失
    expect(fill(4, 6)).toBe('FFFFC7CE'); // 金额超限
    // 没有问题的行不加底色
    expect(fill(2, 1)).toBeUndefined();
    expect(fill(5, 1)).toBeUndefined();
    expect(ws.getRow(5).getCell(9).value ?? null).toBeNull();
    // 原值不变
    expect(ws.getRow(4).getCell(6).value).toBe(500);
  });

  it('single issue is numbered ①', async () => {
    const { out } = await run([[...goodRow(1, { 金额: 500 })]]);
    expect(String(out.worksheets[0].getRow(2).getCell(8).value)).toBe('① 金额超过类别上限：金额 500.00 元，交通费上限 100.00 元');
  });

  it('summary sheet (FR-049)', async () => {
    const { out } = await run([[...goodRow(1, { 金额: 500 })]]);
    const s = out.getWorksheet('核对摘要')!;
    const kv: Record<string, unknown> = {};
    s.eachRow((r) => { kv[String(r.getCell(1).value)] = r.getCell(2).value; });
    expect(kv['原文件名']).toBe('销售部_11月报销.xlsx');
    expect(kv['上传人']).toBe('张敏');
    expect(kv['上传时间']).toBe('2026-12-02 10:15');
    expect(kv['核对月份']).toBe('2026-11');
    expect(kv['总行数']).toBe(1);
    expect(kv['问题行数']).toBe(1);
    expect(kv['金额超过类别上限行数']).toBe(1);
    expect(kv['发票号码重复行数']).toBe(0);
  });

  it('all pass writes 全部通过', async () => {
    const original = await makeXlsx([goodRow(1)]);
    const out = await loadWorkbook(await annotate(original, [], {
      fileName: 'a.xlsx', uploaderName: 'x', uploadedAt: '2026-12-02T10:15:00+08:00', checkMonth: '2026-11', totalRows: 1, problemRows: 0,
      issueCounts: { DUPLICATE_INVOICE: 0, OVER_LIMIT: 0, NO_LIMIT: 0, DATE_NOT_IN_MONTH: 0, DATE_INVALID: 0, MISSING_REQUIRED: 0, AMOUNT_INVALID: 0 },
    }));
    const s = out.getWorksheet('核对摘要')!;
    let v: unknown;
    s.eachRow((r) => { if (r.getCell(1).value === '问题行数') v = r.getCell(2).value; });
    expect(v).toBe('全部通过');
  });
});
