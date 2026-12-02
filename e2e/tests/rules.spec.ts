// AC7、AC9–AC14：逐行检查结果在页面上的显示。
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  createFinanceUser, createLimit, currentMonth, deleteLimitsByPrefix, disableUsers, loginUi, monthLabel, monthOffset, newRunId, TestUser,
  uploadApi, waitFinished,
} from '../helpers/api';
import { dateIn, makeXlsx, row } from '../helpers/xlsx';

const runId = newRunId();
const T = `交通费-${runId}`;
const ZS = `住宿费-${runId}`;
const CL = `${runId}差旅费`;
const CL_SIMILAR = `${runId}差旅`; // 与已设置的“…差旅费”写法不一致
const month = currentMonth();
const lastMonth = monthOffset(-1);
let fin: TestUser;
let api: APIRequestContext;
let uploadId: string;

const inv = (s: string) => `${runId}-${s}`;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'rules', `规则-${runId}`);
  fin = f.user; api = f.api;
  await createLimit(api, T, '300');
  await createLimit(api, ZS, '600');
  await createLimit(api, CL, '5000');
  const ok = { 部门: '销售一部', 报销人: '陈晓', 报销日期: dateIn(month, 3), 类别: T, 金额: 100, 事由: '打车' };
  const rows = [
    row({ ...ok, 发票号码: inv('D1') }),                                   // 2 本表重复
    row({ ...ok, 发票号码: inv('U1') }),                                   // 3 通过
    null,                                                                   // 4 空白行（跳过）
    row({ ...ok, 发票号码: ` ${inv('D1')} ` }),                            // 5 本表重复（含空格写法）
    row({ ...ok, 类别: ZS, 金额: 600, 发票号码: inv('EQ') }),              // 6 等于上限：通过
    row({ ...ok, 类别: ZS, 金额: 980, 发票号码: inv('OV') }),              // 7 超上限
    row({ ...ok, 类别: CL_SIMILAR, 金额: 420, 发票号码: inv('NL') }),      // 8 未设置上限（与已设置的类别名称相近）
    row({ ...ok, 报销日期: dateIn(lastMonth, 28), 发票号码: inv('LM') }),  // 9 日期不在本月
    row({ ...ok, 报销日期: '11月31日', 发票号码: inv('BD') }),             // 10 日期无法识别
    row({ ...ok, 报销人: null, 发票号码: null }),                          // 11 缺报销人、发票号码
    row({ ...ok, 事由: null, 发票号码: inv('NR') }),                       // 12 事由为空：通过
    row({ ...ok, 部门: null, 类别: ZS, 金额: 1120, 报销日期: dateIn(monthOffset(1), 1), 发票号码: inv('MU') }), // 13 多个问题
    row({ ...ok, 金额: '约120', 发票号码: inv('BA') }),                    // 14 金额无法识别
  ];
  const u = await uploadApi(api, await makeXlsx(rows), `规则-${runId}.xlsx`, month);
  uploadId = u.id;
  const done = await waitFinished(api, u.id);
  expect(done.status).toBe('completed');
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await disableUsers([fin.id]);
});

function rowOf(page: Page, n: number) {
  return page.getByRole('table', { name: '有问题的行' }).locator(`tr[data-row="${n}"]`);
}

test('AC14 列出有问题的行（原表行号）与统计；按问题类型筛选', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${uploadId}`);
  const rows = page.getByRole('table', { name: '有问题的行' }).locator('tbody tr');
  await expect(rows.locator('td:first-child')).toHaveText(['2', '5', '7', '8', '9', '10', '11', '13', '14']);
  await expect(page.locator('.stat').filter({ hasText: '总行数' })).toContainText('12');
  await expect(page.locator('.stat').filter({ hasText: '有问题的行' })).toContainText('9');
  await expect(page.locator('.stat').filter({ hasText: '通过的行' })).toContainText('3');
  await expect(page.getByRole('button', { name: '全部 9 行' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '发票号码重复 2' }).click();
  await expect(page.getByRole('button', { name: '发票号码重复 2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.locator('td:first-child')).toHaveText(['2', '5']);
  await page.getByRole('button', { name: '金额超过类别上限 2' }).click();
  await expect(rows.locator('td:first-child')).toHaveText(['7', '13']);
});

test('AC7 本表内发票号码重复，写明与哪一行重复；不同号码不标', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${uploadId}`);
  await expect(rowOf(page, 2)).toContainText('发票号码重复');
  await expect(rowOf(page, 2)).toContainText('与本表格第 5 行重复');
  await expect(rowOf(page, 5)).toContainText('与本表格第 2 行重复');
  await expect(rowOf(page, 3)).toHaveCount(0);
});

test('AC9 金额大于上限标出并显示金额与上限；等于上限不标', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${uploadId}`);
  await expect(rowOf(page, 7)).toContainText('金额超过类别上限');
  await expect(rowOf(page, 7)).toContainText(`金额 980.00 元，${ZS}上限 600.00 元`);
  await expect(rowOf(page, 6)).toHaveCount(0);
});

test('AC10 类别未设置上限（含写法不一致）', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${uploadId}`);
  await expect(rowOf(page, 8)).toContainText('类别未设置上限');
  await expect(rowOf(page, 8)).toContainText(`“${CL_SIMILAR}”没有设置上限（已设置的类别中有`);
  // 测试环境里可能还有别人设置的相近类别，这里只断言本次设置的那个出现在提示中
  await expect(rowOf(page, 8)).toContainText(`“${CL}”`);
  await expect(rowOf(page, 8)).toContainText('名称须完全一致');
});

test('AC11 日期不在核对月份标出；无法识别的日期单独标出', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${uploadId}`);
  await expect(rowOf(page, 9)).toContainText('日期不在本月');
  await expect(rowOf(page, 9)).toContainText(`报销日期 ${lastMonth}-28 不在核对月份 ${monthLabel(month)}内`);
  await expect(rowOf(page, 10)).toContainText('日期无法识别');
  await expect(rowOf(page, 10)).toContainText('“11月31日”不是有效日期');
});

test('AC12 必填项缺失写明缺哪项；事由为空不算', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${uploadId}`);
  await expect(rowOf(page, 11)).toContainText('必填项缺失');
  await expect(rowOf(page, 11)).toContainText('缺少：报销人、发票号码');
  await expect(rowOf(page, 11)).toContainText('（空）');
  await expect(rowOf(page, 12)).toHaveCount(0);
});

test('AC13 一行多个问题全部列出', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${uploadId}`);
  const r = rowOf(page, 13);
  await expect(r.locator('.problem')).toHaveCount(3);
  await expect(r).toContainText('缺少：部门');
  await expect(r).toContainText(`金额 1,120.00 元，${ZS}上限 600.00 元`);
  await expect(r).toContainText('日期不在本月');
  await expect(rowOf(page, 14)).toContainText('“约120”不是有效金额');
});

