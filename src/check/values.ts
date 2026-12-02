// 单元格取值与解析（编码计划 6.3；规格 A-3、A-4、A-5）。

/** Excel 日期取 UTC 年月日（exceljs 把 Excel 日期序列按 UTC 午夜给出）。 */
function dateIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** 单元格显示文字：文本原样；数字 String(n)；日期 YYYY-MM-DD；公式取结果；富文本拼接；超链接取文字；错误值取文字。 */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : dateIso(v);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('richText' in o && Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((t) => t.text ?? '').join('');
    if ('formula' in o || 'sharedFormula' in o) return cellText(o.result);
    if ('hyperlink' in o) return cellText(o.text);
    if ('error' in o) return String(o.error);
    if ('text' in o) return cellText(o.text);
  }
  return '';
}

/** 去掉公式外壳，得到计算结果或原值。 */
export function unwrap(v: unknown): unknown {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    if ('formula' in o || 'sharedFormula' in o) return unwrap(o.result);
  }
  return v;
}

const WS = /\s/g; // JS 的 \s 已包含全角空格 U+3000、不换行空格与 BOM

export function trimAll(s: string): string {
  return s.replace(/^\s+|\s+$/g, '');
}

export function isBlank(s: string): boolean {
  return trimAll(s) === '';
}

/** FR-035 / A-5：去掉全部空白后比较。 */
export function normalizeInvoice(s: string): string {
  return s.replace(WS, '');
}

const SCALE = 1_000_000n;

function decimalToMicros(intPart: string, frac: string): bigint {
  const f = (frac + '000000').slice(0, 6);
  // 第 7 位起四舍五入
  let micros = BigInt(intPart || '0') * SCALE + BigInt(f);
  if (frac.length > 6 && frac[6] >= '5') micros += 1n;
  return micros;
}

export type AmountResult = { ok: true; micros: bigint } | { ok: false };

/** A-3：数字单元格，或可读成数字的文字（可带千分位）；必须大于 0。金额以百万分之一元的 BigInt 表示，避免浮点误差。 */
export function parseAmount(raw: unknown): AmountResult {
  const v = unwrap(raw);
  let micros: bigint;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return { ok: false };
    const s = v.toFixed(6);
    if (s.startsWith('-')) return { ok: false };
    const [i, f] = s.split('.');
    micros = decimalToMicros(i, f ?? '');
  } else if (typeof v === 'string' || (v && typeof v === 'object' && !(v instanceof Date) && ('richText' in (v as object) || 'text' in (v as object)))) {
    const s = trimAll(cellText(v));
    const m = /^(\d+)(?:\.(\d+))?$/.exec(s) ?? /^(\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/.exec(s);
    if (!m) return { ok: false };
    micros = decimalToMicros(m[1].replace(/,/g, ''), m[2] ?? '');
  } else {
    return { ok: false };
  }
  if (micros <= 0n) return { ok: false };
  return { ok: true, micros };
}

/** 金额显示：至少两位小数；plain 用于接口字段，display 带千分位。 */
export function formatAmount(micros: bigint): { plain: string; display: string } {
  const int = micros / SCALE;
  let frac = (micros % SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  const intStr = int.toString();
  return { plain: `${intStr}.${frac}`, display: `${int.toLocaleString('en-US')}.${frac}` };
}

export function limitToMicros(limit: string): bigint {
  const [i, f] = limit.split('.');
  return decimalToMicros(i, f ?? '');
}

export type DateResult = { ok: true; iso: string } | { ok: false };

function ymd(y: number, m: number, d: number): DateResult {
  if (m < 1 || m > 12 || d < 1 || d > 31) return { ok: false };
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return { ok: false };
  return { ok: true, iso: dateIso(t) };
}

/** A-4：Excel 日期单元格；文字 YYYY-M-D、YYYY/M/D、YYYY.M.D、YYYY年M月D日。纯数字、缺年份、不存在的日期为无法识别。 */
export function parseDate(raw: unknown): DateResult {
  const v = unwrap(raw);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? { ok: false } : { ok: true, iso: dateIso(v) };
  if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) return { ok: false };
  const s = trimAll(cellText(v));
  let m = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(s);
  if (m) return ymd(Number(m[1]), Number(m[3]), Number(m[4]));
  m = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(s);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  return { ok: false };
}
