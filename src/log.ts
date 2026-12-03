// JSON 行日志（编码计划第 7 节）：只记录 ID、计数、错误类型；不记录口令、Cookie、文件名、单元格、用户名与姓名。
export type Level = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface SafeFields {
  uploadId?: string;
  userId?: string;
  rows?: number;
  durationMs?: number;
  errorName?: string;
  method?: string;
  route?: string;
  status?: number;
  count?: number;
}

let sink: (line: string) => void = (line) => process.stdout.write(line + '\n');
let silent = false;

export function setLogSink(fn: (line: string) => void): void { sink = fn; }
export function setLogSilent(v: boolean): void { silent = v; }

export function log(level: Level, event: string, msg: string, fields: SafeFields = {}): void {
  if (silent && level !== 'fatal') return;
  const entry = { time: new Date().toISOString(), level, event, msg, ...fields };
  sink(JSON.stringify(entry));
}
