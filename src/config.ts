// 运行配置：只从注入的环境变量读取（编码计划 9.3）。不打印任何取值。
export interface DbConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl: boolean;
}

export interface AppConfig {
  port: number;
  db: DbConfig;
  adminInitialPassword: string | undefined;
  processingRowDelayMs: number;
}

export class ConfigError extends Error {
  constructor(public readonly missing: string) {
    super(`missing or invalid configuration: ${missing}`);
    this.name = 'ConfigError';
  }
}

function req(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (v === undefined || v === '') throw new ConfigError(name);
  return v;
}

export function parseAddress(address: string): { host: string; port: number } {
  const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(address.trim());
  if (!m) throw new ConfigError('AIDH_DEP_DB_ADDRESS');
  return { host: m[1], port: m[2] ? Number(m[2]) : 5432 };
}

export function loadDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig {
  const authMode = env.AIDH_DEP_DB_AUTH_MODE;
  if (authMode && authMode !== 'credential') throw new ConfigError('AIDH_DEP_DB_AUTH_MODE');
  const { host, port } = parseAddress(req(env, 'AIDH_DEP_DB_ADDRESS'));
  const sslmode = (env.AIDH_DEP_DB_SSLMODE || 'disable').toLowerCase();
  if (sslmode !== 'disable' && sslmode !== 'require') throw new ConfigError('AIDH_DEP_DB_SSLMODE');
  return {
    host,
    port,
    database: req(env, 'AIDH_DEP_DB_DATABASE'),
    user: req(env, 'AIDH_DEP_DB_USER'),
    password: req(env, 'AIDH_DEP_DB_PASSWORD'),
    ssl: sslmode === 'require',
  };
}

export function parseRowDelay(v: string | undefined): number {
  if (v === undefined || v.trim() === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(50, Math.floor(n));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const portRaw = env.PORT;
  const port = portRaw ? Number(portRaw) : 8080;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ConfigError('PORT');
  return {
    port,
    db: loadDbConfig(env),
    adminInitialPassword: env.AIDH_SECRET_ADMIN_INITIAL_PASSWORD || undefined,
    processingRowDelayMs: parseRowDelay(env.AIDH_SECRET_PROCESSING_ROW_DELAY_MS),
  };
}
