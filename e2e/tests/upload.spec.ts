// AC4、AC5、AC6、AC14（全部通过）、AC18：上传接收、后台处理、进度、无法处理。
import { expect, test } from '@playwright/test';
import {
  createFinanceUser, createLimit, currentMonth, deleteLimitsByPrefix, disableUsers, getUpload, loggedInPage, loginUi, monthLabel,
  newRunId, TestUser, uploadApi, waitFinished,
} from '../helpers/api';
import { dateIn, makeXlsx, row } from '../helpers/xlsx';
import type { APIRequestContext } from '@playwright/test';

const runId = newRunId();
const CAT = `交通费-${runId}`;
let fin: TestUser;
let api: APIRequestContext;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'up', `上传-${runId}`);
  fin = f.user; api = f.api;
  await createLimit(api, CAT, '300');
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await disableUsers([fin.id]);
});

const month = currentMonth();
const rowsOk = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => row({ 部门: '市场部', 报销人: `员工${i % 50}`, 报销日期: dateIn(month, 1 + (i % 28)), 类别: CAT, 发票号码: `${runId}${tag}${i}`, 金额: 20 + (i % 200), 事由: '' }));

test('AC4 核对月份默认本月；上传后显示已接收，并出现在上传记录中（显示核对月份）', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  const sel = page.getByRole('combobox', { name: '核对月份' });
  await expect(sel).toHaveValue(month);
  await expect(sel.locator('option:checked')).toHaveText(monthLabel(month));
  const prev = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 1)).toISOString().slice(0, 7);
  await sel.selectOption(prev);
  const fileName = `AC4-${runId}.xlsx`;
  await page.getByLabel('表格文件').setInputFiles({ name: fileName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await makeXlsx(rowsOk(3, 'a')) });
  await page.getByRole('button', { name: '开始核对' }).click();
  const st = page.getByRole('status').filter({ hasText: '已接收' });
  await expect(st).toContainText(fileName);
  await expect(st).toContainText(monthLabel(prev));
  await expect(st).toContainText('可以离开本页');
  await expect(st).toContainText(/共 3 行|正在读取行数/);
  await expect(page.getByRole('table', { name: '最近上传' })).toContainText(fileName);
  await page.getByRole('link', { name: '上传记录' }).first().click();
  const tr = page.getByRole('table', { name: '上传记录' }).getByRole('row').filter({ hasText: fileName });
  await expect(tr).toContainText(prev);
  await expect(tr).toContainText(fin.displayName);
});

test('FR-016 选的文件不是 .xlsx 时当场提示，不能开始核对', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.getByLabel('表格文件').setInputFiles({ name: '行政部报销.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(page.getByRole('alert').filter({ hasText: '不是 Excel 表格' })).toContainText('「行政部报销.pdf」不是 Excel 表格');
  await expect(page.getByRole('button', { name: '开始核对' })).toBeDisabled();
});

test('AC5、AC6 5000 行：关闭浏览器后回来仍在处理或已完成；处理中显示进度，排队显示前面几份，完成后显示已完成', async ({ browser }) => {
  const fileName = `AC5-5000行-${runId}.xlsx`;
  const s1 = await loggedInPage(browser, fin);
  await s1.page.getByLabel('表格文件').setInputFiles({ name: fileName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await makeXlsx(rowsOk(5000, 'big')) });
  await s1.page.getByRole('button', { name: '开始核对' }).click();
  await expect(s1.page.getByRole('status').filter({ hasText: '已接收' })).toContainText(fileName);
  const href = await s1.page.getByRole('link', { name: '查看处理进度' }).getAttribute('href');
  const id = href!.split('/').pop()!;
  // 紧接着再上传一份，应当排在后面
  const second = await uploadApi(api, await makeXlsx(rowsOk(2, 'q')), `AC6-排队-${runId}.xlsx`, month);
  await s1.context.close(); // 关闭浏览器

  const s2 = await loggedInPage(browser, fin);
  await s2.page.goto('/history');
  const tr = s2.page.getByRole('table', { name: '上传记录' }).getByRole('row').filter({ hasText: fileName });
  await expect(tr).toBeVisible();
  await expect(tr).toContainText(/排队中|处理中|已完成/);

  await s2.page.goto(`/uploads/${second.id}`);
  const st2 = (await getUpload(api, second.id)).status;
  if (st2 === 'queued') {
    await expect(s2.page.locator('[data-status="queued"]').first()).toBeVisible();
    await expect(s2.page.getByText(/前面还有 \d+ 份表格在检查/)).toBeVisible();
  }

  await s2.page.goto(`/uploads/${id}`);
  const u = await getUpload(api, id);
  if (u.status !== 'completed') {
    const bar = s2.page.getByRole('progressbar', { name: '处理进度' });
    await expect(bar).toBeVisible({ timeout: 60_000 });
    await expect(bar).toHaveAttribute('aria-valuemax', '5000', { timeout: 60_000 });
    await expect(s2.page.getByText(/已检查 [\d,]+ \/ 5,000 行/)).toBeVisible();
    await expect(s2.page.locator('[data-status="processing"]').first()).toBeVisible();
  }
  await expect(s2.page.locator('[data-status="completed"]').first()).toBeVisible({ timeout: 150_000 });
  await expect(s2.page.getByRole('status').filter({ hasText: '全部通过' })).toContainText('5,000 行均未发现问题');
  const done = await getUpload(api, id);
  expect(done).toMatchObject({ status: 'completed', totalRows: 5000, processedRows: 5000, problemRows: 0 });
  await s2.context.close();
  await waitFinished(api, second.id);
});

test('AC18 文件不可读 / 缺少列：显示无法处理及原因，没有“全部通过”，也没有下载', async ({ page }) => {
  const a = await uploadApi(api, Buffer.from('%PDF-1.4 这是改了扩展名的 PDF'), `AC18-不可读-${runId}.xlsx`, month);
  const b = await uploadApi(api, await makeXlsx(rowsOk(2, 'mc'), ['部门', '报销人', '报销日期', '类别', '票据号', '金额', '事由']), `AC18-缺列-${runId}.xlsx`, month);
  await waitFinished(api, a.id);
  await waitFinished(api, b.id);
  await loginUi(page, fin.username, fin.password);

  await page.goto(`/uploads/${a.id}`);
  await expect(page.locator('[data-status="failed"]').first()).toHaveText('无法处理');
  await expect(page.getByRole('alert')).toContainText('文件不是可读的 Excel 表格');
  await expect(page.getByText('全部通过')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '下载标注表格' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '重新上传' })).toBeVisible();

  await page.goto(`/uploads/${b.id}`);
  await expect(page.getByRole('alert')).toContainText('缺少模板中的列「发票号码」');
  await expect(page.getByText('表格第一行的列标题为：部门、报销人、报销日期、类别、票据号、金额、事由')).toBeVisible();
  await expect(page.getByText('模板要求的列：部门、报销人、报销日期、类别、发票号码、金额、事由')).toBeVisible();
  await expect(page.getByText('全部通过')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '下载标注表格' })).toHaveCount(0);
  expect((await page.request.get(`/downloads/uploads/${b.id}/annotated`)).status()).toBe(409);

  await page.goto(`/history?status=failed`);
  const tr = page.getByRole('table', { name: '上传记录' }).getByRole('row').filter({ hasText: `AC18-缺列-${runId}.xlsx` });
  await expect(tr).toContainText('无法处理');
  await expect(tr).toContainText('缺少列：发票号码');
});
