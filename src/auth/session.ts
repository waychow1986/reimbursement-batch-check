import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { Pool, PoolClient } from 'pg';
import { HttpError } from '../errors';

export const COOKIE = 'rbc_session';
export const IDLE_MINUTES = 120; // D6：空闲 2 小时
export const ABSOLUTE_HOURS = 12; // D6：最长 12 小时

export type Role = 'admin' | 'finance';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  mustChangePassword: boolean;
}

export interface AuthInfo {
  user: AuthUser;
  tokenHash: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthInfo;
    authExpired?: boolean;
  }
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createSession(db: Pool | PoolClient, userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions(token_hash, user_id, created_at, last_seen_at, expires_at)
     VALUES ($1, $2, now(), now(), now() + make_interval(hours => $3))`,
    [hashToken(token), userId, ABSOLUTE_HOURS],
  );
  return token;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', secure: req.secure });
}

export function clearSessionCookie(req: Request, res: Response): void {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', path: '/', secure: req.secure });
}

export async function deleteUserSessions(db: Pool | PoolClient, userId: string, exceptTokenHash?: string): Promise<void> {
  if (exceptTokenHash) await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, exceptTokenHash]);
  else await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

/** 读取 Cookie 并校验会话：空闲 2 小时或建立满 12 小时失效，停用账号的会话无效。 */
export function sessionLoader(pool: Pool) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const token = req.cookies?.[COOKIE];
    if (typeof token !== 'string' || token === '') return next();
    const th = hashToken(token);
    const r = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.role, u.must_change_password,
              s.last_seen_at < now() - interval '1 minute' AS stale
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now()
          AND s.last_seen_at > now() - make_interval(mins => $2)
          AND u.status = 'active'`,
      [th, IDLE_MINUTES],
    );
    if (r.rowCount === 0) {
      req.authExpired = true;
      return next();
    }
    const row = r.rows[0];
    if (row.stale) await pool.query('UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1', [th]);
    req.auth = {
      tokenHash: th,
      user: { id: row.id, username: row.username, displayName: row.display_name, role: row.role, mustChangePassword: row.must_change_password },
    };
    next();
  };
}

/** /api/** 的非 GET 请求带 Origin 且与本站不同 → 403（编码计划 5.1）。 */
export function csrfGuard(req: Request, _res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const rejected = new HttpError(403, 'CSRF_REJECTED', '请求来源不被允许');
  // 浏览器自带、网页无法伪造的来源判断；经 HTTPS 网关转发时 Host 可能被改写，优先用它
  const site = req.get('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none' ? next() : next(rejected);
  const origin = req.get('origin');
  if (origin) {
    let host: string | null = null;
    try { host = new URL(origin).host; } catch { host = null; }
    const allowed = [req.get('host'), req.get('x-forwarded-host')?.split(',')[0].trim()].filter(Boolean);
    if (!host || !allowed.includes(host)) return next(rejected);
  }
  next();
}

const PW_CHANGE_ALLOWED = new Set(['/api/auth/me', '/api/auth/password', '/api/auth/logout']);

/** 接口闸门：未登录 401；临时口令未修改 403；角色不符 403。 */
export function apiGate(role?: Role) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(new HttpError(401, 'UNAUTHENTICATED', '请先登录'));
    const full = req.baseUrl + req.path;
    if (req.auth.user.mustChangePassword && !PW_CHANGE_ALLOWED.has(full)) {
      return next(new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', '请先修改密码'));
    }
    if (role && req.auth.user.role !== role) return next(new HttpError(403, 'FORBIDDEN', '没有权限使用该功能'));
    next();
  };
}

export function roleHome(role: Role): string {
  return role === 'admin' ? '/admin/users' : '/';
}

/** 页面与下载闸门：未登录 302 到登录页（带 next 与原因），临时口令 302 到改口令页，角色不符跳角色首页。 */
export function pageGate(role?: Role, opts: { allowPasswordChange?: boolean } = {}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      const reason = req.authExpired ? 'expired' : 'required';
      res.redirect(302, `/login?reason=${reason}&next=${encodeURIComponent(req.originalUrl)}`);
      return;
    }
    if (req.auth.user.mustChangePassword && !opts.allowPasswordChange) {
      res.redirect(302, '/change-password');
      return;
    }
    if (role && req.auth.user.role !== role) {
      res.redirect(302, roleHome(req.auth.user.role));
      return;
    }
    res.set('Cache-Control', 'no-store');
    next();
  };
}
