// /api/uploads（编码计划 5.6、6.1；规格 FR-016–FR-020、FR-042–FR-046、FR-057–FR-059）。
import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import { Pool } from 'pg';
import { ISSUE_TYPES, IssueType } from '../check/messages';
import { withTx } from '../db';
import { HttpError, notFound, validationError } from '../errors';
import { log } from '../log';
import { isUuid, str } from '../util';
import { allowedMonths } from './months';
import { getUploadRow, SUMMARY_SELECT, toDetail, toSummary, UploadRow } from './model';
import { containsSql, parseSearch } from './search';
import { normalizeInvoice } from '../check/values';
import type { UploadList } from '../contracts';

export const MAX_BYTES = 20 * 1024 * 1024; // D4

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1, fields: 10, fieldSize: 1024 } });

/** multer 2 对 multipart 中的文件名按 latin1 解码；这里还原 UTF-8，并去掉路径部分、限 255 字。 */
export function cleanFileName(name: string): string {
  let n = name;
  const asUtf8 = Buffer.from(n, 'latin1').toString('utf8');
  if (/[\u0080-\u00ff]/.test(n) && !asUtf8.includes('\ufffd')) n = asUtf8;
  n = n.split(/[\\/]/).pop() ?? n;
  // eslint-disable-next-line no-control-regex
  n = n.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return [...n].slice(0, 255).join('');
}

function receiveFile(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        const size = Number(req.get('content-length')) || undefined;
        return next(new HttpError(413, 'FILE_TOO_LARGE', '文件超过 20 MB 上限', { sizeBytes: size, maxBytes: MAX_BYTES }));
      }
      return next(new HttpError(400, 'FILE_REQUIRED', '请只选择一个 .xlsx 文件'));
    }
    next(err);
  });
}

const STATUS_FILTERS = ['queued', 'processing', 'completed', 'failed', 'replaced'];

function intParam(v: unknown, def: number, max: number, field: string): number {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw validationError({ [field]: 'INVALID' });
  return n;
}

