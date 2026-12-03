// 生成标注表格（编码计划 6.4；规格 FR-047–FR-049；原型 annotated-preview.html）。
import ExcelJS from 'exceljs';
import { ISSUE_TITLES, ISSUE_TYPES, IssueType, shanghaiMinute } from '../check/messages';
import { RowResult } from '../check/rules';
import { cellText, trimAll } from '../check/values';
import { log } from '../log';
import { loadWorkbook, writeWorkbook } from '../xlsx';

export const ROW_FILL = 'FFFFF2CC';
export const CELL_FILL = 'FFFFC7CE';
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩';

export interface AnnotateSummary {
  fileName: string;
  uploaderName: string;
  uploadedAt: string;
  checkMonth: string;
  totalRows: number;
  problemRows: number;
  issueCounts: Record<IssueType, number>;
}

export function noteText(r: RowResult): string {
  return r.issues.map((i, k) => `${CIRCLED[k] ?? `(${k + 1})`} ${i.title}：${i.message}`).join('\n');
}

function solid(argb: string): ExcelJS.Fill {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

/** exceljs 读入的单元格可能共用样式对象；整体替换 style，避免改一个单元格连带改其他单元格。 */
function setFill(cell: ExcelJS.Cell, argb: string): void {
  cell.style = { ...cell.style, fill: solid(argb) };
}

function addSummary(wb: ExcelJS.Workbook, s: AnnotateSummary): void {
  const ws = wb.addWorksheet('核对摘要');
  ws.columns = [{ width: 22 }, { width: 40 }];
  ws.addRow(['项目', '内容']).font = { bold: true };
  ws.addRow(['原文件名', s.fileName]);
  ws.addRow(['上传人', s.uploaderName]);
  ws.addRow(['上传时间', shanghaiMinute(s.uploadedAt)]);
  ws.addRow(['核对月份', s.checkMonth]);
  ws.addRow(['总行数', s.totalRows]);
  ws.addRow(['问题行数', s.problemRows === 0 ? '全部通过' : s.problemRows]);
  for (const t of ISSUE_TYPES) ws.addRow([`${ISSUE_TITLES[t]}行数`, s.issueCounts[t] ?? 0]);
}

function annotateSheet(ws: ExcelJS.Worksheet, problems: RowResult[]): void {
  const columnCount = Math.max(ws.columnCount, ws.actualColumnCount);
  const resultCol = columnCount + 1;
  const header = ws.getRow(1);
  const colIndex = new Map<string, number>();
  for (let c = 1; c <= columnCount; c++) {
    const h = trimAll(cellText(header.getCell(c).value));
    if (h && !colIndex.has(h)) colIndex.set(h, c);
  }
  const hc = header.getCell(resultCol);
  hc.value = '检查结果';
  hc.style = { ...hc.style, font: { bold: true } };
  ws.getColumn(resultCol).width = 60;

  for (const p of problems) {
    const row = ws.getRow(p.rowNumber);
    const note = row.getCell(resultCol);
    note.value = noteText(p);
    note.style = { ...note.style, alignment: { wrapText: true, vertical: 'top' } };
    for (let c = 1; c <= resultCol; c++) setFill(row.getCell(c), ROW_FILL);
    for (const i of p.issues) for (const col of i.columns) {
      const idx = colIndex.get(col);
      if (idx) setFill(row.getCell(idx), CELL_FILL);
    }
  }
}

/** D17 后备：原样回写失败时，按单元格值新建工作表（行列与值相同，不带原格式）。 */
async function fallback(original: Buffer, problems: RowResult[], summary: AnnotateSummary): Promise<Buffer> {
  const src = await loadWorkbook(original);
  const from = src.worksheets[0];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('检查结果');
  const columnCount = Math.max(from.columnCount, from.actualColumnCount);
  for (let r = 1; r <= from.rowCount; r++) {
    const s = from.getRow(r);
    const d = ws.getRow(r);
    for (let c = 1; c <= columnCount; c++) {
      const v = s.getCell(c).value;
      if (v !== null && v !== undefined) d.getCell(c).value = (typeof v === 'object' && !(v instanceof Date)) ? cellText(v) : v;
    }
  }
  annotateSheet(ws, problems);
  addSummary(wb, summary);
  return writeWorkbook(wb);
}

export async function annotate(original: Buffer, problems: RowResult[], summary: AnnotateSummary): Promise<Buffer> {
  try {
    const wb = await loadWorkbook(original);
    const first = wb.worksheets[0];
    for (const ws of [...wb.worksheets]) if (ws !== first) wb.removeWorksheet(ws.id);
    first.name = '检查结果';
    annotateSheet(first, problems);
    addSummary(wb, summary);
    return await writeWorkbook(wb);
  } catch (e) {
    log('warn', 'annotate.fallback', 'annotated workbook rewrite failed, using value-only fallback', { errorName: e instanceof Error ? e.name : 'unknown' });
    return fallback(original, problems, summary);
  }
}
