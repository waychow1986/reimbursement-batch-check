import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { setupTestDb, TestDb } from './helpers';

let db: TestDb;
beforeAll(async () => { db = await setupTestDb(); });
afterAll(async () => { await db.cleanup(); });

describe('healthz & migrations', () => {
  it('creates all tables', async () => {
    const r = await db.pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1`, [db.schema]);
    expect(r.rows.map((x) => x.table_name)).toEqual(
      // 迭代 2 迁移 002 新增 login_failures（编码计划第 4 节）
      ['category_limits', 'invoice_entries', 'login_failures', 'row_issues', 'schema_migrations', 'sessions', 'upload_files', 'uploads', 'users'],
    );
  });
  it('GET /healthz returns ok', async () => {
    const app = createApp({ pool: db.pool });
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
