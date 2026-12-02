import { describe, expect, it } from 'vitest';
import { checkRows, CheckContext, DataRow, HistoryHit, RowResult } from '../../src/check/rules';

type V = Record<string, unknown>;
let n = 1;
function row(v: V, rowNumber?: number): DataRow {
  n += 1;
  return { rowNumber: rowNumber ?? n, values: v };
}
const good = (over: V = {}): V => ({
  部门: '销售一部', 报销人: '陈晓', 报销日期: '2026-11-03', 类别: '差旅费', 发票号码: `INV${Math.random()}`, 金额: 100, 事由: '出差', ...over,
});
const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  checkMonth: '2026-11',
  limits: [{ name: '差旅费', limit: '5000.00' }, { name: '住宿费', limit: '600.00' }, { name: '业务招待费', limit: '2000.00' }],
  history: new Map(),
  ...over,
});
const types = (r: RowResult) => r.issues.map((i) => i.type);

describe('clean rows', () => {
  it('produce no issues', () => {
    const res = checkRows([row(good()), row(good({ 事由: '' }))], ctx());
    expect(res.every((r) => r.issues.length === 0)).toBe(true);
  });
});

describe('AC12 必填项缺失', () => {
  const cols = ['部门', '报销人', '报销日期', '类别', '发票号码', '金额'];
  for (const c of cols) {
    it(`missing ${c}`, () => {
      const [r] = checkRows([row(good({ [c]: '  ' }))], ctx());
      const m = r.issues.find((i) => i.type === 'MISSING_REQUIRED')!;
      expect(m).toBeDefined();
      expect(m.title).toBe('必填项缺失');
      expect(m.missing).toEqual([c]);
      expect(m.message).toBe(`缺少：${c}`);
      expect(m.columns).toEqual([c]);
    });
  }
  it('lists multiple in column order', () => {
    const [r] = checkRows([row(good({ 发票号码: null, 报销人: '' }))], ctx());
    expect(r.issues[0].message).toBe('缺少：报销人、发票号码');
  });
  it('事由为空不算缺失', () => {
    const [r] = checkRows([row(good({ 事由: null }))], ctx());
    expect(r.issues).toEqual([]);
  });
  it('FR-031 dependent checks skipped', () => {
    const [a] = checkRows([row(good({ 类别: '' , 金额: 999999 }))], ctx());
    expect(types(a)).toEqual(['MISSING_REQUIRED']);
    const [b] = checkRows([row(good({ 金额: '' }))], ctx());
    expect(types(b)).toEqual(['MISSING_REQUIRED']);
    const [c] = checkRows([row(good({ 报销日期: '' }))], ctx());
    expect(types(c)).toEqual(['MISSING_REQUIRED']);
    const [d, e] = checkRows([row(good({ 发票号码: '' })), row(good({ 发票号码: ' ' }))], ctx());
    expect(types(d)).toEqual(['MISSING_REQUIRED']);
    expect(types(e)).toEqual(['MISSING_REQUIRED']);
  });
});

describe('AC7 本表内发票号码重复', () => {
  it('all rows with same number flagged with other row numbers', () => {
    const rows = [row(good({ 发票号码: '04412300 1188201' }), 15), row(good({ 发票号码: 'X1' }), 16), row(good({ 发票号码: '044123001188201' }), 214), row(good({ 发票号码: ' 04412300　1188201' }), 1560)];
    const res = checkRows(rows, ctx());
    const dup = (r: RowResult) => r.issues.find((i) => i.type === 'DUPLICATE_INVOICE');
    expect(dup(res[0])!.sameFileRows).toEqual([214, 1560]);
    expect(dup(res[0])!.message).toBe('与本表格第 214 行、第 1,560 行重复');
    expect(dup(res[2])!.sameFileRows).toEqual([15, 1560]);
    expect(dup(res[3])!.message).toBe('与本表格第 15 行、第 214 行重复');
    expect(dup(res[0])!.columns).toEqual(['发票号码']);
    expect(dup(res[1])).toBeUndefined();
  });
  it('numeric invoice equals text invoice', () => {
    const res = checkRows([row(good({ 发票号码: 123456 }), 2), row(good({ 发票号码: '123456' }), 3)], ctx());
    expect(types(res[0])).toEqual(['DUPLICATE_INVOICE']);
  });
});

