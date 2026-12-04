// 端到端用例的造数与清理：全部经应用的公开接口（编码计划 8.3）。
import { APIRequestContext, Browser, BrowserContext, expect, Page, request } from '@playwright/test';
import crypto from 'node:crypto';

export const BASE_URL = (() => {
  const u = process.env.AIDH_SERVICE_WEB_URL;
  if (!u) throw new Error('AIDH_SERVICE_WEB_URL is required');
  return u.replace(/\/+$/, '');
})();

function adminPassword(): string {
  const p = process.env.AIDH_SECRET_ADMIN_INITIAL_PASSWORD;
  if (!p) throw new Error('AIDH_SECRET_ADMIN_INITIAL_PASSWORD is required to create test accounts');
  return p;
}

/** 每次运行一个编号，用于用户名、类别名与发票号码，保证只与本次运行的数据发生关系。 */
export function newRunId(): string {
  return `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

export const FINANCE_PASSWORD = 'E2e-pass-2468';

export interface TestUser {
  id: string;
  username: string;
  displayName: string;
  password: string;
}

export async function apiContext(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: BASE_URL });
}

export async function loginApi(ctx: APIRequestContext, username: string, password: string): Promise<void> {
  const r = await ctx.post('/api/auth/login', { data: { username, password } });
  expect(r.status(), `login ${username}`).toBe(200);
}

export async function adminApi(): Promise<APIRequestContext> {
  const ctx = await apiContext();
  await loginApi(ctx, 'admin', adminPassword());
  return ctx;
}

/** 管理员建财务账号 → 临时口令登录 → 改口令。返回已登录的接口上下文。 */
export async function createFinanceUser(runId: string, suffix: string, displayName: string): Promise<{ user: TestUser; api: APIRequestContext }> {
  const admin = await adminApi();
  const username = `e2e-${runId}-${suffix}`;
  const c = await admin.post('/api/admin/users', { data: { displayName, username } });
  expect(c.status()).toBe(201);
  const body = await c.json();
  await admin.dispose();
  const api = await apiContext();
  await loginApi(api, username, body.temporaryPassword);
  const ch = await api.post('/api/auth/password', { data: { currentPassword: body.temporaryPassword, newPassword: FINANCE_PASSWORD, confirmPassword: FINANCE_PASSWORD } });
  expect(ch.status()).toBe(204);
  return { user: { id: body.user.id, username, displayName, password: FINANCE_PASSWORD }, api };
}

export async function disableUsers(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const admin = await adminApi();
  for (const id of ids) await admin.post(`/api/admin/users/${id}/disable`);
  await admin.dispose();
}

export async function createLimit(api: APIRequestContext, name: string, limit: string): Promise<string> {
  const r = await api.post('/api/limits', { data: { name, limit } });
  expect(r.status(), `create limit ${name}`).toBe(201);
  return (await r.json()).limit.id;
}

export async function deleteLimitsByPrefix(api: APIRequestContext, marker: string): Promise<void> {
  const r = await api.get('/api/limits');
  if (!r.ok()) return;
  for (const l of (await r.json()).limits as { id: string; name: string }[]) {
    if (l.name.includes(marker)) await api.delete(`/api/limits/${l.id}`);
  }
}

export interface UploadSummary {
  id: string; fileName: string; status: string; replaced: boolean; totalRows: number | null; processedRows: number;
  problemRows: number | null; checkMonth: string; uploadedAt: string; uploader: { id: string; displayName: string };
  replaces: { id: string } | null; replacedBy: { id: string; fileName: string } | null; failure?: { code: string } | null;
}

export async function uploadApi(api: APIRequestContext, buf: Buffer, fileName: string, checkMonth: string, replacesUploadId?: string): Promise<UploadSummary> {
  const r = await api.post('/api/uploads', {
    multipart: {
      checkMonth,
      mode: replacesUploadId ? 'replace' : 'new',
      ...(replacesUploadId ? { replacesUploadId } : {}),
      file: { name: fileName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: buf },
    },
  });
  expect(r.status(), `upload ${fileName}`).toBe(201);
  return (await r.json()).upload;
}

export async function getUpload(api: APIRequestContext, id: string): Promise<UploadSummary> {
  const r = await api.get(`/api/uploads/${id}`);
  expect(r.status()).toBe(200);
  return (await r.json()).upload;
}

/** 等到上传处理完（已完成或无法处理）。后台队列全局串行，测试环境可能还有其他上传在排队。 */
export async function waitFinished(api: APIRequestContext, id: string, timeoutMs = 150_000): Promise<UploadSummary> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const u = await getUpload(api, id);
    if (u.status === 'completed' || u.status === 'failed') return u;
    if (Date.now() > deadline) throw new Error(`upload ${id} not finished, status=${u.status}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** 在浏览器上下文中用页面登录。 */
export async function loginUi(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

export async function loggedInPage(browser: Browser, user: TestUser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginUi(page, user.username, user.password);
  return { context, page };
}

/** 上传当天（Asia/Shanghai）所在月份 */
export function currentMonth(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);
}

/** 当月之前的某个月（用于“日期不在本月”） */
export function monthOffset(offset: number): string {
  const [y, m] = currentMonth().split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function monthLabel(m: string): string {
  return `${m.slice(0, 4)} 年 ${m.slice(5, 7)} 月`;
}

// ── 迭代 2（编码计划 S8）：搜索、问题行、标注表格与页面进度的辅助 ──

export interface UploadList { items: UploadSummary[]; total: number; page: number; pageSize: number; allTotal: number }

export async function listUploads(api: APIRequestContext, query: Record<string, string>): Promise<UploadList> {
  const r = await api.get(`/api/uploads?${new URLSearchParams(query).toString()}`);
  expect(r.status()).toBe(200);
  return r.json();
}

export interface IssueRow { rowNumber: number; cells: Record<string, string>; issues: { type: string; title: string; message: string }[] }

export async function issuesPage(api: APIRequestContext, id: string, query: Record<string, string> = {}): Promise<{ items: IssueRow[]; total: number }> {
  const r = await api.get(`/api/uploads/${id}/issues?${new URLSearchParams(query).toString()}`);
  expect(r.status()).toBe(200);
  return r.json();
}

/** 逐页取出这次上传的全部问题行 */
export async function allIssues(api: APIRequestContext, id: string): Promise<IssueRow[]> {
  const out: IssueRow[] = [];
  for (let page = 1; ; page++) {
    const p = await issuesPage(api, id, { page: String(page), pageSize: '500' });
    out.push(...p.items);
    if (out.length >= p.total || p.items.length === 0) return out;
  }
}

export async function downloadAnnotated(api: APIRequestContext, id: string): Promise<Buffer> {
  const r = await api.get(`/downloads/uploads/${id}/annotated`);
  expect(r.status()).toBe(200);
  return r.body();
}

/** 结果页“已检查 X / 共 Y 行”的两个数字；还没有时返回 null */
export async function pageProgress(page: Page): Promise<{ x: number; y: number } | null> {
  const t = await page.locator('#progress-text').textContent().catch(() => null);
  const m = /已检查\s*([\d,]+)\s*\/\s*([\d,]+)\s*行/.exec(t ?? '');
  return m ? { x: Number(m[1].replace(/,/g, '')), y: Number(m[2].replace(/,/g, '')) } : null;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
