// AC8、AC19：与历史上传重复；替换以前的上传。
import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import {
  createFinanceUser, createLimit, currentMonth, deleteLimitsByPrefix, disableUsers, getUpload, loginUi, newRunId, TestUser, uploadApi, waitFinished,
} from '../helpers/api';
import { dateIn, makeXlsx, row } from '../helpers/xlsx';

const runId = newRunId();
const CAT = `交通费-${runId}`;
const month = currentMonth();
let fin: TestUser;
let api: APIRequestContext;
const inv = (s: string) => `${runId}-${s}`;
const r = (invoice: string) => row({ 部门: '销售部', 报销人: '李华', 报销日期: dateIn(month, 5), 类别: CAT, 发票号码: invoice, 金额: 50, 事由: '' });

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'hd', `查重-${runId}`);
  fin = f.user; api = f.api;
  await createLimit(api, CAT, '300');
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await disableUsers([fin.id]);
});

test('AC8 与以前上传重复：写明文件名、上传时间与行号', async ({ page }) => {
  const firstName = `销售部_上月-${runId}.xlsx`;
  const first = await uploadApi(api, await makeXlsx([r(inv('A')), r(inv('B')), r(inv('A2'))]), firstName, month);
  const f = await waitFinished(api, first.id);
  const second = await uploadApi(api, await makeXlsx([r(inv('X')), r(` ${inv('B')} `)]), `销售部_本月-${runId}.xlsx`, month);
  await waitFinished(api, second.id);
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${second.id}`);
  const rows = page.getByRole('table', { name: '有问题的行' }).locator('tbody tr');
  await expect(rows).toHaveCount(1);
  const time = f.uploadedAt.slice(0, 16).replace('T', ' ');
  await expect(rows.first()).toContainText('3');
  await expect(rows.first()).toContainText(`与上传「${firstName}」（${time}）第 3 行重复`);
});

test('AC19 替换：被替换的仍可回看与下载并显示被谁替换；新上传同号码不算重复；之后的上传也不再与它比较', async ({ page }) => {
  const oldName = `部门初版-${runId}.xlsx`;
  const old = await uploadApi(api, await makeXlsx([r(inv('R1')), r(inv('R2'))]), oldName, month);
  await waitFinished(api, old.id);

  await loginUi(page, fin.username, fin.password);
  // 从结果页发起“重新上传并替换这次”
  await page.goto(`/uploads/${old.id}`);
  await page.getByRole('link', { name: '重新上传并替换这次' }).click();
  await expect(page.getByRole('radio', { name: /替换以前的某次上传/ })).toBeChecked();
  const target = page.getByRole('radiogroup', { name: '选择要替换的上传' }).getByRole('radio', { name: new RegExp(oldName.replace(/[.()]/g, '\\$&')) });
  await expect(target).toBeChecked();
  const newName = `部门改正版-${runId}.xlsx`;
  await page.getByLabel('表格文件').setInputFiles({ name: newName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await makeXlsx([r(inv('R1')), r(inv('R3'))]) });
  await page.getByRole('button', { name: '开始核对' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已接收' })).toContainText(newName);
  const href = await page.getByRole('link', { name: '查看处理进度' }).getAttribute('href');
  const newId = href!.split('/').pop()!;
  const n = await waitFinished(api, newId);
  expect(n.problemRows).toBe(0); // R1 与被替换的那次相同，不算重复

  // 被替换的那次
  await page.goto(`/uploads/${old.id}`);
  await expect(page.locator('#status-tags')).toHaveAttribute('data-status', 'replaced');
  await expect(page.getByText('已被替换').first()).toBeVisible();
  await expect(page.getByText(new RegExp(`这次上传已被 .* 上传的 「${newName.replace(/[.()]/g, '\\$&')}」 替换`))).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '下载标注表格' }).click()]);
  expect(download.suggestedFilename()).toBe(`部门初版-${runId}_核对结果.xlsx`);
  await expect(page.getByRole('link', { name: '重新上传并替换这次' })).toHaveCount(0);

  // 上传记录中标出
  await page.goto('/history?status=replaced');
  const tr = page.getByRole('table', { name: '上传记录' }).getByRole('row').filter({ hasText: oldName });
  await expect(tr).toContainText('已被替换');
  await expect(tr).toContainText(`「${newName}」替换`);

  // 之后的上传：R2 只在被替换的那次出现 → 不重复；R3 在新的那次出现 → 重复
  const third = await uploadApi(api, await makeXlsx([r(inv('R2')), r(inv('R3'))]), `第三份-${runId}.xlsx`, month);
  await waitFinished(api, third.id);
  await page.goto(`/uploads/${third.id}`);
  const rows = page.getByRole('table', { name: '有问题的行' }).locator('tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('td').first()).toHaveText('3');
  await expect(rows.first()).toContainText(`与上传「${newName}」`);
  expect((await getUpload(api, old.id)).replacedBy?.id).toBe(newId);
});
