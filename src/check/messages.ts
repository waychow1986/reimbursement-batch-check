// 问题类型与显示文字（与原型 result.html 一致；顺序即显示顺序，编码计划 5.6）。
export const ISSUE_TYPES = [
  'DUPLICATE_INVOICE',
  'OVER_LIMIT',
  'NO_LIMIT',
  'DATE_NOT_IN_MONTH',
  'DATE_INVALID',
  'MISSING_REQUIRED',
  'AMOUNT_INVALID',
] as const;

export type IssueType = (typeof ISSUE_TYPES)[number];

export const ISSUE_TITLES: Record<IssueType, string> = {
  DUPLICATE_INVOICE: '发票号码重复',
  OVER_LIMIT: '金额超过类别上限',
  NO_LIMIT: '类别未设置上限',
  DATE_NOT_IN_MONTH: '日期不在本月',
  DATE_INVALID: '日期无法识别',
  MISSING_REQUIRED: '必填项缺失',
  AMOUNT_INVALID: '金额无法识别',
};

export function rowNo(n: number): string {
  return `第 ${n.toLocaleString('en-US')} 行`;
}

export function rowList(ns: number[]): string {
  return ns.map(rowNo).join('、');
}

/** 2026-11 → 2026 年 11 月 */
export function monthLabel(m: string): string {
  return `${m.slice(0, 4)} 年 ${m.slice(5, 7)} 月`;
}

/** ISO（带 +08:00）→ YYYY-MM-DD HH:mm（上海时间） */
export function shanghaiMinute(iso: string): string {
  const t = new Date(iso);
  return new Date(t.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
}
