import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { bootstrapAdmin } from '../../src/auth/bootstrap';
import { setupTestDb, TestDb } from './helpers';
import { ADMIN_PW, createFinance, login } from './session-helpers';

let db: TestDb;
let app: Express;

beforeAll(async () => {
  db = await setupTestDb();
  await bootstrapAdmin(db.pool, ADMIN_PW);
  app = createApp({ pool: db.pool });
});
afterAll(async () => { await db.cleanup(); });

describe('AC1 未登录访问被拦截', () => {
  const pages = ['/', '/history', '/uploads/00000000-0000-0000-0000-000000000000', '/limits', '/admin/users', '/change-password'];
  for (const p of pages) {
    it(`page ${p} → login`, async () => {
      const res = await request(app).get(p);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`/login?reason=required&next=${encodeURIComponent(p)}`);
    });
  }
  it('download links → login with next', async () => {
    for (const p of ['/downloads/template.xlsx', '/downloads/uploads/00000000-0000-0000-0000-000000000000/annotated']) {
      const res = await request(app).get(p);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`/login?reason=required&next=${encodeURIComponent(p)}`);
    }
  });
  it('query string kept in next', async () => {
    const res = await request(app).get('/history?month=2026-11');
    expect(res.headers.location).toBe(`/login?reason=required&next=${encodeURIComponent('/history?month=2026-11')}`);
  });
  it('APIs → 401 and no data', async () => {
    for (const p of ['/api/uploads', '/api/limits', '/api/admin/users', '/api/auth/me', '/api/uploads/replaceable']) {
      const res = await request(app).get(p);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    }
  });
  it('login page and static assets are public', async () => {
    expect((await request(app).get('/login')).status).toBe(200);
    expect((await request(app).get('/assets/style.css')).status).toBe(200);
    expect((await request(app).get('/assets/login.html')).status).toBe(404);
  });
});

describe('登录', () => {
  it('wrong password → INVALID_CREDENTIALS; unknown user same message', async () => {
    const a = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'wrong123' });
    expect(a.status).toBe(401);
    expect(a.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(a.body.error.message).toBe('用户名或密码不正确');
    const b = await request(app).post('/api/auth/login').send({ username: 'nobody', password: 'wrong123' });
    expect(b.status).toBe(401);
    expect(b.body.error.message).toBe('用户名或密码不正确');
  });
  it('empty → 400', async () => {
    const a = await request(app).post('/api/auth/login').send({ username: '', password: '' });
    expect(a.status).toBe(400);
  });
  it('admin logs in; cookie HttpOnly', async () => {
    const res = await request(app).post('/api/auth/login').send({ username: 'ADMIN', password: ADMIN_PW });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ username: 'admin', role: 'admin', mustChangePassword: false });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/rbc_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });
  it('logged in /login redirects to role home', async () => {
    const admin = await login(app, 'admin', ADMIN_PW);
    const res = await admin.get('/login');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/users');
  });
});

