// AC-1～AC-4、FR-008：处理中遇到数据库短暂故障后接着处理完；3 次仍不成功显示“处理时出错”（编码计划 13.3）。
// 故障注入只断开 worker 处理本用例那份上传的连接（e2e/helpers/db-fault.ts，编码计划 12.1），不影响同时运行的其他用例。
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  allIssues, createFinanceUser, createLimit, currentMonth, deleteLimitsByPrefix, disableUsers, downloadAnnotated, getUpload, loginUi,
  newRunId, pageProgress, sleep, TestUser, uploadApi, waitFinished,
} from '../helpers/api';
import { expectOwnWorkerHoldsLock, interruptOwnUpload, observeUpload } from '../helpers/db-fault';
import { dateIn, makeXlsx, readXlsx, row } from '../helpers/xlsx';

// AC-3：恢复后最长等待 10 分钟，本文件的用例上限因此放宽到 12 分钟（只用于本文件）
test.setTimeout(12 * 60_000);

const runId = newRunId();
const CAT = `交通-${runId}`;
const MONTH = currentMonth();
let fin: TestUser;
let api: APIRequestContext;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'rec', `恢复-${runId}`);
  fin = f.user; api = f.api;
  await createLimit(api, CAT, '300');
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await disableUsers([fin.id]);
});

/** 含多类问题的 n 行：超上限、类别未设上限、同表重复、日期不在本月、缺报销人 */
function variedRows(n: number, tag: string) {
  return Array.from({ length: n }, (_, k) => {
    const i = k + 1;
    return row({
      部门: '销售一部',
      报销人: i % 131 === 0 ? null : `员工${i % 50}`,
      报销日期: i % 151 === 0 ? dateIn('2020-01', 3) : dateIn(MONTH, 1 + (i % 27)),
      类别: i % 113 === 0 ? `未设-${runId}` : CAT,
      发票号码: i % 101 === 0 ? `${runId}-${tag}-1` : `${runId}-${tag}-${i}`,
      金额: i % 89 === 0 ? 900 : 100,
      事由: '客户拜访',
    });
  });
}

/** 结果页上读取进度，直到满足条件 */
async function waitPage(page: Page, pred: (p: { x: number; y: number }) => boolean, ms = 120_000) {
  const end = Date.now() + ms;
  for (;;) {
    const p = await pageProgress(page);
    if (p && pred(p)) return p;
    if (Date.now() > end) throw new Error(`result page progress did not reach the expected state (last ${JSON.stringify(p)})`);
    await sleep(200);
  }
}

async function sheetCells(buf: Buffer) {
  const ws = (await readXlsx(buf)).getWorksheet('检查结果');
  expect(ws, '标注表格应有“检查结果”表').toBeTruthy();
  const cells: unknown[] = [];
  ws!.eachRow({ includeEmpty: true }, (r, rn) => r.eachCell({ includeEmpty: true }, (c, cn) => cells.push([rn, cn, JSON.stringify(c.value), JSON.stringify(c.fill ?? null)])));
  return cells;
}

