// 后台处理一份上传（迭代 1 编码计划 6.2；迭代 2 编码计划第 5、6 节：检查点式处理与短暂故障恢复）。
import { Pool, PoolClient } from 'pg';
import { annotate } from '../annotate/annotate';
import { ISSUE_TYPES, IssueType } from '../check/messages';
import { Failure, readSheet } from '../check/readSheet';
import { checkRow, HistoryHit, Issue, LimitEntry, prepareContext, RowResult } from '../check/rules';
import { log } from '../log';
import { isoShanghai } from '../util';
import { isTransientDbError } from './transient';

/** 同一份上传最多尝试 3 次（含第一次，规格 FR-003）；attempts 记“已被中断的次数”。 */
export const MAX_ATTEMPTS = 3;
/** 检查点写入间隔上限（编码计划 6；规格 FR-013） */
export const PROGRESS_EVERY_MS = 500;

export type ProcessOutcome = 'completed' | 'failed' | 'interrupted';

export interface ProcessOptions {
  /** 每行之后额外等待的毫秒数（只在测试环境提供） */
  rowDelayMs?: number;
  /** 检查点写入间隔（毫秒），缺省 500 */
  progressEveryMs?: number;
  /** 仅测试：另按行数写检查点（生产不设置，只按时间写，编码计划 D4） */
  progressEveryRows?: number;
  /** 仅测试：每个检查点落库之后调用；返回 Promise 时等待它（编码计划 5.2 第 8 点） */
  onProgress?: (processed: number) => unknown;
  /** 仅测试：每检查完一行调用，用于对照“实际已检查行数” */
  onRowChecked?: (checked: number) => void;
  /** 标记失败写库遇到短暂故障时的重试间隔，缺省 2000 ms */
  failRetryMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errName = (e: unknown) => (e instanceof Error ? e.name : 'unknown');

/** 取队首一份，置为处理中并保存此刻的类别上限（FR-041）。 */
export async function claimNext(pool: Pool): Promise<string | null> {
  const r = await pool.query<{ id: string }>(
    `UPDATE uploads SET status = 'processing', started_at = now(), processed_rows = 0, total_rows = NULL,
            limits_snapshot = (SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'limit', limit_amount::text) ORDER BY name), '[]'::jsonb)
                                 FROM category_limits)
      WHERE id = (SELECT id FROM uploads WHERE status = 'queued' ORDER BY uploaded_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id`,
  );
  return r.rows[0]?.id ?? null;
}

/**
 * 接管残留的“处理中”（编码计划 5.3）：计一次尝试；满 3 次标为处理时出错，否则保持处理中并从检查点接着处理。
 * 进度、总行数、上限快照与开始时间都不动（FR-002、FR-007、FR-012）。
 * 返回要接着处理的上传 id；没有残留或已判失败时返回 null。
 */
export async function takeOverInterrupted(pool: Pool): Promise<string | null> {
  const r = await pool.query<{ id: string; status: string; attempts: number; processed_rows: number }>(
    `UPDATE uploads SET
        attempts    = attempts + 1,
        status      = CASE WHEN attempts + 1 >= $1 THEN 'failed' ELSE 'processing' END,
        failure     = CASE WHEN attempts + 1 >= $1 THEN '{"code":"PROCESSING_ERROR"}'::jsonb ELSE failure END,
        finished_at = CASE WHEN attempts + 1 >= $1 THEN now() ELSE finished_at END
      WHERE status = 'processing'
      RETURNING id, status, attempts, processed_rows`,
    [MAX_ATTEMPTS],
  );
  let resume: string | null = null;
  for (const row of r.rows) {
    if (row.status === 'processing') {
      log('info', 'upload.processing_resumed', 'resuming interrupted upload from checkpoint', { uploadId: row.id, rows: row.processed_rows, count: row.attempts + 1 });
      resume ??= row.id;
    } else {
      log('error', 'upload.processing_failed', 'upload could not be processed after repeated attempts', { uploadId: row.id, count: row.attempts });
    }
  }
  return resume;
}

/** 标为无法处理；遇到短暂故障时每隔一段时间重试直到写上（现状卡住的根因，编码计划 5.2、D5）。 */
async function markFailed(pool: Pool, id: string, failure: Failure, retryMs = 2000): Promise<void> {
  for (;;) {
    try {
      await pool.query(
        `UPDATE uploads SET status = 'failed', failure = $2, finished_at = now() WHERE id = $1 AND status = 'processing'`,
        [id, JSON.stringify(failure)],
      );
      return;
    } catch (e) {
      if (!isTransientDbError(e)) throw e;
      await sleep(retryMs);
    }
  }
}
async function historyLookup(pool: Pool | PoolClient, norms: string[], selfId: string, replacesId: string | null): Promise<Map<string, HistoryHit[]>> {
  const map = new Map<string, HistoryHit[]>();
  for (let i = 0; i < norms.length; i += 500) {
    const batch = norms.slice(i, i + 500);
    const r = await pool.query<{ invoice_norm: string; row_number: number; id: string; file_name: string; uploaded_at: Date }>(
      `SELECT ie.invoice_norm, ie.row_number, u.id, u.file_name, u.uploaded_at
         FROM invoice_entries ie JOIN uploads u ON u.id = ie.upload_id
        WHERE ie.invoice_norm = ANY($1) AND u.status = 'completed'
          AND u.replaced_by_upload_id IS NULL AND u.id <> $2
          AND ($3::uuid IS NULL OR u.id <> $3)
        ORDER BY u.uploaded_at, u.id, ie.row_number`,
      [batch, selfId, replacesId],
    );
    for (const row of r.rows) {
      let hits = map.get(row.invoice_norm);
      if (!hits) { hits = []; map.set(row.invoice_norm, hits); }
      let h = hits.find((x) => x.uploadId === row.id);
      if (!h) {
        h = { uploadId: row.id, fileName: row.file_name, uploadedAt: isoShanghai(row.uploaded_at)!, rowNumbers: [] };
        hits.push(h);
      }
      h.rowNumbers.push(row.row_number);
    }
  }
  return map;
}

export async function processUpload(pool: Pool, id: string, opts: ProcessOptions = {}): Promise<ProcessOutcome> {
  const started = Date.now();
  try {
    const outcome = await doProcess(pool, id, opts);
    if (outcome === 'completed') log('info', 'upload.processed', 'upload processing finished', { uploadId: id, durationMs: Date.now() - started });
    return outcome;
  } catch (e) {
    if (isTransientDbError(e)) {
      // 状态保持“处理中”；由主循环在数据库稳定后接管并计一次尝试（编码计划 5.2、D3）
      log('warn', 'upload.processing_interrupted', 'upload processing interrupted by a transient database error', { uploadId: id, errorName: errName(e) });
      return 'interrupted';
    }
    log('error', 'upload.processing_crashed', 'upload processing crashed', { uploadId: id, errorName: errName(e) });
    await markFailed(pool, id, { code: 'PROCESSING_ERROR' }, opts.failRetryMs);
    return 'failed';
  }
}

async function writeCheckpoint(c: PoolClient, id: string, batch: RowResult[], done: number): Promise<void> {
  const problems = batch.filter((r) => r.issues.length > 0);
  for (let i = 0; i < problems.length; i += 1000) {
    const b = problems.slice(i, i + 1000);
    await c.query(
      `INSERT INTO row_issues(upload_id, row_number, cells, issues, types)
       SELECT $1, t.rn, t.cells, t.issues, string_to_array(t.types, ',')
         FROM unnest($2::int[], $3::jsonb[], $4::jsonb[], $5::text[]) AS t(rn, cells, issues, types)`,
      [id, b.map((p) => p.rowNumber), b.map((p) => JSON.stringify(p.cells)), b.map((p) => JSON.stringify(p.issues)), b.map((p) => [...new Set(p.issues.map((x) => x.type))].join(','))],
    );
  }
  const inv = batch.filter((r) => r.invoiceNorm !== null);
  for (let i = 0; i < inv.length; i += 5000) {
    const b = inv.slice(i, i + 5000);
    await c.query(
      `INSERT INTO invoice_entries(upload_id, row_number, invoice_norm) SELECT $1, * FROM unnest($2::int[], $3::text[])`,
      [id, b.map((r) => r.rowNumber), b.map((r) => r.invoiceNorm)],
    );
  }
  await c.query(`UPDATE uploads SET processed_rows = $2 WHERE id = $1 AND status = 'processing'`, [id, done]);
}

/**
 * 处理一份上传期间独占一个连接（编码计划 5.2）：该连接被断开时，下一次检查点即报错并按短暂故障中断，
 * 不会静默换一个连接继续（测试环境故障注入据此只影响本份上传，编码计划 12.1）。
 */
async function doProcess(pool: Pool, id: string, opts: ProcessOptions): Promise<ProcessOutcome> {
  const c = await pool.connect();
  let broken = false;
  const onError = () => { broken = true; };
  c.on('error', onError);
  try {
    return await processWith(c, pool, id, opts);
  } catch (e) {
    broken = true;
    throw e;
  } finally {
    c.removeListener('error', onError);
    c.release(broken);
  }
}

async function inTx<T>(c: PoolClient, fn: () => Promise<T>): Promise<T> {
  await c.query('BEGIN');
  try {
    const r = await fn();
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  }
}

async function processWith(c: PoolClient, pool: Pool, id: string, opts: ProcessOptions): Promise<ProcessOutcome> {
  const everyMs = opts.progressEveryMs ?? PROGRESS_EVERY_MS;
  const everyRows = opts.progressEveryRows ?? Infinity;
  const delay = opts.rowDelayMs ?? 0;

  const u = (await c.query<{
    file_name: string; uploaded_at: Date; check_month: string; status: string; replaces_upload_id: string | null;
    limits_snapshot: LimitEntry[] | null; uploader_name: string; original: Buffer; processed_rows: number; total_rows: number | null;
  }>(
    `SELECT u.file_name, u.uploaded_at, u.check_month, u.status, u.replaces_upload_id, u.limits_snapshot, u.processed_rows, u.total_rows,
            us.display_name AS uploader_name, f.original
       FROM uploads u JOIN users us ON us.id = u.uploader_id JOIN upload_files f ON f.upload_id = u.id WHERE u.id = $1`,
    [id],
  )).rows[0];
  if (!u || u.status !== 'processing') return 'failed';

  const read = await readSheet(u.original);
  if (!read.ok) {
    await markFailed(pool, id, read.failure, opts.failRetryMs);
    return 'failed';
  }
  const rows = read.rows;
  // 总行数只写一次，之后不再改变（FR-012）
  if (u.total_rows === null) await c.query('UPDATE uploads SET total_rows = $2 WHERE id = $1 AND total_rows IS NULL', [id, rows.length]);

  // 上限用开始检查时存下的快照，接着处理时不重取（FR-001）；历史查重范围在本份完成前不变（编码计划 5.2 第 4 点）
  const base = prepareContext(rows, { checkMonth: u.check_month, limits: u.limits_snapshot ?? [], history: new Map() });
  const history = await historyLookup(c, [...base.sameFile.keys()], id, u.replaces_upload_id);
  const ctx = { ...base, history };

  // 从检查点接着检查（FR-002）：processed_rows 恰为已检查且结果已落库的行数
  const start = Math.min(u.processed_rows, rows.length);
  let batch: RowResult[] = [];
  let lastWrite = Date.now();
  let lastRows = start;
  for (let i = start; i < rows.length; i++) {
    batch.push(checkRow(rows[i], ctx));
    const done = i + 1;
    opts.onRowChecked?.(done);
    if (delay > 0 && (done % 20 === 0 || done === rows.length)) await sleep(delay * (done % 20 === 0 ? 20 : done % 20));
    if (done === rows.length || done - lastRows >= everyRows || Date.now() - lastWrite >= everyMs) {
      const b = batch;
      await inTx(c, () => writeCheckpoint(c, id, b, done));
      batch = [];
      lastWrite = Date.now();
      lastRows = done;
      await opts.onProgress?.(done);
    }
  }

  // 全部行检查完：读回本份全部问题行，计数、生成标注表格（输入与不中断时相同）
  const stored = (await c.query<{ row_number: number; cells: RowResult['cells']; issues: Issue[] }>(
    'SELECT row_number, cells, issues FROM row_issues WHERE upload_id = $1 ORDER BY row_number', [id],
  )).rows;
  const problems: RowResult[] = stored.map((x) => ({ rowNumber: x.row_number, cells: x.cells, issues: x.issues, invoiceNorm: null }));
  const counts = Object.fromEntries(ISSUE_TYPES.map((t) => [t, 0])) as Record<IssueType, number>;
  for (const p of problems) for (const t of new Set(p.issues.map((i) => i.type))) counts[t] += 1;

  const annotated = await annotate(u.original, problems, {
    fileName: u.file_name, uploaderName: u.uploader_name, uploadedAt: isoShanghai(u.uploaded_at)!, checkMonth: u.check_month,
    totalRows: rows.length, problemRows: problems.length, issueCounts: counts,
  });

  await inTx(c, async () => {
    await c.query('UPDATE upload_files SET annotated = $2 WHERE upload_id = $1', [id, annotated]);
    await c.query(
      `UPDATE uploads SET status = 'completed', processed_rows = total_rows, problem_rows = $2, issue_counts = $3, finished_at = now()
        WHERE id = $1`,
      [id, problems.length, JSON.stringify(counts)],
    );
    if (u.replaces_upload_id) {
      await c.query(
        `UPDATE uploads SET replaced_by_upload_id = $1, replaced_at = now() WHERE id = $2 AND replaced_by_upload_id IS NULL`,
        [id, u.replaces_upload_id],
      );
    }
  });
  return 'completed';
}
