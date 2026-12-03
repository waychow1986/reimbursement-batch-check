// AC1、AC2：登录拦截、账号建立、临时密码、权限一致、停用、锁定、退出。
import { expect, test } from '@playwright/test';
import { createFinanceUser, disableUsers, loginUi, newRunId, TestUser } from '../helpers/api';

const runId = newRunId();
const created: string[] = [];
let fin: TestUser;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'auth', `端到端财务-${runId}`);
  fin = f.user;
  created.push(fin.id);
  await f.api.dispose();
});
test.afterAll(async () => { await disableUsers(created); });

test('AC1 未登录打开页面或下载链接都要求先登录，登录后回到原页面', async ({ page }) => {
  for (const p of ['/history', '/limits', '/uploads/00000000-0000-0000-0000-000000000000', '/']) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/login\?reason=required/);
    await expect(page.getByRole('alert')).toContainText('请先登录');
    await expect(page.getByRole('table')).toHaveCount(0);
  }
  await page.goto('/history?status=completed');
  await page.getByLabel('用户名').fill(fin.username);
  await page.getByLabel('密码').fill(fin.password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page).toHaveURL(/\/history\?status=completed$/);
  await expect(page.getByRole('heading', { name: '上传记录' })).toBeVisible();
});

test('AC1 未登录打开下载链接：先登录，登录后直接开始下载', async ({ page }) => {
  const resp = await page.goto('/downloads/template.xlsx');
  expect(resp?.url()).toMatch(/\/login\?reason=required&next=%2Fdownloads%2Ftemplate\.xlsx/);
  await page.getByLabel('用户名').fill(fin.username);
  await page.getByLabel('密码').fill(fin.password);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '登录' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('报销明细模板.xlsx');
});

test('AC1 退出后再打开页面要求重新登录', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.getByRole('button', { name: '退出' }).click();
  await expect(page.getByRole('alert')).toContainText('您已安全退出');
  await page.goto('/history');
  await expect(page).toHaveURL(/\/login\?reason=required/);
});

test('AC2 管理员建账号，财务用临时密码登录、改密后使用全部功能；两名财务能做的事相同；管理员看不到财务数据', async ({ browser }) => {
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  await loginUi(admin, 'admin', process.env.AIDH_SECRET_ADMIN_INITIAL_PASSWORD!);
  await expect(admin).toHaveURL(/\/admin\/users$/);
  const nav = admin.getByRole('navigation', { name: '主导航' });
  await expect(nav.getByRole('link')).toHaveText(['账号管理']);

  const temps: { username: string; temp: string }[] = [];
  for (const s of ['a', 'b']) {
    const username = `e2e-${runId}-ui${s}`;
    await admin.getByRole('button', { name: '新建财务账号' }).click();
    const dlg = admin.getByRole('dialog', { name: '新建财务账号' });
    await dlg.getByLabel('姓名').fill(`界面建号${s}-${runId}`);
    await dlg.getByLabel('用户名').fill(username);
    await dlg.getByRole('button', { name: '建立' }).click();
    const notice = admin.getByRole('status').filter({ hasText: '临时密码' });
    await expect(notice).toContainText(username);
    await expect(notice).toContainText('只显示这一次');
    const temp = (await notice.locator('code').textContent())!.trim();
    temps.push({ username, temp });
  }
  const list = await (await admin.request.get('/api/admin/users')).json();
  for (const t of temps) created.push(list.users.find((u: { username: string }) => u.username === t.username).id);

  // 管理员看不到上传记录、上限
  await admin.goto('/history');
  await expect(admin).toHaveURL(/\/admin\/users$/);
  expect((await admin.request.get('/api/uploads')).status()).toBe(403);
  await adminCtx.close();

  for (const t of temps) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await loginUi(page, t.username, t.temp);
    await expect(page).toHaveURL(/\/change-password$/);
    await expect(page.getByText('请先修改密码再继续使用')).toBeVisible();
    await page.getByLabel('当前密码').fill(t.temp);
    await page.getByLabel('新密码', { exact: true }).fill('short');
    await page.getByLabel('确认新密码').fill('short');
    await page.getByRole('button', { name: '保存' }).click();
    await expect(page.getByText('新密码不足 8 位')).toBeVisible();
    await page.getByLabel('新密码', { exact: true }).fill('Newpass-123');
    await page.getByLabel('确认新密码').fill('Newpass-123');
    await page.getByRole('button', { name: '保存' }).click();
    await expect(page.getByText('密码已修改')).toBeVisible();

    await page.goto('/');
    const nav2 = page.getByRole('navigation', { name: '主导航' });
    await expect(nav2.getByRole('link')).toHaveText(['上传核对', '上传记录', '类别上限']);
    await expect(page.getByRole('button', { name: '开始核对' })).toBeVisible();
    await expect(page.getByRole('link', { name: '下载模板' })).toBeVisible();
    await page.goto('/history');
    await expect(page.getByRole('heading', { name: '上传记录' })).toBeVisible();
    await page.goto('/limits');
    await expect(page.getByRole('heading', { name: '类别上限' })).toBeVisible();
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/$/);
    await ctx.close();
  }
});