describe('AC8 与历史上传重复', () => {
  const hit = (fileName: string, uploadedAt: string, rowNumbers: number[]): HistoryHit => ({ uploadId: fileName, fileName, uploadedAt, rowNumbers });
  it('history only', () => {
    const history = new Map([['234420000000731', [hit('销售部_10月报销.xlsx', '2026-11-02T15:47:00+08:00', [1033])]]]);
    const [r] = checkRows([row(good({ 发票号码: '23442000 0000731' }))], ctx({ history }));
    const d = r.issues[0];
    expect(d.type).toBe('DUPLICATE_INVOICE');
    expect(d.message).toBe('与上传「销售部_10月报销.xlsx」（2026-11-02 15:47）第 1,033 行重复');
    expect(d.history).toEqual([hit('销售部_10月报销.xlsx', '2026-11-02T15:47:00+08:00', [1033])]);
    expect(d.sameFileRows).toEqual([]);
  });
  it('both same-file and multiple history uploads', () => {
    const history = new Map([['A1', [hit('a.xlsx', '2026-10-01T09:00:00+08:00', [5, 9]), hit('b.xlsx', '2026-11-03T10:02:00+08:00', [88])]]]);
    const res = checkRows([row(good({ 发票号码: 'A1' }), 402), row(good({ 发票号码: 'A 1' }), 977)], ctx({ history }));
    expect(res[0].issues[0].message).toBe('与本表格第 977 行重复；并与上传「a.xlsx」（2026-10-01 09:00）第 5 行、第 9 行重复；与上传「b.xlsx」（2026-11-03 10:02）第 88 行重复');
  });
});

describe('AC9 金额超过类别上限', () => {
  it('strictly greater only', () => {
    const res = checkRows([
      row(good({ 类别: '业务招待费', 金额: 3600 })),
      row(good({ 类别: '业务招待费', 金额: 2000 })),
      row(good({ 类别: '业务招待费', 金额: '2,000.00' })),
      row(good({ 类别: '业务招待费', 金额: 1999.99 })),
      row(good({ 类别: '业务招待费', 金额: 2000.01 })),
    ], ctx());
    expect(types(res[0])).toEqual(['OVER_LIMIT']);
    const o = res[0].issues[0];
    expect(o).toMatchObject({ title: '金额超过类别上限', amount: '3600.00', limit: '2000.00', category: '业务招待费', columns: ['金额'] });
    expect(o.message).toBe('金额 3,600.00 元，业务招待费上限 2,000.00 元');
    expect(res[1].issues).toEqual([]);
    expect(res[2].issues).toEqual([]);
    expect(res[3].issues).toEqual([]);
    expect(types(res[4])).toEqual(['OVER_LIMIT']);
  });
  it('float precision: 0.1+0.2 style values compare exactly', () => {
    const [r] = checkRows([row(good({ 类别: '住宿费', 金额: 600.0000001 }))], ctx());
    expect(r.issues).toEqual([]);
  });
  it('category matched after trimming', () => {
    const [r] = checkRows([row(good({ 类别: '  住宿费 ', 金额: 980 }))], ctx());
    expect(types(r)).toEqual(['OVER_LIMIT']);
    expect(r.issues[0].message).toBe('金额 980.00 元，住宿费上限 600.00 元');
  });
});

