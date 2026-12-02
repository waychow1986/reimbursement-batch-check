import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { Pool } from 'pg';
import { HttpError } from './errors';
import { log } from './log';
import { apiGate, csrfGuard, pageGate, sessionLoader } from './auth/session';
import { authRoutes } from './auth/routes';
import { adminRoutes } from './admin/routes';
import { limitsRoutes } from './limits/routes';
import { uploadRoutes } from './uploads/routes';
import { downloadRoutes } from './downloads';
import { pageRoutes } from './pages';

export interface AppDeps {
  pool: Pool;
}

export const publicDir = path.resolve(__dirname, '..', 'public');

function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
}

function requestLog(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  res.on('finish', () => {
    if (req.path === '/healthz') return;
    const route = req.route?.path ? `${req.baseUrl}${String(req.route.path)}` : (req.baseUrl || 'unmatched');
    log('info', 'http.request', 'request handled', { method: req.method, route, status: res.statusCode, durationMs: Date.now() - start });
  });
  next();
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(requestLog);

  app.get('/healthz', async (_req, res) => {
    try {
      await deps.pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // 样式与页面脚本（不含数据）；HTML 页面只经页面路由返回
  app.use('/assets', (req, _res, next) => (req.path.endsWith('.html') ? next(new HttpError(404, 'NOT_FOUND', '找不到该页面')) : next()),
    express.static(publicDir, { index: false, maxAge: 0 }));

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(sessionLoader(deps.pool));
  app.use('/api', csrfGuard);
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  app.use('/api/auth', authRoutes(deps.pool));
  app.use('/api/admin', apiGate('admin'), adminRoutes(deps.pool));
  app.use('/api/limits', apiGate('finance'), limitsRoutes(deps.pool));
  app.use('/api/uploads', apiGate('finance'), uploadRoutes(deps.pool));
  app.use('/downloads', pageGate('finance'), downloadRoutes(deps.pool));
  app.use(pageRoutes());

  app.use((_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', '找不到该页面或记录')));
  app.use(errorHandler);
  return app;
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  let e: HttpError;
  if (err instanceof HttpError) e = err;
  else if (err && typeof err === 'object' && 'type' in err && (err as { type: string }).type === 'entity.parse.failed') {
    e = new HttpError(400, 'VALIDATION_FAILED', '请求格式不正确');
  } else {
    log('error', 'http.unhandled_error', 'unhandled error while handling request', { errorName: err instanceof Error ? err.name : typeof err, method: req.method });
    e = new HttpError(500, 'INTERNAL', '系统出错了，请稍后重试');
  }
  if (res.headersSent) return;
  const wantsHtml = !req.path.startsWith('/api/') && (req.accepts(['json', 'html']) === 'html');
  if (wantsHtml) {
    res.status(e.status).type('html').send(errorPage(e.status, e.message));
    return;
  }
  res.status(e.status).set('Cache-Control', 'no-store').json({ error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } });
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function errorPage(status: number, message: string): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${status} - 报销明细核对</title><link rel="stylesheet" href="/assets/style.css"></head>` +
    `<body><main><div class="card empty"><div class="ico">⚠️</div><div style="font-size:15px;color:#1f2937;margin-bottom:6px">${escapeHtml(message)}</div>` +
    `<div style="margin-top:16px"><a class="btn" href="/">返回首页</a></div></div></main></body></html>`;
}
