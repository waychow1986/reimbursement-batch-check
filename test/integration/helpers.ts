import crypto from 'node:crypto';
import { Pool } from 'pg';
import { loadDbConfig } from '../../src/config';
import { createPool, migrate } from '../../src/db';
import { setLogSilent } from '../../src/log';

export interface TestDb {
  pool: Pool;
  schema: string;
  cleanup: () => Promise<void>;
}

/** 每个测试文件一个独立 schema（编码计划 10.1），结束时整体删除。 */
export async function setupTestDb(): Promise<TestDb> {
  setLogSilent(true);
  const cfg = loadDbConfig();
  const schema = 'it_' + crypto.randomBytes(6).toString('hex');
  const admin = createPool(cfg, { max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const pool = createPool(cfg, { max: 6, options: `-c search_path=${schema}` });
  await migrate(pool);
  return {
    pool,
    schema,
    cleanup: async () => {
      await pool.end();
      const a = createPool(cfg, { max: 1 });
      await a.query(`DROP SCHEMA ${schema} CASCADE`);
      await a.end();
    },
  };
}
