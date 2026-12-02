import { Router } from 'express';
import { Pool } from 'pg';
import { HttpError, validationError } from '../errors';
import { log } from '../log';
import { str } from '../util';
import { hashPassword, passwordRuleErrors, verifyPassword } from './password';
import { apiGate, clearSessionCookie, createSession, deleteUserSessions, setSessionCookie } from './session';

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

export function authRoutes(pool: Pool): Router {
  const r = Router();

  r.post('/login', async (req, res) => {
    const username = str(req.body?.username).trim();
    const password = str(req.body?.password);
    if (!username || !password) {
      const fields: Record<string, string> = {};
      if (!username) fields.username = 'REQUIRED';
      if (!password) fields.password = 'REQUIRED';
      throw validationError(fields, '请输入用户名和密码');
    }
    const u = await pool.query(
      `SELECT id, username, display_name, role, password_hash, must_change_password, status, failed_attempts,
              locked_until, locked_until > now() AS locked
         FROM users WHERE lower(username) = lower($1)`,
      [username],
    );
    const invalid = new HttpError(401, 'INVALID_CREDENTIALS', '用户名或密码不正确');
    if (u.rowCount === 0) throw invalid;
    const user = u.rows[0];
    if (user.locked) {
      throw new HttpError(423, 'ACCOUNT_LOCKED', '连续 5 次密码错误，账号已锁定 15 分钟', { lockedUntil: new Date(user.locked_until).toISOString() });
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      const up = await pool.query(
        `UPDATE users SET
            failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END,
            locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
          WHERE id = $1 RETURNING locked_until, locked_until > now() AS locked`,
        [user.id, MAX_ATTEMPTS, LOCK_MINUTES],
      );
      if (up.rows[0].locked) {
        log('warn', 'auth.account_locked', 'account locked after repeated failed logins', { userId: user.id });
        throw new HttpError(423, 'ACCOUNT_LOCKED', '连续 5 次密码错误，账号已锁定 15 分钟', { lockedUntil: new Date(up.rows[0].locked_until).toISOString() });
      }
      throw invalid;
    }
    if (user.status === 'disabled') throw new HttpError(403, 'ACCOUNT_DISABLED', '该账号已停用，请联系管理员');
    await pool.query('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [user.id]);
    const token = await createSession(pool, user.id);
    setSessionCookie(req, res, token);
    log('info', 'auth.login', 'user logged in', { userId: user.id });
    res.set('Cache-Control', 'no-store').json({
      user: { id: user.id, username: user.username, displayName: user.display_name, role: user.role, mustChangePassword: user.must_change_password },
    });
  });

  r.post('/logout', async (req, res) => {
    if (req.auth) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [req.auth.tokenHash]);
    clearSessionCookie(req, res);
    res.status(204).end();
  });

  r.get('/me', apiGate(), (req, res) => {
    res.set('Cache-Control', 'no-store').json({ user: req.auth!.user });
  });

  r.post('/password', apiGate(), async (req, res) => {
    const auth = req.auth!;
    const currentPassword = str(req.body?.currentPassword);
    const newPassword = str(req.body?.newPassword);
    const confirmPassword = str(req.body?.confirmPassword);
    const row = (await pool.query('SELECT password_hash FROM users WHERE id = $1', [auth.user.id])).rows[0];
    const fields: Record<string, string> = {};
    const currentOk = currentPassword !== '' && (await verifyPassword(currentPassword, row.password_hash));
    if (!currentOk) fields.currentPassword = 'CURRENT_PASSWORD_WRONG';
    const ruleErrs = passwordRuleErrors(newPassword);
    if (ruleErrs.length) fields.newPassword = ruleErrs[0];
    else if (currentOk && newPassword === currentPassword) fields.newPassword = 'PASSWORD_SAME_AS_CURRENT';
    if (confirmPassword !== newPassword) fields.confirmPassword = 'PASSWORD_MISMATCH';
    if (Object.keys(fields).length) throw validationError(fields, '密码未修改，请按提示改正');
    const hash = await hashPassword(newPassword);
    await pool.query('UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1', [auth.user.id, hash]);
    await deleteUserSessions(pool, auth.user.id, auth.tokenHash);
    log('info', 'auth.password_changed', 'user changed password', { userId: auth.user.id });
    res.status(204).end();
  });

  return r;
}
