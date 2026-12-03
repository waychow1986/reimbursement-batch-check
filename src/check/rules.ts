// 逐行检查（纯函数，编码计划 6.3；规格 FR-030–FR-040）。
import { REQUIRED_COLUMNS } from '../template';
import { ISSUE_TITLES, ISSUE_TYPES, IssueType, monthLabel, rowList, shanghaiMinute } from './messages';
import { cellText, formatAmount, isBlank, limitToMicros, normalizeInvoice, parseAmount, parseDate, trimAll } from './values';

export interface DataRow {
  rowNumber: number;
  /** 按列名取的原始单元格值（exceljs CellValue） */
  values: Record<string, unknown>;
}

export interface LimitEntry { name: string; limit: string }

export interface HistoryHit {
  uploadId: string;
  fileName: string;
  /** ISO 8601 */
  uploadedAt: string;
  rowNumbers: number[];
}

export interface CheckContext {
  checkMonth: string;
  limits: LimitEntry[];
  /** 规范化发票号码 → 历史命中（按上传时间从旧到新） */
  history: Map<string, HistoryHit[]>;
}

export interface Issue {
  type: IssueType;
  title: string;
  message: string;
  columns: string[];
  sameFileRows?: number[];
  history?: HistoryHit[];
  amount?: string;
  limit?: string;
  category?: string;
  similarCategories?: string[];
  missing?: string[];
  rawValue?: string;
  checkMonth?: string;
}

export type Cells = Record<(typeof REQUIRED_COLUMNS)[number], string>;

export interface RowResult {
  rowNumber: number;
  cells: Cells;
  issues: Issue[];
  invoiceNorm: string | null;
}

export type SameFileIndex = Map<string, number[]>;

export function buildSameFileIndex(rows: DataRow[]): SameFileIndex {
  const idx: SameFileIndex = new Map();
  for (const r of rows) {
    const t = cellText(r.values['发票号码']);
    if (isBlank(t)) continue;
    const k = normalizeInvoice(t);
    const list = idx.get(k);
    if (list) list.push(r.rowNumber);
    else idx.set(k, [r.rowNumber]);
  }
  return idx;
}

function issue(type: IssueType, message: string, columns: string[], extra: Partial<Issue> = {}): Issue {
  return { type, title: ISSUE_TITLES[type], message, columns, ...extra };
}

export interface PreparedContext extends CheckContext {
  limitMap: Map<string, { limit: string; micros: bigint }>;
  sameFile: SameFileIndex;
}

export function prepareContext(rows: DataRow[], ctx: CheckContext): PreparedContext {
  const limitMap = new Map<string, { limit: string; micros: bigint }>();
  for (const l of ctx.limits) limitMap.set(l.name, { limit: l.limit, micros: limitToMicros(l.limit) });
  return { ...ctx, limitMap, sameFile: buildSameFileIndex(rows) };
}

export function checkRow(row: DataRow, ctx: PreparedContext): RowResult {
  const text: Record<string, string> = {};
  for (const c of REQUIRED_COLUMNS) text[c] = cellText(row.values[c]);
  const cells = { ...text } as Cells;
  const blank = (c: string) => isBlank(text[c]);
  const issues: Issue[] = [];

  // 必填项缺失（FR-030）
  const missing = REQUIRED_COLUMNS.filter((c) => blank(c));
  if (missing.length) issues.push(issue('MISSING_REQUIRED', `缺少：${missing.join('、')}`, [...missing], { missing: [...missing] }));

  // 发票号码重复（FR-032–FR-035）
  let invoiceNorm: string | null = null;
  if (!blank('发票号码')) {
    invoiceNorm = normalizeInvoice(text['发票号码']);
    const sameFileRows = (ctx.sameFile.get(invoiceNorm) ?? []).filter((n) => n !== row.rowNumber);
    const history = ctx.history.get(invoiceNorm) ?? [];
    if (sameFileRows.length || history.length) {
      const parts: string[] = [];
      if (sameFileRows.length) parts.push(`与本表格${rowList(sameFileRows)}重复`);
      history.forEach((h, i) => {
        const lead = sameFileRows.length && i === 0 ? '并与' : '与';
        parts.push(`${lead}上传「${h.fileName}」（${shanghaiMinute(h.uploadedAt)}）${rowList(h.rowNumbers)}重复`);
      });
      issues.push(issue('DUPLICATE_INVOICE', parts.join('；'), ['发票号码'], { sameFileRows, history }));
    }
  }

  // 金额无法识别（FR-036）
  let amountMicros: bigint | null = null;
  if (!blank('金额')) {
    const a = parseAmount(row.values['金额']);
    if (a.ok) amountMicros = a.micros;
    else {
      const raw = trimAll(text['金额']);
      issues.push(issue('AMOUNT_INVALID', `“${raw}”不是有效金额，金额须为大于 0 的数字`, ['金额'], { rawValue: raw }));
    }
  }

  // 类别未设置上限 / 金额超过类别上限（FR-037、FR-038）
  if (!blank('类别')) {
    const category = trimAll(text['类别']);
    const found = ctx.limitMap.get(category);
    if (!found) {
      const similar = [...ctx.limitMap.keys()].filter((n) => n !== category && (n.includes(category) || category.includes(n)));
      const msg = similar.length
        ? `“${category}”没有设置上限（已设置的类别中有${similar.map((s) => `“${s}”`).join('、')}，名称须完全一致）`
        : `“${category}”没有设置上限，无法判断金额是否超限`;
      issues.push(issue('NO_LIMIT', msg, ['类别'], { category, similarCategories: similar }));
    } else if (amountMicros !== null && amountMicros > found.micros) {
      const amt = formatAmount(amountMicros);
      const lim = formatAmount(found.micros);
      issues.push(issue('OVER_LIMIT', `金额 ${amt.display} 元，${category}上限 ${lim.display} 元`, ['金额'], { amount: amt.plain, limit: lim.plain, category }));
    }
  }

  // 日期无法识别 / 日期不在本月（FR-039、FR-040）
  if (!blank('报销日期')) {
    const d = parseDate(row.values['报销日期']);
    if (!d.ok) {
      const raw = trimAll(text['报销日期']);
      issues.push(issue('DATE_INVALID', `“${raw}”不是有效日期`, ['报销日期'], { rawValue: raw }));
    } else if (d.iso.slice(0, 7) !== ctx.checkMonth) {
      issues.push(issue('DATE_NOT_IN_MONTH', `报销日期 ${d.iso} 不在核对月份 ${monthLabel(ctx.checkMonth)}内`, ['报销日期'], { rawValue: d.iso, checkMonth: ctx.checkMonth }));
    }
  }

  issues.sort((a, b) => ISSUE_TYPES.indexOf(a.type) - ISSUE_TYPES.indexOf(b.type));
  return { rowNumber: row.rowNumber, cells, issues, invoiceNorm };
}

export function checkRows(rows: DataRow[], ctx: CheckContext): RowResult[] {
  const p = prepareContext(rows, ctx);
  return rows.map((r) => checkRow(r, p));
}
