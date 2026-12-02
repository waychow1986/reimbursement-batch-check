/** 上传当天（Asia/Shanghai）所在月份。 */
export function currentMonth(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 7);
}

/** FR-017 / D5：本月及之前 23 个月，共 24 项，从新到旧。 */
export function allowedMonths(now: Date = new Date()): string[] {
  const [y, m] = currentMonth(now).split('-').map(Number);
  const out: string[] = [];
  for (let i = 0; i < 24; i++) {
    const t = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(t.toISOString().slice(0, 7));
  }
  return out;
}