test('AC-1/AC-3/AC-4 中途断开后接着处理完：已检查行数不回退，结果与不中断时相同；排队中的照常完成', async ({ page }) => {
  await expectOwnWorkerHoldsLock();
  // 3000 行：页面上 2 秒一次刷新的进度落后时，注入点离“至少还剩 500 行”的余量仍有充足空间
  const file = await makeXlsx(variedRows(3000, 'A'));
  const base = await uploadApi(api, file, `恢复-基线-${runId}.xlsx`, MONTH);
  const baseDone = await waitFinished(api, base.id);
  expect(baseDone.status).toBe('completed');

  // 以“替换”方式再上传同一文件，避免与基线互为历史重复
  const b = await uploadApi(api, file, `恢复-中断-${runId}.xlsx`, MONTH, base.id);
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${b.id}`);
  const before = await waitPage(page, (p) => p.x >= 300 && p.x <= 1200, 180_000);
  // 本用例另有一份排队中的小文件（AC-3：故障期间排队的照常处理）
  const q = await uploadApi(api, await makeXlsx(variedRows(20, 'Q')), `恢复-排队-${runId}.xlsx`, MONTH);
  // 注入点不早于页面最后显示的进度（判断与断开在同一条语句中，编码计划 12.1）
  const injectedAt = await interruptOwnUpload(b.id, { minProcessed: before.x });
  expect(injectedAt.status).toBe('processing');

  // 每 500 ms 读页面上的“已检查 X 行”：从不小于中断前的值；10 分钟内重新增长；最终已完成
  const lastBefore = Math.max(before.x, (await pageProgress(page))?.x ?? 0);
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    const p = await pageProgress(page);
    if (p) expect(p.x).toBeGreaterThanOrEqual(lastBefore);
    const u = await getUpload(api, b.id);
    if (u.status === 'completed') break;
    expect(u.status, '自动重试期间仍为处理中').toBe('processing');
    expect(Date.now(), '恢复后 10 分钟内应接着检查完').toBeLessThan(deadline);
    await sleep(500);
  }
  await expect(page.getByRole('heading', { level: 1 })).toContainText('已完成', { timeout: 15_000 });
  expect((await observeUpload(b.id)).attempts).toBe(1);

  const done = await getUpload(api, b.id);
  const baseNow = await getUpload(api, base.id);
  expect({ totalRows: done.totalRows, problemRows: done.problemRows, processedRows: done.processedRows })
    .toEqual({ totalRows: baseNow.totalRows, problemRows: baseNow.problemRows, processedRows: baseNow.processedRows });
  const dd = await (await api.get(`/api/uploads/${b.id}`)).json();
  const bd = await (await api.get(`/api/uploads/${base.id}`)).json();
  expect(dd.upload.issueCounts).toEqual(bd.upload.issueCounts);
  expect(done.problemRows).toBeGreaterThan(20);
  expect(await allIssues(api, b.id)).toEqual(await allIssues(api, base.id));
  expect(await sheetCells(await downloadAnnotated(api, b.id))).toEqual(await sheetCells(await downloadAnnotated(api, base.id)));

  // 排队中的那份照常完成，没有被计尝试
  expect((await waitFinished(api, q.id)).status).toBe('completed');
  expect((await observeUpload(q.id)).attempts).toBe(0);
});

test('AC-2 同一份 3 次尝试仍不成功：无法处理，结果页与上传记录页显示“处理时出错”并提示重新上传', async ({ page }) => {
  await expectOwnWorkerHoldsLock();
  const u = await uploadApi(api, await makeXlsx(variedRows(3000, 'F')), `恢复-出错-${runId}.xlsx`, MONTH);
  let last = 0;
  for (let k = 0; k < 3; k++) {
    // 每次等进度比上次注入时再增长至少 100 行（即已从上次中断处接着检查）再注入；判断与断开在同一条语句中
    const at = await interruptOwnUpload(u.id, { minProcessed: last + 100, timeoutMs: 10 * 60_000 });
    expect(at.status, `第 ${k + 1} 次注入时`).toBe('processing');
    last = at.processed_rows;
  }
  const fin1 = await waitFinished(api, u.id, 10 * 60_000);
  expect(fin1.status).toBe('failed');
  expect((await observeUpload(u.id)).attempts).toBe(3);

  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${u.id}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('无法处理');
  await expect(page.getByRole('alert')).toContainText('这份表格处理时出错，没有产生检查结果。');
  await expect(page.getByRole('alert')).toContainText('请重新上传；多次出现时请联系管理员。');
  await expect(page.getByRole('link', { name: '重新上传' })).toBeVisible();
  await expect(page.getByText('处理中')).toHaveCount(0);

  await page.goto(`/history?q=${encodeURIComponent(`恢复-出错-${runId}`)}`);
  const r = page.getByRole('table', { name: '上传记录' }).getByRole('row').filter({ hasText: `恢复-出错-${runId}.xlsx` });
  await expect(r).toContainText('无法处理');
  await expect(r).toContainText('系统处理时出错，请重新上传');
  await expect(r).not.toContainText('处理中');
});

test('FR-008 处理中暂时取不到最新进度：保留最后进度并提示，恢复后提示消失、继续刷新', async ({ page }) => {
  const u = await uploadApi(api, await makeXlsx(variedRows(8000, 'O')), `恢复-取不到-${runId}.xlsx`, MONTH);
  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${u.id}`);
  await waitPage(page, (p) => p.x > 0 && p.x < p.y - 4000, 180_000);
  // 只拦截本页浏览器对详情接口的请求（不碰数据库，编码计划 12、D12）
  const url = `**/api/uploads/${u.id}`;
  await page.route(url, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"INTERNAL","message":"系统出错了，请稍后重试"}}' }));
  const alert = page.locator('#outage-alert');
  await expect(alert).toBeVisible({ timeout: 10_000 });
  await expect(alert).toHaveAttribute('role', 'status');
  await expect(alert).toContainText('暂时取不到最新进度。');
  await expect(alert).toContainText('系统正在自动重试，通常无需重新上传；若最终处理不了，会提示你重新上传。');
  await expect(alert).toContainText(/最后一次取到的进度（\d\d:\d\d:\d\d）/);
  await expect(page.locator('#progress-text')).toContainText('暂停中，系统恢复后接着检查');
  const frozen = await pageProgress(page);
  await sleep(4000);
  expect(await pageProgress(page)).toEqual(frozen);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('处理中');
  await page.unroute(url);
  await expect(alert).toBeHidden({ timeout: 10_000 });
  await expect(page.locator('#progress-text')).not.toContainText('暂停中');
  const after = await waitPage(page, (p) => p.x > frozen!.x || p.x === p.y, 60_000);
  expect(after.x).toBeGreaterThan(frozen!.x);
  await waitFinished(api, u.id);
});
