// AC3：页面上下载统一模板，列依次为七列。
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { createFinanceUser, disableUsers, loginUi, newRunId, TestUser } from '../helpers/api';
import { readXlsx } from '../helpers/xlsx';

const runId = newRunId();
let fin: TestUser;
test.beforeAll(async () => { const f = await createFinanceUser(runId, 'tpl', `模板-${runId}`); fin = f.user; await f.api.dispose(); });
test.afterAll(async () => { await disableUsers([fin.id]); });

test('AC3 下载模板，第一行为 部门、报销人、报销日期、类别、发票号码、金额、事由', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  const table = page.getByRole('table', { name: '表格模板' });
  await expect(table.locator('tbody td:first-child')).toHaveText(['部门', '报销人', '报销日期', '类别', '发票号码', '金额（元）', '事由']);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '下载模板' }).click()]);
  expect(download.suggestedFilename()).toBe('报销明细模板.xlsx');
  const wb = await readXlsx(fs.readFileSync(await download.path()));
  const r = wb.worksheets[0].getRow(1);
  expect([1, 2, 3, 4, 5, 6, 7].map((i) => r.getCell(i).value)).toEqual(['部门', '报销人', '报销日期', '类别', '发票号码', '金额', '事由']);
  expect(r.getCell(8).value).toBeNull();
});
