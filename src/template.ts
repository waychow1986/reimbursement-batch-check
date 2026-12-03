import ExcelJS from 'exceljs';
import { writeWorkbook } from './xlsx';

/** AC3：模板列依次为部门、报销人、报销日期、类别、发票号码、金额、事由。 */
export const TEMPLATE_COLUMNS = ['部门', '报销人', '报销日期', '类别', '发票号码', '金额', '事由'] as const;
export const REQUIRED_COLUMNS = ['部门', '报销人', '报销日期', '类别', '发票号码', '金额'] as const;
export const TEMPLATE_FILE_NAME = '报销明细模板.xlsx';

export async function buildTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = '报销明细核对';
  const ws = wb.addWorksheet('报销明细', { views: [{ state: 'frozen', ySplit: 1 }] });
  const widths = [14, 12, 14, 14, 24, 14, 30];
  ws.columns = TEMPLATE_COLUMNS.map((h, i) => ({ header: h, width: widths[i] }));
  ws.getRow(1).font = { bold: true };
  ws.getColumn(3).numFmt = 'yyyy-mm-dd';
  ws.getColumn(6).numFmt = '#,##0.00';
  ws.getColumn(5).numFmt = '@';
  return writeWorkbook(wb);
}

let cached: Promise<Buffer> | null = null;
export function templateBuffer(): Promise<Buffer> {
  if (!cached) cached = buildTemplate();
  return cached;
}
