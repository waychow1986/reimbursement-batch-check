// AC15：下载的标注表格包含原表格全部行和列，问题行带标注，无问题行没有标注。
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { createFinanceUser, createLimit, currentMonth, deleteLimitsByPrefix, disableUsers, loginUi, newRunId, TestUser, uploadApi, waitFinished } from '../helpers/api';
import { dateIn, HEADERS, makeXlsx, readXlsx } from '../helpers/xlsx';

const runId = newRunId();
const CAT = `住宿费-${runId}`;
const month = currentMonth();
let fin: TestUser;
let api: APIRequestContext;

test.beforeAll(async () => {
  const f = await createFinanceUser(runId, 'ann', `标注-${runId}`);
  fin = f.user; api = f.api;
  await createLimit(api, CAT, '600');
});
test.afterAll(async () => {
  await deleteLimitsByPrefix(api, runId);
  await api.dispose();
  await disableUsers([fin.id]);
});

type Fill = { fgColor?: { argb?: string } } | undefined;

test('AC15 标注表格：全部行列原样、结果列写明问题、问题行浅黄、问题单元格红底、无问题行无标注、核对摘要', async ({ page }) => {
  const headers = [...HEADERS, '备注'];
  const d = dateIn(month, 6);
  const rows = [
    ['销售一部', '陈晓', d, CAT, `${runId}-1`, 100, '出差', '额外列内容'],
    null,
    [null, '王静', d, CAT, `${runId}-2`, 1120, '展会', ''],
    ['销售一部', '赵磊', d, CAT, `${runId}-3`, 600, '', ''],
  ];
  const fileName = `标注-${runId}.xlsx`;
  const u = await uploadApi(api, await makeXlsx(rows, headers), fileName, month);
  await waitFinished(api, u.id);

  await loginUi(page, fin.username, fin.password);
  await page.goto(`/uploads/${u.id}`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '下载标注表格' }).click()]);
  expect(download.suggestedFilename()).toBe(`标注-${runId}_核对结果.xlsx`);
  const wb = await readXlsx(fs.readFileSync(await download.path()));
  expect(wb.worksheets.map((w) => w.name)).toEqual(['检查结果', '核对摘要']);
  const ws = wb.worksheets[0];
  // 原有列 + 末尾“检查结果”列
  expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => ws.getRow(1).getCell(c).value)).toEqual([...headers, '检查结果']);
  // 原有行全部保留（含空白行与额外列）
  expect(ws.getRow(2).getCell(8).value).toBe('额外列内容');
  expect(ws.getRow(3).getCell(2).value ?? null).toBeNull();
  expect(ws.getRow(4).getCell(2).value).toBe('王静');
  expect(ws.getRow(5).getCell(2).value).toBe('赵磊');
  const fill = (r: number, c: number) => (ws.getRow(r).getCell(c).fill as Fill)?.fgColor?.argb;
  // 问题行
  expect(String(ws.getRow(4).getCell(9).value)).toBe(`① 金额超过类别上限：金额 1,120.00 元，${CAT}上限 600.00 元\n② 必填项缺失：缺少：部门`);
  expect(fill(4, 2)).toBe('FFFFF2CC');
  expect(fill(4, 1)).toBe('FFFFC7CE');
  expect(fill(4, 6)).toBe('FFFFC7CE');
  // 无问题的行：无底色，结果列为空
  for (const r of [2, 5]) {
    expect(ws.getRow(r).getCell(9).value ?? null).toBeNull();
    for (let c = 1; c <= 9; c++) expect(fill(r, c)).toBeUndefined();
  }
  const sum = wb.getWorksheet('核对摘要')!;
  const kv: Record<string, unknown> = {};
  sum.eachRow((r) => { kv[String(r.getCell(1).value)] = r.getCell(2).value; });
  expect(kv['原文件名']).toBe(fileName);
  expect(kv['上传人']).toBe(fin.displayName);
  expect(kv['核对月份']).toBe(month);
  expect(kv['总行数']).toBe(3);
  expect(kv['问题行数']).toBe(1);
  expect(kv['金额超过类别上限行数']).toBe(1);
  expect(kv['必填项缺失行数']).toBe(1);
});
