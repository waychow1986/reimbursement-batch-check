import { Router } from 'express';
import { Pool } from 'pg';
import { HttpError, notFound, validationError } from '../errors';
import type { Limit } from '../contracts';
import { isoShanghai, isUuid, str } from '../util';

const LIMIT_RE = /^\d{1,10}(\.\d{1,2})?$/;

export function validLimit(v: unknown): string | null {
  const s = typeof v === 'number' ? String(v) : str(v).trim();
  if (!LIMIT_RE.test(s)) return null;
  if (Number(s) <= 0) return null;
  return Number(s).toFixed(2);
}

interface Row { id: string; name: string; limit_amount: string; updated_by: string; display_name: string; updated_at: Date }

const SELECT = `SELECT c.id, c.name, c.limit_amount::text AS limit_amount, c.updated_by, u.display_name, c.updated_at
                  FROM category_limits c JOIN users u ON u.id = c.updated_by`;

function toLimit(r: Row): Limit {
  return { id: r.id, name: r.name, limit: r.limit_amount, updatedBy: { id: r.updated_by, displayName: r.display_name }, updatedAt: isoShanghai(r.updated_at) };
}

export function limitsRoutes(pool: Pool): Router {
  const r = Router();

  async function one(id: string) {
    return (await pool.query<Row>(`${SELECT} WHERE c.id = $1`, [id])).rows[0];
  }

  r.get('/', async (_req, res) => {
    const rows = (await pool.query<Row>(SELECT)).rows;
    rows.sort((x, y) => x.name.localeCompare(y.name, 'zh-CN'));
    res.set('Cache-Control', 'no-store').json({ limits: rows.map(toLimit) });
  });

  r.post('/', async (req, res) => {
    const name = str(req.body?.name).trim();
    const limit = validLimit(req.body?.limit);
    const fields: Record<string, string> = {};
    if (!name) fields.name = 'REQUIRED';
    else if ([...name].length > 50) fields.name = 'TOO_LONG';
    if (limit === null) fields.limit = 'LIMIT_INVALID';
    if (Object.keys(fields).length) throw validationError(fields);
    try {
      const ins = await pool.query<{ id: string }>(
        'INSERT INTO category_limits(name, limit_amount, updated_by, updated_at) VALUES ($1, $2, $3, now()) RETURNING id',
        [name, limit, req.auth!.user.id],
      );
      res.status(201).json({ limit: toLimit(await one(ins.rows[0].id)) });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'CATEGORY_EXISTS', `类别“${name}”已存在`);
      throw e;
    }
  });

  r.put('/:id', async (req, res) => {
    if (!isUuid(req.params.id)) throw notFound('找不到该类别');
    const limit = validLimit(req.body?.limit);
    if (limit === null) throw validationError({ limit: 'LIMIT_INVALID' });
    const up = await pool.query('UPDATE category_limits SET limit_amount = $2, updated_by = $3, updated_at = now() WHERE id = $1', [req.params.id, limit, req.auth!.user.id]);
    if (up.rowCount === 0) throw notFound('找不到该类别');
    res.json({ limit: toLimit(await one(req.params.id)) });
  });

  r.delete('/:id', async (req, res) => {
    if (!isUuid(req.params.id)) throw notFound('找不到该类别');
    const d = await pool.query('DELETE FROM category_limits WHERE id = $1', [req.params.id]);
    if (d.rowCount === 0) throw notFound('找不到该类别');
    res.status(204).end();
  });

  return r;
}
