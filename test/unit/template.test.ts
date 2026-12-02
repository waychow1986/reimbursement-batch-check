import { describe, expect, it } from 'vitest';
import { TEMPLATE_COLUMNS, buildTemplate } from '../../src/template';
import { loadWorkbook } from '../../src/xlsx';

describe('AC3 模板', () => {
  it('first row is the seven columns in order', async () => {
    expect(TEMPLATE_COLUMNS).toEqual(['部门', '报销人', '报销日期', '类别', '发票号码', '金额', '事由']);
    const buf = await buildTemplate();
    const wb = await loadWorkbook(buf);
    const ws = wb.worksheets[0];
    expect(ws.name).toBe('报销明细');
    const row = ws.getRow(1);
    expect([1, 2, 3, 4, 5, 6, 7].map((i) => row.getCell(i).value)).toEqual(TEMPLATE_COLUMNS);
    expect(row.getCell(8).value).toBeNull();
  });
});
