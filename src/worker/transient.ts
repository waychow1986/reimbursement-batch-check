// 判定“短暂故障”（编码计划 5.4；规格 FR-001、FR-006）：数据库暂时连不上或连接中断。
// 其余异常（文件内容触发的程序错误、SQL 约束错误等）一律按非短暂处理，直接标为处理时出错。

const NODE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);
const SQLSTATES = new Set(['57P01', '57P02', '57P03', '53300']);
const PG_MESSAGES = [
  'Connection terminated',
  'timeout exceeded when trying to connect',
  'Query read timeout',
  'Client has encountered a connection error and is not queryable',
];

export function isTransientDbError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const code = (e as { code?: unknown }).code;
  if (typeof code === 'string') {
    if (NODE_CODES.has(code) || SQLSTATES.has(code) || /^08[0-9A-Z]{3}$/.test(code)) return true;
  }
  if (PG_MESSAGES.some((m) => e.message.includes(m))) return true;
  if (e instanceof AggregateError && e.errors.length > 0) return e.errors.every((x) => isTransientDbError(x));
  return false;
}
