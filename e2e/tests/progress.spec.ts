// AC-5：处理进度“已检查 X / 共 Y 行”在每个显示它的地方都准确（编码计划 13.3）。
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { createFinanceUser, currentMonth, disableUsers, getUpload, loggedInPage, newRunId, pageProgress, sleep, TestUser, uploadApi, waitFinished } from '../helpers/api';
import { dateIn, makeXlsx, row } from '../helpers/xlsx';

const runId = newRunId();
const MONTH = currentMonth();
let fin: TestUser;
let api: APIRequestContext;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'prog', `进度-${runId}`);
  fin = f.user; api = f.api;
});
test.afterAll(async () => {
  await api.dispose();
  await disableUsers([fin.id]);
});

/** n 行数据，每 250 行后插一行完全空白（不计入总行数） */
function rowsWithBlanks(n: number) {
  const out: (ReturnType<typeof row> | null)[] = [];
  for (let i = 1; i <= n; i++) {
    out.push(row({ 部门: '行政部', 报销人: `员工${i}`, 报销日期: dateIn(MONTH, 1 + (i % 27)), 类别: `无上限-${runId}`, 发票号码: `${runId}-${i}`, 金额: 50, 事由: '' }));
    if (i % 250 === 0) out.push(null);
  }
  return out;
}

/** 接口侧的 processedRows 时间序列（每 250 ms），用作“3 秒前已检查行数”的下界 */
function apiSampler(id: string) {
  const seen: { t: number; x: number }[] = [];
  let on = true;
  const done = (async () => {
    while (on) {
      const u = await getUpload(api, id).catch(() => null);
      if (u) seen.push({ t: Date.now(), x: u.processedRows });
      await sleep(250);
    }
  })();
  return {
    /** t 之前（含）接口返回过的最大值 */
    atOrBefore: (t: number) => seen.filter((s) => s.t <= t).reduce((m, s) => Math.max(m, s.x), 0),
    latest: () => seen.reduce((m, s) => Math.max(m, s.x), 0),
    stop: async () => { on = false; await done; },
  };
}

async function queuedProgress(page: Page): Promise<{ x: number; y: number } | null> {
  const t = await page.locator('#queue-text').textContent().catch(() => null);
  const m = /正在检查 .*?，([\d,]+) \/ ([\d,]+) 行/.exec(t ?? '');
  return m ? { x: Number(m[1].replace(/,/g, '')), y: Number(m[2].replace(/,/g, '')) } : null;
}

test('AC-5 上传页“共 N 行”、结果页 X/Y、排队中的“正在检查”与上传记录页总行数一致且准确', async ({ browser }) => {
  const N = 2000;
  const fileName = `进度-${runId}.xlsx`;
  const s1 = await loggedInPage(browser, fin);
  const page = s1.page;
  await page.goto('/');
  await page.getByLabel('表格文件').setInputFiles({ name: fileName, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await makeXlsx(rowsWithBlanks(N)) });
  await page.getByRole('button', { name: '开始核对' }).click();
  await expect(page.locator('#accepted-rows')).toHaveText(`共 ${N.toLocaleString('en-US')} 行`, { timeout: 150_000 });
  const href = await page.getByRole('link', { name: '查看处理进度' }).getAttribute('href');
  const id = href!.split('/').pop()!;

  // 排队中的另一份：它的“正在检查”显示的就是上面这份
  const q = await uploadApi(api, await makeXlsx(rowsWithBlanks(3)), `进度-排队-${runId}.xlsx`, MONTH);
  const s2 = await loggedInPage(browser, fin);
  await s2.page.goto(`/uploads/${q.id}`);

  const sampler = apiSampler(id);
  await page.goto(`/uploads/${id}`);
  const samples: { t: number; x: number; y: number }[] = [];
  const queued: { t: number; x: number; y: number }[] = [];
  let historyChecked = false;
  const s3 = await loggedInPage(browser, fin);
  for (;;) {
    const t = Date.now();
    const p = await pageProgress(page);
    if (p) samples.push({ t, ...p });
    const qp = await queuedProgress(s2.page);
    if (qp) queued.push({ t, ...qp });
    if (!historyChecked && p) {
      await s3.page.goto(`/history?q=${encodeURIComponent(fileName)}`);
      const r = s3.page.getByRole('table', { name: '上传记录' }).getByRole('row').filter({ hasText: fileName });
      await expect(r.getByRole('cell').nth(4)).toHaveText(N.toLocaleString('en-US'));
      historyChecked = true;
    }
    if ((await getUpload(api, id)).status === 'completed') break;
    await sleep(500);
  }
  await sampler.stop();
  expect(samples.length, '处理期间应采到结果页进度').toBeGreaterThan(2);

  let prev = 0;
  for (const s of samples) {
    expect(s.y, '共 Y 行恒等于完成后的总行数').toBe(N);
    expect(s.x).toBeLessThanOrEqual(s.y);
    expect(s.x, '同一次处理中 X 不减少').toBeGreaterThanOrEqual(prev);
    expect(s.x, '落后不超过最近 3 秒检查的行数').toBeGreaterThanOrEqual(sampler.atOrBefore(s.t - 3000));
    prev = s.x;
  }
  for (const s of queued) {
    expect(s.y).toBe(N);
    expect(s.x).toBeGreaterThanOrEqual(sampler.atOrBefore(s.t - 3000));
    expect(s.x).toBeLessThanOrEqual(N);
  }

  // 完成时：已检查 = 总行数；各处总行数一致
  const done = await getUpload(api, id);
  expect(done).toMatchObject({ status: 'completed', totalRows: N, processedRows: N });
  await page.reload();
  await expect(page.locator('#m-total')).toHaveText(N.toLocaleString('en-US'));
  await expect(page.locator('#s-total')).toHaveText(N.toLocaleString('en-US'));
  await s3.page.goto(`/history?q=${encodeURIComponent(fileName)}`);
  const r = s3.page.getByRole('table', { name: '上传记录' }).getByRole('row').filter({ hasText: fileName });
  await expect(r.getByRole('cell').nth(4)).toHaveText(N.toLocaleString('en-US'));
  await waitFinished(api, q.id);
  for (const s of [s1, s2, s3]) await s.context.close();
});
