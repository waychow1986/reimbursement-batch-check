// AC-6～AC-10、LF-009：登录不暴露用户名是否存在（编码计划 13.3）。
import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { adminApi, apiContext, createFinanceUser, disableUsers, newRunId, TestUser } from '../helpers/api';

const runId = newRunId();
const created: string[] = [];
let ctx: APIRequestContext;

test.beforeAll(async () => { ctx = await apiContext(); });
test.afterAll(async () => {
  await ctx.dispose();
  await disableUsers(created);
});

async function newUser(suffix: string): Promise<TestUser> {
  const f = await createFinanceUser(runId, suffix, `登录-${suffix}-${runId}`);
  await f.api.dispose();
  created.push(f.user.id);
  return f.user;
}
async function attempt(username: string, password: string) {
  const t0 = performance.now();
  const r = await ctx.post('/api/auth/login', { data: { username, password } });
  const ms = performance.now() - t0;
  return { status: r.status(), text: await r.text(), ms };
}
const ghost = (s: string) => `e2e-${runId}-ghost-${s}`;
const INVALID = '{"error":{"code":"INVALID_CREDENTIALS","message":"用户名或密码不正确"}}';

test('AC-6/LF-009 不存在的用户名与密码错：页面提示、状态码与返回内容相同', async ({ page }) => {
  const u = await newUser('a6');
  const wrong = await attempt(u.username, 'Wrong-pass-1');
  const none = await attempt(ghost('a6'), 'Wrong-pass-1');
  expect(wrong.status).toBe(401);
  expect(none.status).toBe(401);
  expect(none.text).toBe(wrong.text);
  expect(JSON.parse(none.text)).toEqual(JSON.parse(INVALID));

  const shown: string[] = [];
  for (const name of [u.username, ghost('a6p')]) {
    await page.goto('/login');
    await page.getByLabel('用户名').fill(name);
    await page.getByLabel('密码').fill('Wrong-pass-2');
    await page.getByRole('button', { name: '登录' }).click();
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    shown.push((await alert.textContent())!.trim());
  }
  expect(shown[0]).toContain('用户名或密码不正确');
  expect(shown[1]).toBe(shown[0]);
});

test('AC-7 两种失败各 20 次，平均响应时间相差不超过较慢一组的 10%', async () => {
  const real: TestUser[] = [];
  for (let i = 0; i < 6; i++) real.push(await newUser(`t${i}`));
  // 预热（不计入）
  for (let i = 0; i < 2; i++) { await attempt(real[5].username, 'Wrong-pass-9'); await attempt(ghost('warm'), 'Wrong-pass-9'); }
  const a: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < 20; i++) {
    const k = Math.floor(i / 4); // 每个用户名 4 次后换新的，不触发锁定
    const x = await attempt(ghost(`t${k}`), 'Wrong-pass-9');
    const y = await attempt(real[k].username, 'Wrong-pass-9');
    expect(x.status).toBe(401);
    expect(y.status).toBe(401);
    b.push(x.ms); a.push(y.ms);
  }
  const avg = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
  const ma = avg(a), mb = avg(b);
  console.log(`AC-7 平均响应时间：存在的用户名+错误密码 ${ma.toFixed(1)} ms；不存在的用户名 ${mb.toFixed(1)} ms`);
  expect(Math.abs(ma - mb)).toBeLessThanOrEqual(0.1 * Math.max(ma, mb));
});

test('AC-8 不存在的用户名连续 5 次失败后显示与真实账号相同的锁定提示，15 分钟内再试仍锁定', async ({ page }) => {
  const u = await newUser('a8');
  for (let i = 0; i < 4; i++) expect((await attempt(u.username, 'Wrong-pass-3')).status).toBe(401);
  const realLock = await attempt(u.username, 'Wrong-pass-3');
  const g = ghost('a8');
  for (let i = 0; i < 4; i++) expect((await attempt(g, 'Wrong-pass-3')).text).toBe(INVALID);
  const ghostLock = await attempt(g.toUpperCase(), 'Wrong-pass-3');
  expect(realLock.status).toBe(423);
  expect(ghostLock.status).toBe(423);
  const norm = (t: string) => { const j = JSON.parse(t); j.error.details.lockedUntil = 'X'; return j; };
  expect(norm(ghostLock.text)).toEqual(norm(realLock.text));
  expect(norm(ghostLock.text)).toEqual({ error: { code: 'ACCOUNT_LOCKED', message: '连续 5 次密码错误，账号已锁定 15 分钟', details: { lockedUntil: 'X' } } });
  const until = new Date(JSON.parse(ghostLock.text).error.details.lockedUntil).getTime() - Date.now();
  expect(until).toBeGreaterThan(14 * 60_000);
  expect(until).toBeLessThan(16 * 60_000);
  expect((await attempt(g, 'Another-pass-7')).status).toBe(423);

  const shown: string[] = [];
  for (const name of [u.username, g]) {
    await page.goto('/login');
    await page.getByLabel('用户名').fill(name);
    await page.getByLabel('密码').fill('Wrong-pass-4');
    await page.getByRole('button', { name: '登录' }).click();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('连续 5 次密码错误，账号已锁定 15 分钟');
    shown.push((await alert.textContent())!.trim());
  }
  expect(shown[1]).toBe(shown[0]);
});

test('AC-9/AC-10 原有登录行为不变：正确登录、真实账号锁定、停用账号；记录正确登录 20 次平均时间', async () => {
  const u = await newUser('a9');
  const ok: number[] = [];
  for (let i = 0; i < 22; i++) {
    const r = await attempt(u.username, u.password);
    expect(r.status).toBe(200);
    if (i >= 2) ok.push(r.ms);
  }
  console.log(`AC-10 正确登录 20 次平均响应时间：${(ok.reduce((s, v) => s + v, 0) / ok.length).toFixed(1)} ms`);

  const d = await newUser('a9d');
  const admin = await adminApi();
  expect((await admin.post(`/api/admin/users/${d.id}/disable`)).status()).toBe(200);
  await admin.dispose();
  const right = await attempt(d.username, d.password);
  expect(right.status).toBe(403);
  expect(JSON.parse(right.text).error.message).toBe('该账号已停用，请联系管理员');
  expect((await attempt(d.username, 'Wrong-pass-5')).text).toBe(INVALID);

  for (let i = 0; i < 4; i++) expect((await attempt(u.username, 'Wrong-pass-6')).status).toBe(401);
  expect((await attempt(u.username, 'Wrong-pass-6')).status).toBe(423);
  expect((await attempt(u.username, u.password)).status).toBe(423);
});
