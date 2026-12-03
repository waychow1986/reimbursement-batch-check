import { Pool } from 'pg';
import { ConfigError } from '../config';
import { log } from '../log';
import { hashPassword, passwordRuleErrors } from './password';

/** 意图假设 8 / 编码计划 6.6：库中没有管理员时，用部署时设置的口令建立 admin。 */
export async function bootstrapAdmin(pool: Pool, initialPassword: string | undefined): Promise<boolean> {
  const r = await pool.query(`SELECT 1 FROM users WHERE role = 'admin' LIMIT 1`);
  if (r.rowCount && r.rowCount > 0) return false;
  if (!initialPassword) throw new ConfigError('AIDH_SECRET_ADMIN_INITIAL_PASSWORD');
  if (passwordRuleErrors(initialPassword).length > 0) {
    log('warn', 'auth.admin_initial_password_weak', 'initial admin password does not meet password rules');
  }
  const hash = await hashPassword(initialPassword);
  await pool.query(
    `INSERT INTO users(username, display_name, role, password_hash, must_change_password)
     VALUES ('admin', '管理员', 'admin', $1, false)
     ON CONFLICT DO NOTHING`,
    [hash],
  );
  log('info', 'auth.admin_bootstrapped', 'initial admin account created');
  return true;
}
