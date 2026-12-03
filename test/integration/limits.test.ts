import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { bootstrapAdmin } from '../../src/auth/bootstrap';
import { setupTestDb, TestDb } from './helpers';
import { ADMIN_PW, createFinance, FinanceUser } from './session-helpers';

let db: TestDb;
let app: Express;
let a: FinanceUser;
let b: FinanceUser;

beforeAll(async () => {
  db = await setupTestDb();
  await bootstrapAdmin(db.pool, ADMIN_PW);
  app = createApp({ pool: db.pool });
  a = await createFinance(app, 'lim-a', '张敏');
  b = await createFinance(app, 'lim-b', '李华');
});
afterAll(async () => { await db.cleanup(); });

describe('AC16 类别上限（设置部分）', () => {
  it('create, list sorted, update, delete', async () => {
    const c1 = await a.agent.post('/api/limits').send({ name: '  住宿费 ', limit: '600' });
    expect(c1.status).toBe(201);
    expect(c1.body.limit).toMatchObject({ name: '住宿费', limit: '600.00', updatedBy: { id: a.id, displayName: '张敏' } });
    const c2 = await a.agent.post('/api/limits').send({ name: '差旅费', limit: '5000.5' });
    expect(c2.body.limit.limit).toBe('5000.50');

    const list = await b.agent.get('/api/limits');
    expect(list.body.limits.map((l: { name: string }) => l.name)).toEqual(['住宿费', '差旅费'].sort((x, y) => x.localeCompare(y, 'zh-CN')));

    const up = await b.agent.put(`/api/limits/${c1.body.limit.id}`).send({ limit: '800.00' });
    expect(up.status).toBe(200);
    expect(up.body.limit).toMatchObject({ name: '住宿费', limit: '800.00', updatedBy: { id: b.id, displayName: '李华' } });

    const del = await b.agent.delete(`/api/limits/${c2.body.limit.id}`);
    expect(del.status).toBe(204);
    const after = await a.agent.get('/api/limits');
    expect(after.body.limits).toHaveLength(1);
    expect((await a.agent.delete(`/api/limits/${c2.body.limit.id}`)).status).toBe(404);
    expect((await a.agent.put('/api/limits/xyz').send({ limit: '1' })).status).toBe(404);
  });

  it('duplicate name (ignoring surrounding spaces) → 409', async () => {
    await a.agent.post('/api/limits').send({ name: '交通费', limit: '300' });
    const d = await a.agent.post('/api/limits').send({ name: ' 交通费  ', limit: '200' });
    expect(d.status).toBe(409);
    expect(d.body.error.code).toBe('CATEGORY_EXISTS');
  });

  it('validation (FR-051)', async () => {
    const cases: [unknown, unknown, Record<string, string>][] = [
      ['', '100', { name: 'REQUIRED' }],
      ['   ', '100', { name: 'REQUIRED' }],
      ['x'.repeat(51), '100', { name: 'TOO_LONG' }],
      ['培训费', '0', { limit: 'LIMIT_INVALID' }],
      ['培训费', '-5', { limit: 'LIMIT_INVALID' }],
      ['培训费', '1.234', { limit: 'LIMIT_INVALID' }],
      ['培训费', 'abc', { limit: 'LIMIT_INVALID' }],
      ['培训费', '', { limit: 'LIMIT_INVALID' }],
      ['培训费', '12345678901', { limit: 'LIMIT_INVALID' }],
    ];
    for (const [name, limit, fields] of cases) {
      const r = await a.agent.post('/api/limits').send({ name, limit });
      expect(r.status, JSON.stringify([name, limit])).toBe(400);
      expect(r.body.error.details.fields).toEqual(fields);
    }
    const ok = await a.agent.post('/api/limits').send({ name: '培训费', limit: '0.01' });
    expect(ok.status).toBe(201);
    const bad = await a.agent.put(`/api/limits/${ok.body.limit.id}`).send({ limit: '0.00' });
    expect(bad.status).toBe(400);
  });
});
