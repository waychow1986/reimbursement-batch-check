// 测试用断连代理（编码计划 13.2）：127.0.0.1:随机端口 → 真实 PostgreSQL。
// cut() 立即销毁全部已建连接并拒绝新连接；restore() 恢复转发。这是对真实数据库的真实断连，不是 Mock。
import net from 'node:net';
import type { PoolConfig } from 'pg';
import { DbConfig, loadDbConfig } from '../../src/config';
import { poolConfig } from '../../src/db';

export interface PgProxy {
  port: number;
  cut: () => void;
  restore: () => void;
  close: () => Promise<void>;
  /** 经代理连接的连接池配置（search_path 指向测试 schema） */
  config: (schema: string, extra?: Partial<PoolConfig>) => PoolConfig;
  readonly isCut: boolean;
}

export async function startPgProxy(cfg: DbConfig = loadDbConfig()): Promise<PgProxy> {
  const sockets = new Set<net.Socket>();
  let cutNow = false;
  const server = net.createServer((client) => {
    if (cutNow) { client.destroy(); return; }
    const upstream = net.connect(cfg.port, cfg.host);
    sockets.add(client); sockets.add(upstream);
    const drop = () => { client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
    client.on('error', drop); upstream.on('error', drop);
    client.on('close', drop); upstream.on('close', drop);
    client.pipe(upstream); upstream.pipe(client);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    get isCut() { return cutNow; },
    cut: () => { cutNow = true; for (const s of sockets) s.destroy(); sockets.clear(); },
    restore: () => { cutNow = false; },
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
    config: (schema, extra = {}) => {
      const base = poolConfig({ ...cfg, host: '127.0.0.1', port }, extra);
      return {
        ...base,
        // 证书按真实主机名校验（SSLMODE=require 时）
        ssl: cfg.ssl ? { rejectUnauthorized: true, servername: cfg.host } : undefined,
        options: `-c search_path=${schema}`,
      };
    },
  };
}
