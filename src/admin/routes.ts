import { Router } from 'express';
import { Pool } from 'pg';
import { HttpError, notFound, validationError } from '../errors';
import { log } from '../log';
import type { AdminUser } from '../contracts';
import { isoShanghai, isUuid, str } from '../util';
import { generateTemporaryPassword, hashPassword } from '../auth/password';
import { deleteUserSessions } from '../auth/session';
import { usernameKey } from '../auth/phantom';
import { withTx } from '../db';

const USERNAME_RE = /^[A-Za-z0-9._-]{1,32}$/;

interface UserRow {
  id: string; username: string; display_name: string; role: string; status: string; created_at: Date; last_login_at: Date | null;
}

const COLS = 'id, username, display_name, role, status, created_at, last_login_at';

function toAdminUser(u: UserRow): AdminUser {
  return {
    id: u.id, username: u.username, displayName: u.display_name, role: u.role, status: u.status,
    createdAt: isoShanghai(u.created_at), lastLoginAt: isoShanghai(u.last_login_at),
  };
}

export function adminRoutes(pool: Pool): Router {
  const r = Router();

  r.get('/users', async (_req, res) => {
    const rows = (await pool.query<UserRow>(`SELECT ${COLS} FROM users ORDER BY created_at, username`)).rows;
    res.set('Cache-Control', 'no-store').json({ users: rows.map(toAdminUser) });
  });

  r.post('/users', async (req, res) => {
    const displayName = str(req.body?.displayName).trim();
    const username = str(req.body?.username).trim();
    const fields: Record<string, string> = {};
    if (!displayName) fields.displayName = 'REQUIRED';
    else if ([...displayName].length > 50) fields.displayName = 'TOO_LONG';
    if (!username) fields.username = 'REQUIRED';
    else if (!USERNAME_RE.test(username)) fields.username = 'INVALID_FORMAT';
    if (Object.keys(fields).length) throw validationError(fields);
    const temp = generateTemporaryPassword();
    const hash = await hashPassword(temp);
    try {
      // 新建同名账号时清掉该用户名此前作为“不存在的用户名”的失败计次，同一事务（编码计划 7.2，A-9）
      const ins = await withTx(pool, async (c) => {
        const r = await c.query<UserRow>(
          `INSERT INTO users(username, display_name, role, password_hash, must_change_password)
           VALUES ($1, $2, 'finance', $3, true) RETURNING ${COLS}`,
          [username, displayName, hash],
        );
        await c.query('DELETE FROM login_failures WHERE username_hash = $1', [usernameKey(username)]);
        return r;
      });
      log('info', 'admin.user_created', 'finance account created', { userId: ins.rows[0].id });
      res.status(201).set('Cache-Control', 'no-store').json({ user: toAdminUser(ins.rows[0]), temporaryPassword: temp });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'USERNAME_TAKEN', '该用户名已被使用，请换一个');
      throw e;
    }
  });

  async function financeUser(id: string): Promise<UserRow> {
    if (!isUuid(id)) throw notFound('找不到该账号');
    const u = await pool.query<UserRow>(`SELECT ${COLS} FROM users WHERE id = $1`, [id]);
    if (u.rowCount === 0) throw notFound('找不到该账号');
    if (u.rows[0].role !== 'finance') throw new HttpError(409, 'NOT_FINANCE_ACCOUNT', '只能管理财务账号');
    return u.rows[0];
  }

  r.post('/users/:id/reset-password', async (req, res) => {
    const u = await financeUser(req.params.id);
    const temp = generateTemporaryPassword();
    await pool.query(
      `UPDATE users SET password_hash = $2, must_change_password = true, failed_attempts = 0, locked_until = NULL WHERE id = $1`,
      [u.id, await hashPassword(temp)],
    );
    await deleteUserSessions(pool, u.id);
    log('info', 'admin.password_reset', 'finance account password reset', { userId: u.id });
    res.set('Cache-Control', 'no-store').json({ temporaryPassword: temp });
  });

  r.post('/users/:id/disable', async (req, res) => {
    const u = await financeUser(req.params.id);
    const up = await pool.query<UserRow>(`UPDATE users SET status = 'disabled' WHERE id = $1 RETURNING ${COLS}`, [u.id]);
    await deleteUserSessions(pool, u.id);
    log('info', 'admin.user_disabled', 'finance account disabled', { userId: u.id });
    res.json({ user: toAdminUser(up.rows[0]) });
  });

  r.post('/users/:id/enable', async (req, res) => {
    const u = await financeUser(req.params.id);
    const up = await pool.query<UserRow>(`UPDATE users SET status = 'active' WHERE id = $1 RETURNING ${COLS}`, [u.id]);
    log('info', 'admin.user_enabled', 'finance account enabled', { userId: u.id });
    res.json({ user: toAdminUser(up.rows[0]) });
  });

  return r;
}
