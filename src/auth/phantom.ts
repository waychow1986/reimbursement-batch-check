// 不存在的用户名的处理（编码计划第 7 节；规格 FR-018～FR-023）：
// 与“存在的用户名 + 错误口令”做同样的工作量——一次同参数的 scrypt 校验与一次单行写，不加任何固定延时。
import crypto from 'node:crypto';
import { hashPassword } from './password';

let dummy: Promise<string> | null = null;

/** 同参数（N/r/p/keylen）的假散列，模块内只生成一次（编码计划 7.2）。 */
export function dummyHash(): Promise<string> {
  dummy ??= hashPassword(crypto.randomBytes(32).toString('hex'));
  return dummy;
}

/** 失败计次的键：hex(SHA-256(用户名小写))。只存散列，不存明文（宪章“安全与隐私”，编码计划 7.3）。 */
export function usernameKey(username: string): string {
  return crypto.createHash('sha256').update(username.trim().toLowerCase()).digest('hex');
}
