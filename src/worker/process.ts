// 后台处理一份上传（编码计划 6.2；规格 FR-021–FR-041、FR-047–FR-049、FR-054、FR-055）。
import { Pool } from 'pg';
import { annotate } from '../annotate/annotate';
import { ISSUE_TYPES, IssueType } from '../check/messages';
import { Failure, readSheet } from '../check/readSheet';
import { checkRow, HistoryHit, LimitEntry, prepareContext, RowResult } from '../check/rules';
import { withTx } from '../db';
import { log } from '../log';
import { isoShanghai } from '../util';

export const MAX_ATTEMPTS = 3;

export interface ProcessOptions {
  /** 每行之后额外等待的毫秒数（只在测试环境提供，编码计划 8.4） */
  rowDelayMs?: number;
  progressEveryRows?: number;
  progressEveryMs?: number;
  onProgress?: (processed: number) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

/** 启动时：中断的“处理中”重新排队；第 3 次中断改为无法处理（D8）。 */
export async function recoverInterrupted(pool: Pool): Promise<number> {
  const r = await pool.query(
    `UPDATE uploads SET
        attempts = attempts + 1,
        status = CASE WHEN attempts + 1 >= $1 THEN 'failed' ELSE 'queued' END,
        failure = CASE WHEN attempts + 1 >= $1 THEN '{"code":"PROCESSING_ERROR"}'::jsonb ELSE NULL END,
        finished_at = CASE WHEN attempts + 1 >= $1 THEN now() ELSE NULL END,
        processed_rows = 0, total_rows = NULL, started_at = NULL, limits_snapshot = NULL
      WHERE status = 'processing'`,
    [MAX_ATTEMPTS],
  );
  return r.rowCount ?? 0;
}

async function markFailed(pool: Pool, id: string, failure: Failure): Promise<void> {
  await pool.query(
    `UPDATE uploads SET status = 'failed', failure = $2, finished_at = now() WHERE id = $1 AND status = 'processing'`,
    [id, JSON.stringify(failure)],
  );
}

async function historyLookup(pool: Pool, norms: string[], selfId: string, replacesId: string | null): Promise<Map<string, HistoryHit[]>> {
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

export async function processUpload(pool: Pool, id: string, opts: ProcessOptions = {}): Promise<void> {
  const started = Date.now();
  try {
    await doProcess(pool, id, opts);
    log('info', 'upload.processed', 'upload processing finished', { uploadId: id, durationMs: Date.now() - started });
  } catch (e) {
    log('error', 'upload.processing_crashed', 'upload processing crashed', { uploadId: id, errorName: e instanceof Error ? e.name : 'unknown' });
    await markFailed(pool, id, { code: 'PROCESSING_ERROR' }).catch(() => undefined);
  }
}

async function doProcess(pool: Pool, id: string, opts: ProcessOptions): Promise<void> {
  const everyRows = opts.progressEveryRows ?? 100;
  const everyMs = opts.progressEveryMs ?? 1000;
  const delay = opts.rowDelayMs ?? 0;

  const u = (await pool.query<{
    file_name: string; uploaded_at: Date; check_month: string; status: string; replaces_upload_id: string | null;
    limits_snapshot: LimitEntry[] | null; uploader_name: string; original: Buffer;
  }>(
    `SELECT u.file_name, u.uploaded_at, u.check_month, u.status, u.replaces_upload_id, u.limits_snapshot, us.display_name AS uploader_name, f.original
       FROM uploads u JOIN users us ON us.id = u.uploader_id JOIN upload_files f ON f.upload_id = u.id WHERE u.id = $1`,
    [id],
  )).rows[0];
  if (!u || u.status !== 'processing') return;

  const read = await readSheet(u.original);
  if (!read.ok) {
    await markFailed(pool, id, read.failure);
    return;
  }
  const rows = read.rows;
  await pool.query('UPDATE uploads SET total_rows = $2, processed_rows = 0 WHERE id = $1', [id, rows.length]);

  const base = prepareContext(rows, { checkMonth: u.check_month, limits: u.limits_snapshot ?? [], history: new Map() });
  const history = await historyLookup(pool, [...base.sameFile.keys()], id, u.replaces_upload_id);
  const ctx = { ...base, history };

  const results: RowResult[] = [];
  let lastWrite = Date.now();
  let lastRows = 0;
  for (let i = 0; i < rows.length; i++) {
    results.push(checkRow(rows[i], ctx));
    const done = i + 1;
    if (delay > 0 && (done % 20 === 0 || done === rows.length)) await sleep(delay * (done % 20 === 0 ? 20 : done % 20));
    if (done - lastRows >= everyRows || Date.now() - lastWrite >= everyMs) {
      await pool.query('UPDATE uploads SET processed_rows = $2 WHERE id = $1', [id, done]);
      opts.onProgress?.(done);
      lastWrite = Date.now();
      lastRows = done;
    }
  }

  const problems = results.filter((r) => r.issues.length > 0);
  const counts = Object.fromEntries(ISSUE_TYPES.map((t) => [t, 0])) as Record<IssueType, number>;
  for (const p of problems) for (const t of new Set(p.issues.map((i) => i.type))) counts[t] += 1;

  const annotated = await annotate(u.original, problems, {
    fileName: u.file_name, uploaderName: u.uploader_name, uploadedAt: isoShanghai(u.uploaded_at)!, checkMonth: u.check_month,
    totalRows: rows.length, problemRows: problems.length, issueCounts: counts,
  });

  await withTx(pool, async (c) => {
    for (let i = 0; i < problems.length; i += 1000) {
      const b = problems.slice(i, i + 1000);
      await c.query(
        `INSERT INTO row_issues(upload_id, row_number, cells, issues, types)
         SELECT $1, t.rn, t.cells, t.issues, string_to_array(t.types, ',')
           FROM unnest($2::int[], $3::jsonb[], $4::jsonb[], $5::text[]) AS t(rn, cells, issues, types)`,
        [id, b.map((p) => p.rowNumber), b.map((p) => JSON.stringify(p.cells)), b.map((p) => JSON.stringify(p.issues)), b.map((p) => [...new Set(p.issues.map((x) => x.type))].join(','))],
      );
    }
    const inv = results.filter((r) => r.invoiceNorm !== null);
    for (let i = 0; i < inv.length; i += 5000) {
      const b = inv.slice(i, i + 5000);
      await c.query(
        `INSERT INTO invoice_entries(upload_id, row_number, invoice_norm) SELECT $1, * FROM unnest($2::int[], $3::text[])`,
        [id, b.map((r) => r.rowNumber), b.map((r) => r.invoiceNorm)],
      );
    }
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
  opts.onProgress?.(rows.length);
}