describe('AC10 类别未设置上限', () => {
  it('unknown category', () => {
    const [r] = checkRows([row(good({ 类别: '培训费', 金额: 1500 }))], ctx());
    expect(r.issues[0]).toMatchObject({ type: 'NO_LIMIT', title: '类别未设置上限', category: '培训费', similarCategories: [], columns: ['类别'] });
    expect(r.issues[0].message).toBe('“培训费”没有设置上限，无法判断金额是否超限');
  });
  it('similar name hint', () => {
    const [r] = checkRows([row(good({ 类别: '差旅', 金额: 420 }))], ctx());
    expect(r.issues[0].similarCategories).toEqual(['差旅费']);
    expect(r.issues[0].message).toBe('“差旅”没有设置上限（已设置的类别中有“差旅费”，名称须完全一致）');
  });
  it('case/width sensitive', () => {
    const [r] = checkRows([row(good({ 类别: 'Taxi' }))], ctx({ limits: [{ name: 'taxi', limit: '1.00' }] }));
    expect(types(r)).toEqual(['NO_LIMIT']);
  });
  it('no limits at all → every row with category', () => {
    const res = checkRows([row(good()), row(good({ 类别: '' }))], ctx({ limits: [] }));
    expect(types(res[0])).toEqual(['NO_LIMIT']);
    expect(types(res[1])).toEqual(['MISSING_REQUIRED']);
  });
});

describe('AC11 日期', () => {
  it('not in month', () => {
    const [a, b, c] = checkRows([row(good({ 报销日期: '2026-10-28' })), row(good({ 报销日期: new Date(Date.UTC(2026, 10, 30)) })), row(good({ 报销日期: '2026年12月1日' }))], ctx());
    expect(a.issues[0]).toMatchObject({ type: 'DATE_NOT_IN_MONTH', title: '日期不在本月', checkMonth: '2026-11', columns: ['报销日期'] });
    expect(a.issues[0].message).toBe('报销日期 2026-10-28 不在核对月份 2026 年 11 月内');
    expect(b.issues).toEqual([]);
    expect(types(c)).toEqual(['DATE_NOT_IN_MONTH']);
  });
  it('invalid date', () => {
    const [a] = checkRows([row(good({ 报销日期: '11月31日' }))], ctx());
    expect(a.issues[0]).toMatchObject({ type: 'DATE_INVALID', title: '日期无法识别', rawValue: '11月31日' });
    expect(a.issues[0].message).toBe('“11月31日”不是有效日期');
  });
});

describe('金额无法识别', () => {
  it('flags and skips limit check', () => {
    const [a] = checkRows([row(good({ 金额: '约120', 类别: '培训费' }))], ctx());
    expect(types(a)).toEqual(['NO_LIMIT', 'AMOUNT_INVALID']);
    const ai = a.issues[1];
    expect(ai).toMatchObject({ title: '金额无法识别', rawValue: '约120', columns: ['金额'] });
    expect(ai.message).toBe('“约120”不是有效金额，金额须为大于 0 的数字');
  });
});

describe('AC13 多个问题全部列出（固定顺序）', () => {
  it('lists all issues in type order', () => {
    const history = new Map([['DUP9', [{ uploadId: 'u', fileName: 'h.xlsx', uploadedAt: '2026-11-01T08:00:00+08:00', rowNumbers: [3] }]]]);
    const [r] = checkRows([row(good({ 部门: '', 类别: '住宿费', 金额: 1120, 报销日期: '2026-12-01', 发票号码: 'DUP9' }))], ctx({ history }));
    expect(types(r)).toEqual(['DUPLICATE_INVOICE', 'OVER_LIMIT', 'DATE_NOT_IN_MONTH', 'MISSING_REQUIRED']);
  });
});

describe('cells for display', () => {
  it('six columns as text, empty as ""', () => {
    const [r] = checkRows([row(good({ 报销人: null, 金额: 1280, 报销日期: new Date(Date.UTC(2026, 10, 3)), 发票号码: 'A' }))], ctx());
    expect(r.cells).toEqual({ 部门: '销售一部', 报销人: '', 报销日期: '2026-11-03', 类别: '差旅费', 发票号码: 'A', 金额: '1280' });
    expect(r.invoiceNorm).toBe('A');
  });
});
