// AC-11～AC-13、LF-001～LF-004、LF-008：上传记录按文件名搜索；结果页按报销人或发票号码搜索（编码计划 13.3）。
// 数据隔离：文件名带本次运行编号，上传记录的断言都叠加“只属于本次新建上传人”的筛选。
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { createFinanceUser, createLimit, currentMonth, deleteLimitsByPrefix, disableUsers, listUploads, loginUi, newRunId, TestUser, uploadApi, waitFinished } from '../helpers/api';
import { dateIn, makeXlsx, row } from '../helpers/xlsx';

const runId = newRunId();
const MONTH = currentMonth();
const P = `搜-${runId}`;
let fin: TestUser;
let api: APIRequestContext;
const TARGET = `${P}-目标-旧.xlsx`;
const SPECIAL = [`${P}-100%_报销.xlsx`, `${P}-a_b.xlsx`, `${P}-销售 部.xlsx`, `${P}-O'Brien "费用".xlsx`];
let issuesId = '';
let passId = '';

const cell = (i: number, over: Record<string, string | number> = {}) => row({
  部门: '销售一部', 报销人: `员工${i}`, 报销日期: dateIn(MONTH, 1 + (i % 27)), 类别: `未设-${runId}`, 发票号码: `${runId}-${i}`, 金额: 50, 事由: '', ...over,
});

test.beforeAll(async () => {
  test.setTimeout(400_000);
  const f = await createFinanceUser(runId, 'srch', `搜索-${runId}`);
  fin = f.user; api = f.api;
  await createLimit(api, `有上限-${runId}`, '1000');
  // 最早上传的“目标”在按上传时间倒序的列表中落在第 2 页
  const ids: string[] = [];
  ids.push((await uploadApi(api, await makeXlsx([cell(1)]), TARGET, MONTH)).id);
  for (const n of SPECIAL) ids.push((await uploadApi(api, await makeXlsx([cell(1)]), n, MONTH)).id);
  for (let i = 1; i <= 18; i++) ids.push((await uploadApi(api, await makeXlsx([cell(1)]), `${P}-普通-${String(i).padStart(2, '0')}.xlsx`, MONTH)).id);
  // 结果页：260 个问题行（类别未设置上限）；第 211、216 行报销人“欧阳娜娜”，第 221 行发票号码带空格，第 6、7 行同表重复
  const rows = Array.from({ length: 260 }, (_, k) => {
    const i = k + 1;
    if (i === 210 || i === 215) return cell(i, { 报销人: '欧阳娜娜' });
    if (i === 220) return cell(i, { 发票号码: `FP-${runId} 0448 12` });
    if (i === 5 || i === 6) return cell(i, { 发票号码: `${runId}-DUP` });
    return cell(i, { 发票号码: `${runId}-R${i}` });
  });
  issuesId = (await uploadApi(api, await makeXlsx(rows), `${P}-问题行.xlsx`, MONTH)).id;
  passId = (await uploadApi(api, await makeXlsx([cell(1, { 类别: `有上限-${runId}`, 发票号码: `${runId}-PASS` })]), `${P}-全部通过.xlsx`, MONTH)).id;
  for (const id of [...ids, issuesId, passId]) await waitFinished(api, id);
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await disableUsers([fin.id]);
});

const table = (page: Page) => page.getByRole('table', { name: '上传记录' });

