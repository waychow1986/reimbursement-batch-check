import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseAddress, parseRowDelay } from '../../src/config';

const base = {
  AIDH_DEP_DB_ADDRESS: 'db.example:6543',
  AIDH_DEP_DB_DATABASE: 'd',
  AIDH_DEP_DB_USER: 'u',
  AIDH_DEP_DB_PASSWORD: 'p',
  AIDH_DEP_DB_SSLMODE: 'disable',
};

describe('config', () => {
  it('parses host:port', () => {
    expect(parseAddress('h:1234')).toEqual({ host: 'h', port: 1234 });
    expect(parseAddress('h')).toEqual({ host: 'h', port: 5432 });
  });
  it('defaults port 8080 and reads db fields', () => {
    const c = loadConfig({ ...base });
    expect(c.port).toBe(8080);
    expect(c.db).toMatchObject({ host: 'db.example', port: 6543, database: 'd', ssl: false });
    expect(c.processingRowDelayMs).toBe(0);
  });
  it('fails on missing required value without leaking values', () => {
    const env: Record<string, string> = { ...base };
    delete env.AIDH_DEP_DB_PASSWORD;
    expect(() => loadConfig(env)).toThrow(ConfigError);
    try { loadConfig(env); } catch (e) { expect(String((e as Error).message)).not.toContain('db.example'); }
  });
  it('rejects unsupported auth mode', () => {
    expect(() => loadConfig({ ...base, AIDH_DEP_DB_AUTH_MODE: 'platform-identity' })).toThrow(ConfigError);
  });
  it('sslmode require enables ssl', () => {
    expect(loadConfig({ ...base, AIDH_DEP_DB_SSLMODE: 'require' }).db.ssl).toBe(true);
  });
  it('row delay clamps to 0..50', () => {
    expect(parseRowDelay(undefined)).toBe(0);
    expect(parseRowDelay('3')).toBe(3);
    expect(parseRowDelay('500')).toBe(50);
    expect(parseRowDelay('-1')).toBe(0);
    expect(parseRowDelay('x')).toBe(0);
  });
});