export function uploadRoutes(pool: Pool): Router {
  const r = Router();

  r.post('/', receiveFile, async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, 'FILE_REQUIRED', '请选择要上传的表格文件');
    const fileName = cleanFileName(file.originalname || '');
    if (!/\.xlsx$/i.test(fileName)) throw new HttpError(400, 'NOT_XLSX', `「${fileName}」不是 Excel 表格，请选择 .xlsx 文件`);
    const checkMonth = str(req.body?.checkMonth).trim();
    const mode = str(req.body?.mode) || 'new';
    const replacesUploadId = str(req.body?.replacesUploadId).trim();
    const fields: Record<string, string> = {};
    if (!checkMonth) fields.checkMonth = 'REQUIRED';
    else if (!allowedMonths().includes(checkMonth)) fields.checkMonth = 'OUT_OF_RANGE';
    if (mode !== 'new' && mode !== 'replace') fields.mode = 'INVALID';
    if (mode === 'replace' && !replacesUploadId) fields.replacesUploadId = 'REQUIRED';
    if (Object.keys(fields).length) throw validationError(fields);

    const unavailable = new HttpError(409, 'REPLACE_TARGET_UNAVAILABLE', '要替换的上传已不可选（可能已被替换或已被另一份上传选中），请重新选择');
    const id = await withTx(pool, async (c) => {
      let replaces: string | null = null;
      if (mode === 'replace') {
        if (!isUuid(replacesUploadId)) throw unavailable;
        const t = await c.query('SELECT status, replaced_by_upload_id FROM uploads WHERE id = $1 FOR UPDATE', [replacesUploadId]);
        if (t.rowCount === 0 || t.rows[0].status !== 'completed' || t.rows[0].replaced_by_upload_id) throw unavailable;
        replaces = replacesUploadId;
      }
      try {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO uploads(file_name, uploader_id, check_month, status, replaces_upload_id) VALUES ($1, $2, $3, 'queued', $4) RETURNING id`,
          [fileName, req.auth!.user.id, checkMonth, replaces],
        );
        await c.query('INSERT INTO upload_files(upload_id, original) VALUES ($1, $2)', [ins.rows[0].id, file.buffer]);
        return ins.rows[0].id;
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw unavailable;
        throw e;
      }
    });
    log('info', 'upload.received', 'upload queued', { uploadId: id, userId: req.auth!.user.id, count: file.size });
    const row = await getUploadRow(pool, id);
    res.status(201).json({ upload: toSummary(row!) });
  });

  r.get('/', async (req, res) => {
    const where: string[] = [];
    const params: unknown[] = [];
    const month = str(req.query.month);
    const status = str(req.query.status);
    const uploaderId = str(req.query.uploaderId);
    if (month) {
      if (!/^\d{4}-\d{2}$/.test(month)) throw validationError({ month: 'INVALID' });
      params.push(month); where.push(`u.check_month = $${params.length}`);
    }
    if (status) {
      if (!STATUS_FILTERS.includes(status)) throw validationError({ status: 'INVALID' });
      if (status === 'completed') where.push(`u.status = 'completed' AND u.replaced_by_upload_id IS NULL`);
      else if (status === 'replaced') where.push(`u.status = 'completed' AND u.replaced_by_upload_id IS NOT NULL`);
      else { params.push(status); where.push(`u.status = $${params.length}`); }
    }
    if (uploaderId) {
      if (!isUuid(uploaderId)) throw validationError({ uploaderId: 'INVALID' });
      params.push(uploaderId); where.push(`u.uploader_id = $${params.length}`);
    }
    // 文件名搜索（FR-024～FR-027；A-10：匹配完整文件名）
    const q = parseSearch(req.query.q);
    if (q !== null) {
      params.push(q); where.push(containsSql('u.file_name', `$${params.length}`));
    }
    const page = intParam(req.query.page, 1, 1_000_000, 'page');
    const pageSize = intParam(req.query.pageSize, 20, 100, 'pageSize');
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM uploads u ${w}`, params)).rows[0].n;
    const allTotal = where.length
      ? (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM uploads')).rows[0].n
      : total;
    const rows = (await pool.query<UploadRow>(
      `${SUMMARY_SELECT} ${w} ORDER BY u.uploaded_at DESC, u.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params,
    )).rows;
    const body: UploadList = { items: rows.map(toSummary), total, page, pageSize, allTotal };
    res.json(body);
  });

  r.get('/uploaders', async (_req, res) => {
    const rows = (await pool.query<{ id: string; display_name: string }>(
      `SELECT DISTINCT us.id, us.display_name FROM uploads u JOIN users us ON us.id = u.uploader_id ORDER BY us.display_name`,
    )).rows;
    res.json({ uploaders: rows.map((x) => ({ id: x.id, displayName: x.display_name })) });
  });

  r.get('/replaceable', async (_req, res) => {
    const rows = (await pool.query<UploadRow>(
      `${SUMMARY_SELECT}
        WHERE u.status = 'completed' AND u.replaced_by_upload_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM uploads p WHERE p.replaces_upload_id = u.id AND p.status <> 'failed')
        ORDER BY u.uploaded_at DESC, u.id DESC LIMIT 200`,
    )).rows;
    res.json({ items: rows.map(toSummary) });
  });

  r.get('/:id', async (req, res) => {
    if (!isUuid(req.params.id)) throw notFound('找不到该上传记录');
    const row = await getUploadRow(pool, req.params.id);
    if (!row) throw notFound('找不到该上传记录');
    res.json({ upload: await toDetail(pool, row) });
  });

  r.get('/:id/issues', async (req, res) => {
    if (!isUuid(req.params.id)) throw notFound('找不到该上传记录');
    const u = await pool.query<{ status: string }>('SELECT status FROM uploads WHERE id = $1', [req.params.id]);
    if (u.rowCount === 0) throw notFound('找不到该上传记录');
    if (u.rows[0].status !== 'completed') throw new HttpError(409, 'NOT_COMPLETED', '该次上传尚未完成检查');
    const type = str(req.query.type);
    if (type && !ISSUE_TYPES.includes(type as IssueType)) throw validationError({ type: 'INVALID' });
    const page = intParam(req.query.page, 1, 1_000_000, 'page');
    const pageSize = intParam(req.query.pageSize, 200, 500, 'pageSize');
    const q = parseSearch(req.query.q);
    const params: unknown[] = [req.params.id];
    let w = 'ri.upload_id = $1';
    if (type) { params.push(type); w += ` AND $${params.length} = ANY(ri.types)`; }
    let from = 'row_issues ri';
    if (q !== null) {
      // 报销人按显示的文字匹配；发票号码与查重同一规范化（去全部空白）后匹配（FR-029、FR-037、A-11）
      params.push(q);
      const conds = [containsSql(`ri.cells->>'报销人'`, `$${params.length}`)];
      const qInv = normalizeInvoice(q);
      if (qInv !== '') {
        from += ' LEFT JOIN invoice_entries ie ON ie.upload_id = ri.upload_id AND ie.row_number = ri.row_number';
        params.push(qInv);
        conds.push(containsSql(`coalesce(ie.invoice_norm, '')`, `$${params.length}`));
      }
      w += ` AND (${conds.join(' OR ')})`;
    }
    const total = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${from} WHERE ${w}`, params)).rows[0].n;
    const rows = (await pool.query<{ row_number: number; cells: unknown; issues: unknown }>(
      `SELECT ri.row_number, ri.cells, ri.issues FROM ${from} WHERE ${w} ORDER BY ri.row_number LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params,
    )).rows;
    res.json({ items: rows.map((x) => ({ rowNumber: x.row_number, cells: x.cells, issues: x.issues })), total, page, pageSize });
  });

  return r;
}