test('AC-11/AC-13/LF-001/LF-002 上传记录页按文件名搜索：全部记录、与筛选组合、记在地址中、无匹配与清除、字面匹配', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto('/history');
  await page.getByRole('combobox', { name: '上传人' }).selectOption({ label: fin.displayName });
  // 不搜索时，目标不在第 1 页
  await expect(table(page).getByRole('row').filter({ hasText: `${P}-普通-18.xlsx` })).toBeVisible();
  await expect(table(page).getByRole('link', { name: TARGET })).toHaveCount(0);

  const box = page.getByRole('searchbox', { name: '按文件名搜索' });
  await expect(box).toHaveAttribute('maxlength', '100');
  await box.fill(`${runId}-目标`);
  await expect(table(page).getByRole('link', { name: TARGET })).toBeVisible();
  await expect(table(page).getByRole('row')).toHaveCount(2); // 表头 + 1 行
  const info = page.locator('#search-info');
  await expect(info).toHaveText(new RegExp(`^在全部 [\\d,]+ 条上传记录中，文件名包含“${runId}-目标”且符合筛选条件的有 1 条。$`));
  await expect(page.locator('#pager')).toContainText('共 1 条');
  expect(new URL(page.url()).searchParams.get('q')).toBe(`${runId}-目标`);

  // 刷新后保留
  await page.reload();
  await expect(box).toHaveValue(`${runId}-目标`);
  await expect(table(page).getByRole('link', { name: TARGET })).toBeVisible();

  // 与处理状态组合：同时满足全部条件
  await page.getByRole('combobox', { name: '处理状态' }).selectOption('failed');
  await expect(page.locator('#nomatch')).toBeVisible();
  await expect(page.locator('#nomatch')).toContainText(`没有文件名包含“${runId}-目标”且符合筛选条件的上传记录。`);
  await expect(table(page)).toBeHidden();
  await expect(page.locator('#pager')).toBeHidden();
  await page.getByRole('combobox', { name: '处理状态' }).selectOption('completed');
  await expect(table(page).getByRole('link', { name: TARGET })).toBeVisible();

  // 跨页：按搜索结果计算总条数与分页（只看本次上传人）
  await box.fill(P);
  await expect(page.locator('#pager')).toContainText('共 25 条，每页 20 条');
  await page.getByRole('button', { name: '第 2 页' }).click();
  await expect(table(page).getByRole('link', { name: TARGET })).toBeVisible();
  // 搜索条件改变回到第 1 页
  await box.fill(`${P}-普通`);
  await expect(page.locator('#pager')).toContainText('共 18 条');
  await expect(page.locator('#pager .cur')).toHaveCount(0);

  // 字面匹配（AC-13）
  for (const [term, expected] of [['%', [SPECIAL[0]]], ['_', [SPECIAL[0], SPECIAL[1]]], ['销售 部', [SPECIAL[2]]], ["'", [SPECIAL[3]]], ['"', [SPECIAL[3]]], ['%_报', [SPECIAL[0]]]] as [string, string[]][]) {
    await box.fill(term);
    await box.press('Enter');
    await expect(page.locator('#search-info')).toContainText(`包含“${term}”`);
    const links = table(page).getByRole('link').filter({ hasText: '.xlsx' });
    await expect(links).toHaveText(expected.slice().reverse().map((x) => x));
  }
  const api1 = await listUploads(api, { q: '%', uploaderId: fin.id });
  expect(api1.items.map((x) => x.fileName)).toEqual([SPECIAL[0]]);
  expect(api1.allTotal).toBeGreaterThanOrEqual(25);

  // 无匹配：提示 + 清除搜索 / 清除搜索和筛选
  await box.fill(`${runId}-不存在`);
  await expect(page.locator('#nomatch')).toContainText(`没有文件名包含“${runId}-不存在”且符合筛选条件的上传记录。`);
  await expect(page.locator('#nomatch').getByRole('button', { name: '清除搜索', exact: true })).toBeVisible();
  await page.locator('#nomatch').getByRole('button', { name: '清除搜索', exact: true }).click();
  await expect(box).toHaveValue('');
  await expect(page.locator('#search-info')).toBeHidden();
  await expect(table(page).getByRole('row').filter({ hasText: `${P}-问题行.xlsx` })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('q')).toBeNull();
  await expect(page.getByRole('combobox', { name: '上传人' })).toHaveValue(fin.id);
  await box.fill(`${runId}-不存在`);
  await page.locator('#nomatch').getByRole('button', { name: '清除搜索和筛选' }).click();
  await expect(box).toHaveValue('');
  await expect(page.getByRole('combobox', { name: '上传人' })).toHaveValue('');
  await expect(page.getByRole('combobox', { name: '处理状态' })).toHaveValue('');
});

