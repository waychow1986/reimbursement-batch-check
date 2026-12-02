// 读取第一张工作表（编码计划 6.2 第 1–3 步；规格 FR-025–FR-028、A-2）。
import ExcelJS from 'exceljs';
import { TEMPLATE_COLUMNS } from '../template';
import { loadWorkbook } from '../xlsx';
import { DataRow } from './rules';
import { cellText, isBlank, trimAll } from './values';

export type Failure =
  | { code: 'UNREADABLE' }
  | { code: 'MISSING_COLUMNS'; missing: string[]; actualHeaders: string[]; expectedHeaders: string[] }
  | { code: 'PROCESSING_ERROR' };

export type ReadResult =
  | { ok: true; rows: DataRow[]; columnCount: number; worksheet: ExcelJS.Worksheet }
  | { ok: false; failure: Failure };

export async function readSheet(buf: Buffer): Promise<ReadResult> {
  let wb: ExcelJS.Workbook;
  try {
    wb = await loadWorkbook(buf);
  } catch {
    return { ok: false, failure: { code: 'UNREADABLE' } };
  }
  const ws = wb.worksheets[0];
  if (!ws) return { ok: false, failure: { code: 'UNREADABLE' } };

  const columnCount = Math.max(ws.columnCount, ws.actualColumnCount);
  const header = ws.getRow(1);
  const actualHeaders: string[] = [];
  const colIndex = new Map<string, number>();
  for (let c = 1; c <= columnCount; c++) {
    const h = trimAll(cellText(header.getCell(c).value));
    if (!h) continue;
    actualHeaders.push(h);
    if (!colIndex.has(h)) colIndex.set(h, c);
  }
  const missing = TEMPLATE_COLUMNS.filter((c) => !colIndex.has(c));
  if (missing.length) {
    return { ok: false, failure: { code: 'MISSING_COLUMNS', missing: [...missing], actualHeaders, expectedHeaders: [...TEMPLATE_COLUMNS] } };
  }

  const rows: DataRow[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    let empty = true;
    for (let c = 1; c <= columnCount; c++) {
      if (!isBlank(cellText(row.getCell(c).value))) { empty = false; break; }
    }
    if (empty) continue;
    const values: Record<string, unknown> = {};
    for (const name of TEMPLATE_COLUMNS) values[name] = row.getCell(colIndex.get(name)!).value;
    rows.push({ rowNumber: r, values });
  }
  return { ok: true, rows, columnCount, worksheet: ws };
}
