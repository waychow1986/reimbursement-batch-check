// LF-003、LF-006、LF-008、LF-011、LF-012：手机竖屏（390×844）下数据表格不得把列截在视口外；
// LF-008：问题类型筛选标签为“全部”和七类问题，各带数量（数量为 0 的也显示）。
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  createFinanceUser, createLimit, currentMonth, deleteLimitsByPrefix, disableUsers, loginUi, newRunId, TestUser,
  uploadApi, waitFinished,
} from '../helpers/api';
import { dateIn, makeXlsx, row } from '../helpers/xlsx';

const runId = newRunId();
const CAT = `差旅费-${runId}`;
const month = currentMonth();
let fin: TestUser;
let api: APIRequestContext;
let uploadId: string;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'lay', `版式-${runId}`);
  fin = f.user; api = f.api;
  await createLimit(api, CAT, '300.5');
  // 只有一类问题（金额超过类别上限）的上传：其余六类数量为 0
  const rows = [1, 2, 3].map((i) =>
    row({ 部门: '市场部', 报销人: '林舒', 报销日期: dateIn(month, 5), 类别: CAT, 发票号码: `${runId}-L${i}`, 金额: 1000 + i, 事由: '出差' }));
  const u = await uploadApi(api, await makeXlsx(rows), `版式-${runId}.xlsx`, month);
  uploadId = u.id;
  expect((await waitFinished(api, u.id)).status).toBe('completed');
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await disableUsers([fin.id]);
});

test('LF-008 筛选标签为“全部”和七类问题，各带数量（含 0）', async ({ page }) => {
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${uploadId}`);
  const chips = page.locator('#chips .chip');
  await expect(chips).toHaveText([
    '全部 3 行', '发票号码重复 0', '金额超过类别上限 3', '类别未设置上限 0', '日期不在本月 0', '日期无法识别 0', '必填项缺失 0', '金额无法识别 0',
  ]);
  await page.getByRole('button', { name: '日期不在本月 0' }).click();
  await expect(page.getByRole('button', { name: '日期不在本月 0' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('table', { name: '有问题的行' }).locator('tbody tr[data-row]')).toHaveCount(0);
});

/** 页面没有横向滚动，表格中每个可见单元格都完整落在视口内。 */
async function expectTableFits(page: Page, tableName: string) {
  const table = page.getByRole('table', { name: tableName });
  await expect(table.locator('tbody tr').first()).toBeVisible();
  await expect(table.locator('tbody .loading')).toHaveCount(0);
  const r = await page.evaluate((name) => {
    const vw = document.documentElement.clientWidth;
    const t = document.querySelector(`table[aria-label="${name}"]`)!;
    const bad: string[] = [];
    t.querySelectorAll('tbody td').forEach((td) => {
      const b = td.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) return;
      if (b.left < -0.5 || b.right > vw + 0.5) bad.push(`${(td as HTMLElement).innerText.slice(0, 20)} [${Math.round(b.left)},${Math.round(b.right)}]`);
      // 窄屏下每个单元格前显示该列的列名（否则竖排后看不出是哪一列）
      if (!td.hasAttribute('colspan')) {
        const label = getComputedStyle(td, '::before').content;
        if (!label || label === 'none' || label === 'normal' || label === '""') bad.push(`无列名: ${(td as HTMLElement).innerText.slice(0, 20)}`);
      }
    });
    const wrap = t.closest('.table-wrap') as HTMLElement | null;
    return { vw, docScroll: document.documentElement.scrollWidth, wrapScroll: wrap ? wrap.scrollWidth - wrap.clientWidth : 0, bad: bad.slice(0, 5) };
  }, tableName);
  expect(r.docScroll, '页面不应横向滚动').toBeLessThanOrEqual(r.vw);
  expect(r.wrapScroll, '表格不应需要横向滚动').toBeLessThanOrEqual(1);
  expect(r.bad, '被截在视口外的单元格').toEqual([]);
}

test.describe('手机竖屏 390×844', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('LF-003 上传核对页“最近上传”', async ({ page }) => {
    await loginUi(page, fin.username, fin.password);
    await page.goto('/');
    await expectTableFits(page, '最近上传');
    await expect(page.getByRole('table', { name: '最近上传' }).locator('tbody tr').first()).toContainText(month);
  });

  test('LF-006 上传记录页', async ({ page }) => {
    await loginUi(page, fin.username, fin.password);
    await page.goto('/history');
    await expectTableFits(page, '上传记录');
    await expect(page.locator(`tr[data-upload-id="${uploadId}"]`)).toContainText('已完成');
  });

  test('LF-008 结果页问题行表格', async ({ page }) => {
    await loginUi(page, fin.username, fin.password);
    await page.goto(`/uploads/${uploadId}`);
    await expectTableFits(page, '有问题的行');
    const r2 = page.locator('tr[data-row="2"]');
    await expect(r2).toContainText(`${runId}-L1`);
    await expect(r2).toContainText('金额 1,001.00 元');
  });

  test('LF-011 类别上限页金额完整显示', async ({ page }) => {
    await loginUi(page, fin.username, fin.password);
    await page.goto('/limits');
    await expectTableFits(page, '类别上限');
    const r = page.getByRole('table', { name: '类别上限' }).locator('tbody tr').filter({ hasText: CAT });
    await expect(r).toContainText('300.50');
    const edit = r.getByRole('button', { name: '修改' });
    await edit.scrollIntoViewIfNeeded();
    await expect(edit).toBeInViewport();
  });

  test('LF-012 账号管理页', async ({ page }) => {
    await loginUi(page, 'admin', process.env.AIDH_SECRET_ADMIN_INITIAL_PASSWORD!);
    await page.goto('/admin/users');
    await expectTableFits(page, '账号');
    await expect(page.getByRole('table', { name: '账号' }).locator('tbody tr').filter({ hasText: fin.username })).toContainText('正常');
  });
});
