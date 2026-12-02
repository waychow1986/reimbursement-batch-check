// 上传记录的查询与接口表示（编码计划 5.6 UploadSummary / UploadDetail）。
import { Pool } from 'pg';
import { ISSUE_TYPES } from '../check/messages';
import { Failure } from '../check/readSheet';
import type { UploadDetail, UploadSummary } from '../contracts';
import { isoShanghai } from '../util';

export const SUMMARY_SELECT = `
  SELECT u.id, u.file_name, u.uploader_id, uu.display_name AS uploader_name, u.uploaded_at, u.check_month, u.status,
         u.replaces_upload_id, u.replaced_by_upload_id, u.total_rows, u.processed_rows, u.problem_rows,
         u.failure, u.issue_counts, u.limits_snapshot, u.started_at,
         ro.file_name AS replaces_file_name, ro.uploaded_at AS replaces_uploaded_at,
         rb.file_name AS replaced_by_file_name, rb.uploaded_at AS replaced_by_uploaded_at, rbu.display_name AS replaced_by_uploader_name
    FROM uploads u
    JOIN users uu ON uu.id = u.uploader_id
    LEFT JOIN uploads ro ON ro.id = u.replaces_upload_id
    LEFT JOIN uploads rb ON rb.id = u.replaced_by_upload_id
    LEFT JOIN users rbu ON rbu.id = rb.uploader_id`;

export interface UploadRow {
  id: string; file_name: string; uploader_id: string; uploader_name: string; uploaded_at: Date; check_month: string; status: string;
  replaces_upload_id: string | null; replaced_by_upload_id: string | null; total_rows: number | null; processed_rows: number;
  problem_rows: number | null; failure: Failure | null; issue_counts: Record<string, number> | null;
  limits_snapshot: { name: string; limit: string }[] | null; started_at: Date | null;
  replaces_file_name: string | null; replaces_uploaded_at: Date | null;
  replaced_by_file_name: string | null; replaced_by_uploaded_at: Date | null; replaced_by_uploader_name: string | null;
}

export function failureSummary(f: Failure | null): string | null {
  if (!f) return null;
  if (f.code === 'UNREADABLE') return '文件不是可读的 Excel 表格';
  if (f.code === 'MISSING_COLUMNS') return `缺少列：${f.missing.join('、')}`;
  return '系统处理时出错，请重新上传';
}

export function toSummary(r: UploadRow): UploadSummary {
  return {
    id: r.id,
    fileName: r.file_name,
    uploader: { id: r.uploader_id, displayName: r.uploader_name },
    uploadedAt: isoShanghai(r.uploaded_at),
    checkMonth: r.check_month,
    status: r.status,
    replaced: r.status === 'completed' && r.replaced_by_upload_id !== null,
    totalRows: r.total_rows,
    processedRows: r.processed_rows,
    problemRows: r.status === 'completed' ? r.problem_rows : null,
    failureSummary: r.status === 'failed' ? failureSummary(r.failure) : null,
    replaces: r.replaces_upload_id ? { id: r.replaces_upload_id, fileName: r.replaces_file_name, uploadedAt: isoShanghai(r.replaces_uploaded_at) } : null,
    replacedBy: r.replaced_by_upload_id
      ? { id: r.replaced_by_upload_id, fileName: r.replaced_by_file_name, uploadedAt: isoShanghai(r.replaced_by_uploaded_at), uploaderName: r.replaced_by_uploader_name }
      : null,
  };
}

export async function getUploadRow(pool: Pool, id: string): Promise<UploadRow | undefined> {
  return (await pool.query<UploadRow>(`${SUMMARY_SELECT} WHERE u.id = $1`, [id])).rows[0];
}

export async function toDetail(pool: Pool, r: UploadRow): Promise<UploadDetail> {
  let queue = null;
  if (r.status === 'queued') {
    const q = await pool.query<{ ahead: number }>(
      `SELECT count(*)::int AS ahead FROM uploads
        WHERE status = 'processing' OR (status = 'queued' AND (uploaded_at, id) < ($1::timestamptz, $2::uuid))`,
      [r.uploaded_at, r.id],
    );
    const cur = await pool.query<{ file_name: string; processed_rows: number; total_rows: number | null }>(
      `SELECT file_name, processed_rows, total_rows FROM uploads WHERE status = 'processing' ORDER BY started_at LIMIT 1`,
    );
    queue = {
      ahead: q.rows[0].ahead,
      current: cur.rows[0] ? { fileName: cur.rows[0].file_name, processedRows: cur.rows[0].processed_rows, totalRows: cur.rows[0].total_rows } : null,
    };
  }
  let estimatedSecondsRemaining: number | null = null;
  if (r.status === 'processing' && r.started_at && r.total_rows && r.processed_rows > 0) {
    const elapsed = (Date.now() - new Date(r.started_at).getTime()) / 1000;
    estimatedSecondsRemaining = Math.max(0, Math.round((elapsed / r.processed_rows) * (r.total_rows - r.processed_rows)));
  }
  let issueCounts: Record<string, number> | null = null;
  if (r.status === 'completed' && r.issue_counts) {
    issueCounts = {};
    for (const t of ISSUE_TYPES) issueCounts[t] = r.issue_counts[t] ?? 0;
  }
  return {
    ...toSummary(r),
    queue,
    estimatedSecondsRemaining,
    issueCounts,
    limitsSnapshot: r.limits_snapshot,
    failure: r.status === 'failed' ? r.failure : null,
  };
}
