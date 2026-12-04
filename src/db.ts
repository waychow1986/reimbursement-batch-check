import fs from 'node:fs';
import path from 'node:path';
import { Pool, PoolClient, PoolConfig } from 'pg';
import { DbConfig } from './config';
import { log } from './log';

export type Db = Pool;

export function poolConfig(cfg: DbConfig, extra: Partial<PoolConfig> = {}): PoolConfig {
  return {
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    ssl: cfg.ssl ? { rejectUnauthorized: true } : undefined,
    max: 10,
    // 连接名用于区分 web、worker 处理与 worker 锁连接（编码计划 S1、12.1）
    application_name: 'rbc-web',
    // 数据库连不上时请求快速失败，而不是无限等待（编码计划 D11；规格 FR-008）
    connectionTimeoutMillis: 10000,
    keepAlive: true,
    ...extra,
  };
}

export function createPool(cfg: DbConfig, extra: Partial<PoolConfig> = {}): Pool {
  return watchPool(new Pool(poolConfig(cfg, extra)));
}

/** 连接池中的空闲连接被断开时 pg 会发出 'error'；不监听会使进程或 worker 线程崩溃（编码计划 S1）。 */
export function watchPool(pool: Pool): Pool {
  pool.on('error', (e) => log('warn', 'db.client_error', 'idle database connection lost', { errorName: e.name }));
  return pool;
}

export function migrationsDir(): string {
  // dist/db.js 或 src/db.ts 的上一级目录即仓库根（镜像中为 /app）
  return path.resolve(__dirname, '..', 'db', 'migrations');
}

const MIGRATION_LOCK = 727002;

export async function migrate(pool: Pool, dir = migrationsDir()): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await client.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const version = f.replace(/\.sql$/, '');
      if (done.has(version)) continue;
      const sql = fs.readFileSync(path.join(dir, f), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(version) VALUES ($1)', [version]);
        await client.query('COMMIT');
        applied.push(version);
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => undefined);
    client.release();
  }
  return applied;
}

export async function withTx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
