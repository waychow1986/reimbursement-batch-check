// AC17：上传记录列表字段、筛选，打开旧记录回看并再次下载标注表格。
import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { createFinanceUser, createLimit, currentMonth, deleteLimitsByPrefix, disableUsers, loginUi, monthOffset, newRunId, TestUser, uploadApi, waitFinished } from '../helpers/api';
import { dateIn, makeXlsx, row } from '../helpers/xlsx';

const runId = newRunId();
const CAT = `通讯费-${runId}`;
let fin: TestUser;
let other: TestUser;
let api: APIRequestContext;
let api2: APIRequestContext;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'his', `记录甲-${runId}`);
  fin = f.user; api = f.api;
  const g = await createFinanceUser(runId, 'his2', `记录乙-${runId}`);
  other = g.user; api2 = g.api;
  await createLimit(api, CAT, '200');
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await api2.dispose();
  await disableUsers([fin.id, other.id]);
});

test('AC17 列表显示文件名、上传人、上传时间、核对月份、状态与问题行数；可筛选；打开旧记录回看并再次下载', async ({ page }) => {
  const prev = monthOffset(-1);
  const now = currentMonth();
  const r = (m: string, n: number, inv: string) => row({ 部门: '行政部', 报销人: '赵琳', 报销日期: dateIn(m, 2), 类别: CAT, 发票号码: inv, 金额: n, 事由: '' });
  const a = await uploadApi(api2, await makeXlsx([r(prev, 50, `${runId}-1`), r(prev, 500, `${runId}-2`)]), `记录-上月-${runId}.xlsx`, prev);
  const b = await uploadApi(api, await makeXlsx([r(now, 50, `${runId}-3`)]), `记录-本月-${runId}.xlsx`, now);
  await waitFinished(api, a.id);
  await waitFinished(api, b.id);

  await loginUi(page, fin.username, fin.password);
  await page.goto('/history');
  const table = page.getByRole('table', { name: '上传记录' });
  await expect(table.getByRole('columnheader')).toHaveText(['文件名', '上传人', '上传时间', '核对月份', '总行数', '处理状态', '问题行数', '操作']);
  const ra = table.getByRole('row').filter({ hasText: `记录-上月-${runId}.xlsx` });
  await expect(ra.getByRole('cell')).toHaveText([
    `记录-上月-${runId}.xlsx`, other.displayName, /^\d{4}-\d\d-\d\d \d\d:\d\d$/, prev, '2', '已完成', '1', '查看结果 · 下载标注表格',
  ]);
  const rb = table.getByRole('row').filter({ hasText: `记录-本月-${runId}.xlsx` });
  await expect(rb).toContainText('全部通过');

  // 按上传人筛选
  await page.getByRole('combobox', { name: '上传人' }).selectOption({ label: other.displayName });
  await expect(table.getByRole('row').filter({ hasText: `记录-上月-${runId}.xlsx` })).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: `记录-本月-${runId}.xlsx` })).toHaveCount(0);
  // 叠加月份筛选（不匹配）→ 无结果提示
  await page.getByRole('combobox', { name: '核对月份' }).selectOption(now);
  await expect(page.getByText('没有符合筛选条件的上传记录')).toBeVisible();
  await page.getByRole('button', { name: '清除搜索和筛选' }).first().click();
  await page.getByRole('combobox', { name: '处理状态' }).selectOption('completed');
  await expect(table.getByRole('row').filter({ hasText: `记录-本月-${runId}.xlsx` })).toBeVisible();

  // 打开旧记录回看并再次下载
  await page.goto('/history');
  await table.getByRole('link', { name: `记录-上月-${runId}.xlsx` }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`记录-上月-${runId}.xlsx`);
  await expect(page.getByRole('table', { name: '有问题的行' })).toContainText(`金额 500.00 元，${CAT}上限 200.00 元`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '下载标注表格' }).click()]);
  expect(download.suggestedFilename()).toBe(`记录-上月-${runId}_核对结果.xlsx`);
});
