import request from 'supertest';
import type { Express } from 'express';
import { expect } from 'vitest';

/** 集成测试用的管理员初始口令（只存在于临时 schema 中）。 */
export const ADMIN_PW = 'it-admin-pass-1';

export type Agent = ReturnType<typeof request.agent>;

export async function login(app: Express, username: string, password: string): Promise<Agent> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ username, password });
  expect(res.status, `login ${username}`).toBe(200);
  return agent;
}

export interface FinanceUser {
  id: string;
  username: string;
  displayName: string;
  password: string;
  agent: Agent;
}

/** 管理员建财务账号 → 临时口令登录 → 改口令（编码计划 8.3）。 */
export async function createFinance(app: Express, username: string, displayName = `财务-${username}`): Promise<FinanceUser> {
  const admin = await login(app, 'admin', ADMIN_PW);
  const c = await admin.post('/api/admin/users').send({ displayName, username });
  expect(c.status).toBe(201);
  const agent = await login(app, username, c.body.temporaryPassword);
  const password = 'fin-pass-123';
  const ch = await agent.post('/api/auth/password').send({ currentPassword: c.body.temporaryPassword, newPassword: password, confirmPassword: password });
  expect(ch.status).toBe(204);
  return { id: c.body.user.id, username, displayName, password, agent };
}
