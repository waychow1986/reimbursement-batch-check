import ExcelJS from 'exceljs';

export const HEADERS = ['部门', '报销人', '报销日期', '类别', '发票号码', '金额', '事由'];

export type Cell = string | number | Date | null;

/** 合成报销明细表格：rows 为第 2 行起的单元格，null 行为完全空白行。 */
export async function makeXlsx(rows: (Cell[] | null)[], headers: string[] = HEADERS): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('报销明细');
  ws.addRow(headers);
  rows.forEach((r, i) => {
    const row = ws.getRow(i + 2);
    if (r) r.forEach((v, j) => { if (v !== null && v !== undefined) row.getCell(j + 1).value = v; });
    row.commit();
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function readXlsx(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  return wb;
}

/** 某月第 day 天（Excel 日期单元格） */
export function dateIn(month: string, day: number): Date {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day));
}

export interface RowSpec {
  部门?: Cell; 报销人?: Cell; 报销日期?: Cell; 类别?: Cell; 发票号码?: Cell; 金额?: Cell; 事由?: Cell;
}

export function row(spec: RowSpec): Cell[] {
  return HEADERS.map((h) => (spec as Record<string, Cell>)[h] ?? null);
}
