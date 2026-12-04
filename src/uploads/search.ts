// 搜索词（编码计划第 8 节；规格 FR-036～FR-040）。搜索词只用于参数化查询，不写入日志。
import { trimAll } from '../check/values';
import { validationError } from '../errors';

export const MAX_SEARCH_CHARS = 100;

/** 去掉首尾空白（含全角与不换行空格）；只剩空白 → null（不搜索）；超过 100 个字 → 400 q TOO_LONG。中间空白保留。 */
export function parseSearch(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = trimAll(raw);
  if (s === '') return null;
  if ([...s].length > MAX_SEARCH_CHARS) throw validationError({ q: 'TOO_LONG' });
  return s;
}

/**
 * “包含”匹配的 SQL 片段：strpos 不解释 %、_、\ 与引号，天然按字面匹配；lower() 使英文字母不区分大小写（编码计划 D7）。
 * `param` 为已放入参数数组的占位符（如 `$3`）。
 */
export function containsSql(column: string, param: string): string {
  return `strpos(lower(${column}), lower(${param})) > 0`;
}