test('AC-12/AC-13/LF-003/LF-004 结果页按报销人或发票号码搜索这次上传的全部问题行', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${issuesId}`);
  const issues = page.getByRole('table', { name: '有问题的行' });
  await expect(page.locator('#pager')).toContainText('共 260 行，每页 200 行');
  await expect(issues.getByRole('cell', { name: '欧阳娜娜' })).toHaveCount(0); // 原来在第 2 页
  const chips = page.getByRole('group', { name: '按问题类型筛选' });
  const chipTexts = await chips.getByRole('button').allTextContents();

  const box = page.getByRole('searchbox', { name: '搜索报销人或发票号码' });
  await expect(box).toHaveAttribute('maxlength', '100');
  await box.fill('欧阳');
  await expect(page.locator('#search-info')).toHaveText('在这次上传的全部 260 个问题行中，报销人或发票号码包含“欧阳”的有 2 行。');
  await expect(issues.locator('tbody tr')).toHaveCount(2);
  await expect(issues.locator('tbody tr td:first-child')).toHaveText(['211', '216']);
  await expect(issues.locator('mark').first()).toHaveText('欧阳');
  expect(await chips.getByRole('button').allTextContents()).toEqual(chipTexts); // 类型数量不随搜索变化

  // 发票号码：忽略空白、英文不区分大小写
  await box.fill('0448 12');
  await expect(issues.locator('tbody tr td:first-child')).toHaveText(['221']);
  await box.fill(`fp-${runId}044812`);
  await expect(issues.locator('tbody tr td:first-child')).toHaveText(['221']);

  // 匹配多于一页时可翻页
  await box.fill('员工');
  await expect(page.locator('#search-info')).toContainText('的有 258 行。');
  await expect(page.locator('#pager')).toContainText('共 258 行，每页 200 行');
  await page.getByRole('button', { name: '第 2 页' }).click();
  await expect(issues.locator('tbody tr')).toHaveCount(58);

  // 与问题类型组合
  await box.fill('员工5');
  await chips.getByRole('button', { name: /发票号码重复/ }).click();
  await expect(page.locator('#search-info')).toHaveText('在这次上传的全部 260 个问题行中（问题类型：发票号码重复），报销人或发票号码包含“员工5”的有 1 行。');
  await expect(issues.locator('tbody tr td:first-child')).toHaveText(['6']);
  expect(await chips.getByRole('button').allTextContents()).toEqual(chipTexts);

  // 无匹配与清除（保留问题类型）
  await box.fill('不存在的人');
  const nomatch = page.locator('#nomatch');
  await expect(nomatch).toHaveText(/这次上传的问题行中，没有报销人或发票号码包含“不存在的人”且有“发票号码重复”问题的行。/);
  await expect(issues).toBeHidden();
  await nomatch.getByRole('button', { name: '清除搜索' }).click();
  await expect(box).toHaveValue('');
  await expect(issues.locator('tbody tr')).toHaveCount(2);
  await expect(chips.getByRole('button', { name: /发票号码重复/ })).toHaveAttribute('aria-pressed', 'true');

  // 字面匹配：% 不会匹配全部
  await box.fill('%');
  await expect(nomatch).toBeVisible();

  // 刷新后搜索清空（不记在地址中）
  await box.fill('欧阳');
  await expect(page.locator('#search-info')).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
  await page.reload();
  await expect(box).toHaveValue('');
  await expect(page.locator('#pager')).toContainText('共 260 行');

  // 全部通过的上传不显示搜索框
  await page.goto(`/uploads/${passId}`);
  await expect(page.locator('#pass-text')).toContainText('全部通过');
  await expect(page.getByRole('searchbox', { name: '搜索报销人或发票号码' })).toBeHidden();
});

test('LF-008 手机宽度：两处搜索框各占满一行，表格竖排为卡片', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/history?q=${encodeURIComponent(P)}&uploader=${fin.id}`);
  const box = page.getByRole('searchbox', { name: '按文件名搜索' });
  await expect(box).toHaveValue(P);
  const card = await page.locator('#list-card').boundingBox();
  const b1 = await box.boundingBox();
  expect(b1!.width).toBeGreaterThan(card!.width - 2 * 40);
  const firstRow = table(page).locator('tbody tr').first();
  expect(await firstRow.evaluate((tr) => getComputedStyle(tr).display)).toBe('block');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.goto(`/uploads/${issuesId}`);
  const box2 = page.getByRole('searchbox', { name: '搜索报销人或发票号码' });
  await box2.fill('欧阳');
  await expect(page.locator('#search-info')).toContainText('有 2 行');
  const b2 = await box2.boundingBox();
  const card2 = await page.locator('#issues .card').boundingBox();
  expect(b2!.width).toBeGreaterThan(card2!.width - 2 * 40);
  const tr = page.getByRole('table', { name: '有问题的行' }).locator('tbody tr').first();
  expect(await tr.evaluate((x) => getComputedStyle(x).display)).toBe('block');
  await context.close();
});
