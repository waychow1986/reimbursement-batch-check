import { describe, expect, it } from 'vitest';
import { readSheet } from '../../src/check/readSheet';
import { goodRow, HEADERS, makeXlsx } from '../fixtures/make';

describe('readSheet', () => {
  it('reads data rows with original row numbers, skipping fully blank rows (FR-025, FR-026)', async () => {
    const buf = await makeXlsx([goodRow(1), null, ['  ', '', null, null, null, null, null], goodRow(4)]);
    const r = await readSheet(buf);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows.map((x) => x.rowNumber)).toEqual([2, 5]);
    expect(r.rows[0].values['报销人']).toBe('员工1');
  });
  it('columns found by header name in any order, trimmed; extra columns ignored (A-2)', async () => {
    const headers = [' 金额 ', '备注', '部门', '报销人', '报销日期', '类别', '发票号码', '事由'];
    const buf = await makeXlsx([[99, 'x', '财务部', '王芳', '2026-11-02', '交通费', 'A1', '']], { headers });
    const r = await readSheet(buf);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows[0].values['金额']).toBe(99);
    expect(r.rows[0].values['部门']).toBe('财务部');
    expect(r.columnCount).toBe(8);
  });
  it('a row with only an extra-column value is still a data row', async () => {
    const headers = [...HEADERS, '备注'];
    const buf = await makeXlsx([[null, null, null, null, null, null, null, '只有备注']], { headers });
    const r = await readSheet(buf);
    if (!r.ok) throw new Error('expected ok');
    expect(r.rows).toHaveLength(1);
  });
  it('missing columns → MISSING_COLUMNS with actual and expected headers (FR-028)', async () => {
    const buf = await makeXlsx([goodRow(1)], { headers: ['部门', '报销人', '报销日期', '类别', '票据号', '金额'] });
    const r = await readSheet(buf);
    expect(r).toEqual({
      ok: false,
      failure: { code: 'MISSING_COLUMNS', missing: ['发票号码', '事由'], actualHeaders: ['部门', '报销人', '报销日期', '类别', '票据号', '金额'], expectedHeaders: HEADERS },
    });
  });
  it('not an xlsx → UNREADABLE (FR-027)', async () => {
    expect(await readSheet(Buffer.from('%PDF-1.4 not really'))).toEqual({ ok: false, failure: { code: 'UNREADABLE' } });
    expect(await readSheet(Buffer.alloc(0))).toEqual({ ok: false, failure: { code: 'UNREADABLE' } });
    // OLE 复合文档头（加密的 Office 文件）
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(512)]);
    expect(await readSheet(ole)).toEqual({ ok: false, failure: { code: 'UNREADABLE' } });
  });
  it('only first sheet is read', async () => {
    const buf = await makeXlsx([goodRow(1)], { extraSheetAfter: true });
    const r = await readSheet(buf);
    expect(r.ok && r.rows.length).toBe(1);
  });
  it('header only → zero rows', async () => {
    const r = await readSheet(await makeXlsx([]));
    expect(r.ok && r.rows.length).toBe(0);
  });
});
