import { Router } from 'express';
import { Pool } from 'pg';
import { HttpError, validationError } from '../errors';
import { log } from '../log';
import { str } from '../util';
import { hashPassword, passwordRuleErrors, verifyPassword } from './password';
import { dummyHash, usernameKey } from './phantom';
import { apiGate, clearSessionCookie, createSession, deleteUserSessions, setSessionCookie } from './session';

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

const lockedError = (until: Date | string) =>
  new HttpError(423, 'ACCOUNT_LOCKED', '连续 5 次密码错误，账号已锁定 15 分钟', { lockedUntil: new Date(until).toISOString() });

export function authRoutes(pool: Pool): Router {
  const r = Router();
  // 启动时就算好假散列，避免第一次请求多算一次（编码计划 7.2）
  void dummyHash();

  r.post('/login', async (req, res) => {
    const username = str(req.body?.username).trim();
    const password = str(req.body?.password);
    if (!username || !password) {
      const fields: Record<string, string> = {};
      if (!username) fields.username = 'REQUIRED';
      if (!password) fields.password = 'REQUIRED';
      throw validationError(fields, '请输入用户名和密码');
    }
    // 一次查询同时取真实账号与“不存在的用户名”的锁定状态，两种情况往返次数相同（编码计划 7.1）
    const u = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.role, u.password_hash, u.must_change_password, u.status,
              u.locked_until, u.locked_until > now() AS locked,
              lf.locked_until AS lf_locked_until, lf.locked_until > now() AS lf_locked
         FROM (SELECT $1::text AS name, $2::text AS key) p
         LEFT JOIN users u ON lower(u.username) = lower(p.name)
         LEFT JOIN login_failures lf ON lf.username_hash = p.key`,
      [username, usernameKey(username)],
    );
    const invalid = new HttpError(401, 'INVALID_CREDENTIALS', '用户名或密码不正确');
    const user = u.rows[0];
    if (user.id === null) {
      // 不存在的用户名：与真实账号相同的锁定规则与相同的工作量（编码计划 7.2）
      if (user.lf_locked) throw lockedError(user.lf_locked_until);
      await verifyPassword(password, await dummyHash());
      const up = await pool.query(
        `INSERT INTO login_failures AS lf (username_hash, failed_attempts, locked_until, updated_at)
         VALUES ($1, 1, NULL, now())
         ON CONFLICT (username_hash) DO UPDATE SET
            failed_attempts = CASE WHEN lf.failed_attempts + 1 >= $2 THEN 0 ELSE lf.failed_attempts + 1 END,
            locked_until = CASE WHEN lf.failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE lf.locked_until END,
            updated_at = now()
         RETURNING locked_until, locked_until > now() AS locked`,
        [usernameKey(username), MAX_ATTEMPTS, LOCK_MINUTES],
      );
      if (up.rows[0].locked) {
        log('warn', 'auth.account_locked', 'account locked after repeated failed logins');
        throw lockedError(up.rows[0].locked_until);
      }
      throw invalid;
    }
    if (user.locked) throw lockedError(user.locked_until);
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
        throw lockedError(up.rows[0].locked_until);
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
