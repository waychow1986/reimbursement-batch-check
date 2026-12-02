const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s);

/** ISO 8601，带 +08:00 时区（编码计划 5.1）。 */
export function isoShanghai(d: Date | string | null | undefined): string | null {
  if (d === null || d === undefined) return null;
  const t = typeof d === 'string' ? new Date(d) : d;
  const s = new Date(t.getTime() + 8 * 3600_000).toISOString().replace(/\.\d{3}Z$/, '');
  return `${s}+08:00`;
}

/** 页面显示用：YYYY-MM-DD HH:mm（Asia/Shanghai，D15）。 */
export function fmtShanghai(d: Date | string): string {
  const t = typeof d === 'string' ? new Date(d) : d;
  return new Date(t.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
}

export function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}
