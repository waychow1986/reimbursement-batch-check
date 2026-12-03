import { Router } from 'express';
import { Pool } from 'pg';
import { HttpError, notFound } from './errors';
import { TEMPLATE_FILE_NAME, templateBuffer } from './template';
import { isUuid } from './util';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export function annotatedFileName(original: string): string {
  return original.replace(/\.xlsx$/i, '') + '_核对结果.xlsx';
}

export function downloadRoutes(pool: Pool): Router {
  const r = Router();

  r.get('/template.xlsx', async (_req, res) => {
    const buf = await templateBuffer();
    res.set({ 'Content-Type': XLSX, 'Content-Disposition': contentDisposition(TEMPLATE_FILE_NAME), 'Cache-Control': 'no-store' }).send(buf);
  });

  r.get('/uploads/:id/annotated', async (req, res) => {
    if (!isUuid(req.params.id)) throw notFound('找不到该上传记录');
    const q = await pool.query<{ file_name: string; status: string; annotated: Buffer | null }>(
      `SELECT u.file_name, u.status, f.annotated FROM uploads u JOIN upload_files f ON f.upload_id = u.id WHERE u.id = $1`,
      [req.params.id],
    );
    if (q.rowCount === 0) throw notFound('找不到该上传记录');
    const row = q.rows[0];
    if (row.status !== 'completed' || !row.annotated) throw new HttpError(409, 'NOT_COMPLETED', '该次上传没有标注表格');
    res.set({ 'Content-Type': XLSX, 'Content-Disposition': contentDisposition(annotatedFileName(row.file_name)), 'Cache-Control': 'no-store' }).send(row.annotated);
  });

  return r;
}