describe('AC2 账号建立、临时口令、权限', () => {
  it('admin creates finance; temp password must be changed first', async () => {
    const admin = await login(app, 'admin', ADMIN_PW);
    const created = await admin.post('/api/admin/users').send({ displayName: '陈静', username: 'chenjing' });
    expect(created.status).toBe(201);
    expect(created.body.user).toMatchObject({ username: 'chenjing', displayName: '陈静', role: 'finance', status: 'active', lastLoginAt: null });
    const temp = created.body.temporaryPassword as string;
    expect(temp).toHaveLength(12);

    const dup = await admin.post('/api/admin/users').send({ displayName: 'x', username: 'ChenJing' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('USERNAME_TAKEN');

    const fin = await login(app, 'chenjing', temp);
    const me = await fin.get('/api/auth/me');
    expect(me.body.user.mustChangePassword).toBe(true);
    const blocked = await fin.get('/api/limits');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const page = await fin.get('/history');
    expect(page.status).toBe(302);
    expect(page.headers.location).toBe('/change-password');

    const bad = await fin.post('/api/auth/password').send({ currentPassword: 'nope', newPassword: 'abc', confirmPassword: 'abd' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.fields).toEqual({
      currentPassword: 'CURRENT_PASSWORD_WRONG',
      newPassword: 'PASSWORD_TOO_SHORT',
      confirmPassword: 'PASSWORD_MISMATCH',
    });
    const same = await fin.post('/api/auth/password').send({ currentPassword: temp, newPassword: temp, confirmPassword: temp });
    expect(same.body.error.details.fields.newPassword).toBe('PASSWORD_SAME_AS_CURRENT');

    const ok = await fin.post('/api/auth/password').send({ currentPassword: temp, newPassword: 'newpass123', confirmPassword: 'newpass123' });
    expect(ok.status).toBe(204);
    expect((await fin.get('/api/limits')).status).toBe(200);
    expect((await fin.get('/history')).status).toBe(200);
  });

  it('validation of new account fields', async () => {
    const admin = await login(app, 'admin', ADMIN_PW);
    const r = await admin.post('/api/admin/users').send({ displayName: '', username: 'bad name!' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.fields).toEqual({ displayName: 'REQUIRED', username: 'INVALID_FORMAT' });
  });

  it('role separation: admin cannot use finance features and vice versa', async () => {
    const admin = await login(app, 'admin', ADMIN_PW);
    for (const p of ['/api/limits', '/api/uploads', '/api/uploads/replaceable']) {
      const r = await admin.get(p);
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('FORBIDDEN');
    }
    const pg = await admin.get('/history');
    expect(pg.status).toBe(302);
    expect(pg.headers.location).toBe('/admin/users');
    const dl = await admin.get('/downloads/template.xlsx');
    expect(dl.status).toBe(302);
    expect(dl.headers.location).toBe('/admin/users');

    const fin = await createFinance(app, 'finrole');
    expect((await fin.agent.get('/api/admin/users')).status).toBe(403);
    const p2 = await fin.agent.get('/admin/users');
    expect(p2.status).toBe(302);
    expect(p2.headers.location).toBe('/');
  });

  it('two finance accounts see the same pages and data', async () => {
    const a = await createFinance(app, 'same-a');
    const b = await createFinance(app, 'same-b');
    for (const p of ['/', '/history', '/limits']) {
      expect((await a.agent.get(p)).status).toBe(200);
      expect((await b.agent.get(p)).status).toBe(200);
    }
    const la = await a.agent.get('/api/limits');
    const lb = await b.agent.get('/api/limits');
    expect(la.body).toEqual(lb.body);
  });

  it('admin list shows accounts with fields', async () => {
    const admin = await login(app, 'admin', ADMIN_PW);
    const r = await admin.get('/api/admin/users');
    expect(r.status).toBe(200);
    const u = r.body.users.find((x: { username: string }) => x.username === 'chenjing');
    expect(u).toMatchObject({ displayName: '陈静', role: 'finance', status: 'active' });
    expect(u.createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(u.lastLoginAt).not.toBeNull();
    expect(r.body.users.find((x: { username: string }) => x.username === 'admin').role).toBe('admin');
    expect(JSON.stringify(r.body)).not.toMatch(/password/i);
  });
});

describe('锁定、停用、重置', () => {
  it('5 wrong passwords lock 15 minutes even with correct password; reset unlocks', async () => {
    const f = await createFinance(app, 'locky');
    for (let i = 0; i < 4; i++) {
      expect((await request(app).post('/api/auth/login').send({ username: 'locky', password: 'wrong999' })).status).toBe(401);
    }
    const fifth = await request(app).post('/api/auth/login').send({ username: 'locky', password: 'wrong999' });
    expect(fifth.status).toBe(423);
    expect(fifth.body.error.code).toBe('ACCOUNT_LOCKED');
    expect(fifth.body.error.message).toBe('连续 5 次密码错误，账号已锁定 15 分钟');
    const until = new Date(fifth.body.error.details.lockedUntil).getTime();
    expect(until - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(until - Date.now()).toBeLessThan(16 * 60_000);
    const right = await request(app).post('/api/auth/login').send({ username: 'locky', password: f.password });
    expect(right.status).toBe(423);

    // 锁定过期后可以登录（模拟时间流逝）
    await db.pool.query(`UPDATE users SET locked_until = now() - interval '1 second' WHERE username = 'locky'`);
    expect((await request(app).post('/api/auth/login').send({ username: 'locky', password: f.password })).status).toBe(200);

    // 再次锁定后，重置口令解除锁定
    for (let i = 0; i < 5; i++) await request(app).post('/api/auth/login').send({ username: 'locky', password: 'wrong999' });
    const admin = await login(app, 'admin', ADMIN_PW);
    const reset = await admin.post(`/api/admin/users/${f.id}/reset-password`);
    expect(reset.status).toBe(200);
    const temp = reset.body.temporaryPassword;
    const l = await request(app).post('/api/auth/login').send({ username: 'locky', password: temp });
    expect(l.status).toBe(200);
    expect(l.body.user.mustChangePassword).toBe(true);
    // 原口令失效、原会话失效
    expect((await request(app).post('/api/auth/login').send({ username: 'locky', password: f.password })).status).toBe(401);
    expect((await f.agent.get('/api/auth/me')).status).toBe(401);
  });

  it('disabled account cannot login; enable restores', async () => {
    const f = await createFinance(app, 'disme');
    const admin = await login(app, 'admin', ADMIN_PW);
    const d = await admin.post(`/api/admin/users/${f.id}/disable`);
    expect(d.status).toBe(200);
    expect(d.body.user.status).toBe('disabled');
    expect((await f.agent.get('/api/auth/me')).status).toBe(401);
    const r = await request(app).post('/api/auth/login').send({ username: 'disme', password: f.password });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('ACCOUNT_DISABLED');
    expect(r.body.error.message).toBe('该账号已停用，请联系管理员');
    const wrong = await request(app).post('/api/auth/login').send({ username: 'disme', password: 'wrong123' });
    expect(wrong.status).toBe(401);
    expect((await admin.post(`/api/admin/users/${f.id}/enable`)).body.user.status).toBe('active');
    expect((await request(app).post('/api/auth/login').send({ username: 'disme', password: f.password })).status).toBe(200);
  });

  it('admin account cannot be disabled/reset via page API', async () => {
    const admin = await login(app, 'admin', ADMIN_PW);
    const list = await admin.get('/api/admin/users');
    const adminId = list.body.users.find((x: { role: string }) => x.role === 'admin').id;
    const r = await admin.post(`/api/admin/users/${adminId}/disable`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('NOT_FINANCE_ACCOUNT');
    expect((await admin.post('/api/admin/users/00000000-0000-0000-0000-000000000000/disable')).status).toBe(404);
    expect((await admin.post('/api/admin/users/not-a-uuid/disable')).status).toBe(404);
  });
});

describe('会话', () => {
  it('logout invalidates session; page then asks login', async () => {
    const f = await createFinance(app, 'outy');
    const r = await f.agent.post('/api/auth/logout');
    expect(r.status).toBe(204);
    expect((await f.agent.get('/api/auth/me')).status).toBe(401);
  });
  it('idle 2 hours → expired', async () => {
    const f = await createFinance(app, 'idle');
    await db.pool.query(`UPDATE sessions SET last_seen_at = now() - interval '121 minutes' WHERE user_id = $1`, [f.id]);
    expect((await f.agent.get('/api/auth/me')).status).toBe(401);
    const p = await f.agent.get('/history');
    expect(p.headers.location).toBe(`/login?reason=expired&next=${encodeURIComponent('/history')}`);
  });
  it('absolute 12 hours → expired', async () => {
    const f = await createFinance(app, 'abs');
    await db.pool.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [f.id]);
    expect((await f.agent.get('/api/auth/me')).status).toBe(401);
  });
  it('cross-site POST rejected', async () => {
    const f = await createFinance(app, 'csrf');
    const r = await f.agent.post('/api/limits').set('Origin', 'https://evil.example').send({ name: 'x', limit: '1' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF_REJECTED');
  });
  it('same-origin browser request behind a gateway that rewrites Host is accepted', async () => {
    const f = await createFinance(app, 'gw');
    const ok = await f.agent.post('/api/limits').set('Origin', 'https://cand.example').set('Host', 'web.internal:8080')
      .set('Sec-Fetch-Site', 'same-origin').send({ name: '网关测试', limit: '1' });
    expect(ok.status).toBe(201);
    const fwd = await f.agent.post('/api/limits').set('Origin', 'https://cand.example').set('Host', 'web.internal:8080')
      .set('X-Forwarded-Host', 'cand.example').send({ name: '网关测试2', limit: '1' });
    expect(fwd.status).toBe(201);
    const cross = await f.agent.post('/api/limits').set('Origin', 'https://evil.example').set('Sec-Fetch-Site', 'cross-site').send({ name: 'x', limit: '1' });
    expect(cross.status).toBe(403);
  });
  it('secure cookie behind https proxy', async () => {
    const res = await request(app).post('/api/auth/login').set('X-Forwarded-Proto', 'https').send({ username: 'admin', password: ADMIN_PW });
    expect(String(res.headers['set-cookie'])).toMatch(/Secure/);
  });
});

describe('bootstrap admin', () => {
  it('does not overwrite existing admin password', async () => {
    await bootstrapAdmin(db.pool, 'another123');
    expect((await request(app).post('/api/auth/login').send({ username: 'admin', password: ADMIN_PW })).status).toBe(200);
  });
});

// ── 迭代 2：登录不暴露用户名是否存在（编码计划 13.2 T-A1～T-A5；AC-6～AC-9）──
const post = (username: string, password: string) => request(app).post('/api/auth/login').send({ username, password });
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

describe('T-A1 不存在的用户名与密码错：状态码与返回体相同（AC-6）', () => {
  it('401 with byte-identical body', async () => {
    await createFinance(app, 'enum-a1');
    const wrong = await post('enum-a1', 'wrong-pass-1');
    const ghost = await post('enum-ghost-a1', 'wrong-pass-1');
    expect(ghost.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(ghost.text).toBe(wrong.text);
    expect(JSON.parse(ghost.text)).toEqual({ error: { code: 'INVALID_CREDENTIALS', message: '用户名或密码不正确' } });
  });
});

describe('T-A2 两种失败的平均响应时间相差不超过 10%（AC-7）', () => {
  it('alternating 20 + 20 attempts after warm-up', async () => {
    const real: string[] = [];
    for (let i = 0; i < 6; i++) { await createFinance(app, `enum-t${i}`); real.push(`enum-t${i}`); }
    const time = async (u: string) => {
      const s = process.hrtime.bigint();
      const r = await post(u, 'wrong-pass-9');
      const ms = Number(process.hrtime.bigint() - s) / 1e6;
      expect(r.status).toBe(401);
      return ms;
    };
    // 预热（不计入）
    await time(real[5]); await time('enum-ghost-warm'); await time(real[5]); await time('enum-ghost-warm');
    const a: number[] = []; const b: number[] = [];
    for (let i = 0; i < 20; i++) {
      const k = Math.floor(i / 4); // 每个用户名 4 次后换新的，不触发锁定
      b.push(await time(`enum-ghost-t${k}`));
      a.push(await time(real[k]));
    }
    const avg = (xs: number[]) => xs.reduce((x, y) => x + y, 0) / xs.length;
    const ma = avg(a); const mb = avg(b);
    expect(Math.abs(ma - mb), `real ${ma.toFixed(1)}ms vs unknown ${mb.toFixed(1)}ms`).toBeLessThanOrEqual(0.1 * Math.max(ma, mb));
  }, 120000);
});

describe('T-A3 不存在的用户名连续 5 次失败后锁定，提示与真实账号相同（AC-8）', () => {
  it('423 on 5th and after (any password), same body shape; unlock after expiry; no plaintext stored', async () => {
    await createFinance(app, 'enum-real3');
    for (let i = 0; i < 4; i++) expect((await post('enum-real3', 'wrong-pass-3')).status).toBe(401);
    const realLock = await post('enum-real3', 'wrong-pass-3');
    expect(realLock.status).toBe(423);

    const names = ['GhostX3', 'ghostx3', 'GHOSTX3', 'ghostX3', 'gHostx3'];
    for (let i = 0; i < 4; i++) {
      const r = await post(names[i], 'wrong-pass-3');
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: { code: 'INVALID_CREDENTIALS', message: '用户名或密码不正确' } });
    }
    const ghostLock = await post(names[4], 'wrong-pass-3');
    expect(ghostLock.status).toBe(423);
    const strip = (b: { error: { details: { lockedUntil: string } } }) => ({ ...b, error: { ...b.error, details: { lockedUntil: 'X' } } });
    expect(strip(ghostLock.body)).toEqual(strip(realLock.body));
    expect(Object.keys(ghostLock.body.error.details)).toEqual(['lockedUntil']);
    expect(ghostLock.body.error.details.lockedUntil).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const until = new Date(ghostLock.body.error.details.lockedUntil).getTime();
    expect(until - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(until - Date.now()).toBeLessThan(16 * 60_000);
    const again = await post('ghostx3', 'any-other-pass');
    expect(again.status).toBe(423);
    expect(again.body.error.message).toBe('连续 5 次密码错误，账号已锁定 15 分钟');

    const rows = (await db.pool.query('SELECT * FROM login_failures')).rows;
    expect(JSON.stringify(rows).toLowerCase()).not.toContain('ghostx3');
    expect(rows.some((r: { username_hash: string }) => r.username_hash === sha('ghostx3'))).toBe(true);

    // 锁定过期后从 0 计（模拟时间流逝）
    await db.pool.query(`UPDATE login_failures SET locked_until = now() - interval '1 second' WHERE username_hash = $1`, [sha('ghostx3')]);
    const after = await post('GhostX3', 'wrong-pass-3');
    expect(after.status).toBe(401);
    for (let i = 0; i < 3; i++) expect((await post('ghostx3', 'wrong-pass-3')).status).toBe(401);
    expect((await post('ghostx3', 'wrong-pass-3')).status).toBe(423);
  }, 60000);
});

describe('T-A4 先被试过的用户名再建账号：不继承失败次数（A-9）', () => {
  it('admin creates the name; temp password works; failure count is not inherited', async () => {
    for (let i = 0; i < 3; i++) expect((await post('ghost-a4', 'wrong-pass-4')).status).toBe(401);
    expect((await db.pool.query('SELECT failed_attempts FROM login_failures WHERE username_hash = $1', [sha('ghost-a4')])).rows[0].failed_attempts).toBe(3);
    const admin = await login(app, 'admin', ADMIN_PW);
    const c = await admin.post('/api/admin/users').send({ displayName: '新同事', username: 'Ghost-A4' });
    expect(c.status).toBe(201);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM login_failures WHERE username_hash = $1', [sha('ghost-a4')])).rows[0].n).toBe(0);
    expect((await post('ghost-a4', 'wrong-pass-4')).status).toBe(401);
    expect((await post('ghost-a4', c.body.temporaryPassword)).status).toBe(200);
  });
});

describe('T-A5 原有登录行为不变（AC-9）', () => {
  it('correct login works; disabled account: wrong password 401 then 423 at 5th; correct password 403', async () => {
    const f = await createFinance(app, 'enum-dis5');
    expect((await post('enum-dis5', f.password)).status).toBe(200);
    const admin = await login(app, 'admin', ADMIN_PW);
    await admin.post(`/api/admin/users/${f.id}/disable`);
    expect((await post('enum-dis5', f.password)).status).toBe(403);
    for (let i = 0; i < 4; i++) expect((await post('enum-dis5', 'wrong-pass-5')).status).toBe(401);
    expect((await post('enum-dis5', 'wrong-pass-5')).status).toBe(423);
  });
});