test('AC2 停用后不能登录；连续 5 次密码错误锁定', async ({ page }) => {
  const f = await createFinanceUser(runId, 'lock', `锁定测试-${runId}`);
  created.push(f.user.id);
  await f.api.dispose();
  await page.goto('/login');
  for (let i = 0; i < 5; i++) {
    await page.getByLabel('用户名').fill(f.user.username);
    await page.getByLabel('密码').fill('wrong-pass-0');
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/auth/login')),
      page.getByRole('button', { name: '登录' }).click(),
    ]);
    await expect(page.getByRole('alert')).toContainText(i < 4 ? '用户名或密码不正确' : '连续 5 次密码错误，账号已锁定 15 分钟');
  }
  await page.getByLabel('用户名').fill(f.user.username);
  await page.getByLabel('密码').fill(f.user.password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByRole('alert')).toContainText('已锁定');

  const g = await createFinanceUser(runId, 'dis', `停用测试-${runId}`);
  created.push(g.user.id);
  await g.api.dispose();
  await disableUsers([g.user.id]);
  await page.getByLabel('用户名').fill(g.user.username);
  await page.getByLabel('密码').fill(g.user.password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByRole('alert')).toContainText('该账号已停用，请联系管理员');
});

// 表驱动：每一项都是经 URL 解析、规范化后会落到外站（或以 // 、\\ 开头）的 next 写法，登录后都必须回到本站首页。
const BAD_NEXT: Array<[string, string]> = [
  ['点路径段 /.//', '/.//evil.example'],
  ['上级路径段 /..//', '/..//evil.example'],
  ['先进后退 /a/..//', '/a/..//evil.example'],
  ['编码的点 /%2e//', '/%2e//evil.example'],
  ['编码的上级 /%2e%2e//', '/%2e%2e//evil.example'],
  ['next 中保留 %2e 原样', '/%252e//evil.example'],
  ['next 中保留 %2e%2e 原样', '/a/%252e%252e//evil.example'],
  ['点路径段加反斜杠 /./\\', '/.%2F%5Cevil.example'],
  ['点路径段加反斜杠 /.\\/', '/.%5C/evil.example'],
  ['制表符 /\\t/', '/%09/evil.example'],
  ['换行 /\\n/', '/%0A/evil.example'],
  ['回车换行 /\\r\\n/', '/%0D%0A/evil.example'],
  ['制表符加反斜杠', '/%09%5Cevil.example'],
  ['协议相对 //', '//evil.example'],
  ['反斜杠 /\\', '/%5Cevil.example'],
  ['绝对地址', 'https://evil.example/'],
];

test('AC1 登录页 next 只接受本站地址：点路径段、制表符、换行、//、反斜杠、绝对地址等外站写法登录后回到首页', async ({ page }) => {
  const base = new URL(process.env.AIDH_SERVICE_WEB_URL as string);
  // 一旦跳到外站，用本地应答拦下，不发真实外网请求；用例断言最终仍在本站首页。
  await page.route((u) => u.origin !== base.origin, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>external</h1>' }));
  for (const [name, n] of BAD_NEXT) {
    await page.context().clearCookies();
    await page.goto(`/login?next=${n}`);
    await page.getByLabel('用户名').fill(fin.username);
    await page.getByLabel('密码').fill(fin.password);
    await page.getByRole('button', { name: '登录' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    const now = new URL(page.url());
    expect(now.origin, `${name}: next=${n}`).toBe(base.origin);
    expect(now.pathname, `${name}: next=${n}`).toBe('/');
  }
});

test('AC1 登录页 next 为本站路径时照常回到该页（含查询与锚点）', async ({ page }) => {
  for (const [n, want] of [['/history%3Fstatus%3Dcompleted', '/history?status=completed'], ['/limits', '/limits'], ['/./history', '/history']]) {
    await page.context().clearCookies();
    await page.goto(`/login?next=${n}`);
    await page.getByLabel('用户名').fill(fin.username);
    await page.getByLabel('密码').fill(fin.password);
    await page.getByRole('button', { name: '登录' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    const now = new URL(page.url());
    expect(now.pathname + now.search, `next=${n}`).toBe(want);
  }
});
