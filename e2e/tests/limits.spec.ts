// AC16：页面上新增、修改、删除类别上限，之后上传的表格按新上限检查。
import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { createFinanceUser, currentMonth, deleteLimitsByPrefix, disableUsers, loginUi, newRunId, TestUser, uploadApi, waitFinished } from '../helpers/api';
import { dateIn, makeXlsx, row } from '../helpers/xlsx';

const runId = newRunId();
const CAT = `培训费-${runId}`;
const month = currentMonth();
let fin: TestUser;
let api: APIRequestContext;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'lim', `上限-${runId}`);
  fin = f.user; api = f.api;
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await disableUsers([fin.id]);
});

const sheet = (amount: number, tag: string) =>
  makeXlsx([row({ 部门: '人事部', 报销人: '周婧', 报销日期: dateIn(month, 9), 类别: CAT, 发票号码: `${runId}-${tag}`, 金额: amount, 事由: '' })]);

test('AC16 新增、修改上限后，此后上传按新上限检查；删除需确认', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto('/limits');

  // 新增：输入不合法时不保存。
  // 还没有任何类别时页面是空状态（原型 limits.html），入口为“新增第一个类别”；已有类别时为列表上方的“新增类别”。
  // 两者只会显示其一，都打开同一个“新增类别”对话框。
  await page.getByRole('button', { name: /新增(第一个)?类别/ }).click();
  const dlg = page.getByRole('dialog', { name: '新增类别' });
  await dlg.getByRole('textbox', { name: '类别名称' }).fill(CAT);
  await dlg.getByRole('textbox', { name: '单笔上限（元）' }).fill('1.234');
  await dlg.getByRole('button', { name: '保存' }).click();
  await expect(dlg.getByText('请输入大于 0 的金额，最多两位小数')).toBeVisible();
  await dlg.getByRole('textbox', { name: '单笔上限（元）' }).fill('1000');
  await dlg.getByRole('button', { name: '保存' }).click();
  await expect(page.getByRole('status')).toContainText(`已新增类别“${CAT}”`);
  const tr = page.getByRole('table', { name: '类别上限' }).getByRole('row').filter({ hasText: CAT });
  await expect(tr).toContainText('1,000.00');
  await expect(tr).toContainText(fin.displayName);

  // 按 1000 检查：1200 超限
  const a = await uploadApi(api, await sheet(1200, 'a'), `上限-a-${runId}.xlsx`, month);
  expect((await waitFinished(api, a.id)).problemRows).toBe(1);

  // 行内修改为 1500
  await page.getByRole('button', { name: `修改 ${CAT}` }).click();
  await tr.getByRole('textbox', { name: '单笔上限（元）' }).fill('1500');
  await tr.getByRole('button', { name: '保存' }).click();
  await expect(page.getByRole('status')).toContainText(`已保存“${CAT}”的上限为 1,500.00 元`);

  const b = await uploadApi(api, await sheet(1200, 'b'), `上限-b-${runId}.xlsx`, month);
  expect((await waitFinished(api, b.id)).problemRows).toBe(0);
  // 已完成的结果不变
  await page.goto(`/uploads/${a.id}`);
  await expect(page.getByRole('table', { name: '有问题的行' })).toContainText(`${CAT}上限 1,000.00 元`);
  await page.getByRole('button', { name: '查看当时的上限' }).click();
  await expect(page.getByRole('table', { name: '检查时使用的类别上限' }).getByRole('row').filter({ hasText: CAT })).toContainText('1,000.00');

  // 删除需确认
  await page.goto('/limits');
  await page.getByRole('button', { name: `删除 ${CAT}` }).click();
  const del = page.getByRole('dialog', { name: '删除类别' });
  await expect(del).toContainText('类别未设置上限');
  await del.getByRole('button', { name: '确认删除' }).click();
  await expect(page.getByRole('status')).toContainText(`已删除类别“${CAT}”`);
  await expect(page.getByRole('table', { name: '类别上限' }).getByRole('row').filter({ hasText: CAT })).toHaveCount(0);
  const c = await uploadApi(api, await sheet(10, 'c'), `上限-c-${runId}.xlsx`, month);
  expect((await waitFinished(api, c.id)).problemRows).toBe(1); // 类别未设置上限
});
