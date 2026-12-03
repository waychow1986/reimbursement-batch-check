import ExcelJS from 'exceljs';

export const HEADERS = ['部门', '报销人', '报销日期', '类别', '发票号码', '金额', '事由'];

export interface MakeOptions {
  headers?: string[];
  /** 在第一张表之前插入的其他工作表（用于验证只读第一张） */
  extraSheetAfter?: boolean;
  sheetName?: string;
}

/** 用 exceljs 合成测试表格：rows 为第 2 行起的单元格值（null 表示空单元格，undefined 表示整行空白）。 */
export async function makeXlsx(rows: (unknown[] | null)[], opts: MakeOptions = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(opts.sheetName ?? '报销明细');
  ws.addRow(opts.headers ?? HEADERS);
  rows.forEach((r, i) => {
    const row = ws.getRow(i + 2);
    if (r) r.forEach((v, j) => { if (v !== null && v !== undefined) row.getCell(j + 1).value = v as ExcelJS.CellValue; });
    row.commit();
  });
  if (opts.extraSheetAfter) {
    const s2 = wb.addWorksheet('其他');
    s2.addRow(['x']);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function goodRow(i: number, over: Partial<Record<string, unknown>> = {}, prefix = 'INV'): unknown[] {
  const v: Record<string, unknown> = {
    部门: '销售一部', 报销人: `员工${i}`, 报销日期: new Date(Date.UTC(2026, 10, 1 + (i % 28))), 类别: '交通费',
    发票号码: `${prefix}${String(i).padStart(8, '0')}`, 金额: 50 + (i % 100), 事由: '客户拜访', ...over,
  };
  return HEADERS.map((h) => v[h]);
}
