import fs from 'node:fs';
import path from 'node:path';
import { Request, Response, Router } from 'express';
import { escapeHtml, publicDir } from './app';
import { AuthUser, pageGate, roleHome } from './auth/session';

type NavKey = 'upload' | 'history' | 'limits' | 'users' | 'none';

const cache = new Map<string, string>();
function readPage(file: string): string {
  let html = cache.get(file);
  if (html === undefined) {
    html = fs.readFileSync(path.join(publicDir, file), 'utf8');
    cache.set(file, html);
  }
  return html;
}

export function navHtml(user: AuthUser, active: NavKey): string {
  const links: [NavKey, string, string][] = user.role === 'admin'
    ? [['users', '/admin/users', '账号管理']]
    : [['upload', '/', '上传核对'], ['history', '/history', '上传记录'], ['limits', '/limits', '类别上限']];
  const roleName = user.role === 'admin' ? '管理员' : '财务';
  const items = user.mustChangePassword ? '' : links
    .map(([k, href, text]) => `<a href="${href}"${k === active ? ' class="active" aria-current="page"' : ''}>${text}</a>`)
    .join('');
  return `<header class="topbar"><a class="brand" href="${roleHome(user.role)}">报销明细核对</a>` +
    `<nav aria-label="主导航">${items}</nav>` +
    `<div class="user"><span class="who">${escapeHtml(user.displayName)}（${roleName}）</span>` +
    `<a href="/change-password">修改密码</a><button type="button" class="linklike" id="logout-btn">退出</button></div></header>`;
}

function render(res: Response, file: string, user: AuthUser, active: NavKey): void {
  const html = readPage(file).replace('<!--NAV-->', navHtml(user, active));
  res.type('html').send(html);
}

export function pageRoutes(): Router {
  const r = Router();

  r.get('/login', (req: Request, res: Response) => {
    if (req.auth) {
      res.redirect(302, req.auth.user.mustChangePassword ? '/change-password' : roleHome(req.auth.user.role));
      return;
    }
    res.set('Cache-Control', 'no-store').type('html').send(readPage('login.html'));
  });

  r.get('/change-password', pageGate(undefined, { allowPasswordChange: true }), (req, res) => {
    render(res, 'change-password.html', req.auth!.user, 'none');
  });

  r.get('/', pageGate('finance'), (req, res) => render(res, 'index.html', req.auth!.user, 'upload'));
  r.get('/history', pageGate('finance'), (req, res) => render(res, 'history.html', req.auth!.user, 'history'));
  r.get('/uploads/:id', pageGate('finance'), (req, res) => render(res, 'result.html', req.auth!.user, 'history'));
  r.get('/limits', pageGate('finance'), (req, res) => render(res, 'limits.html', req.auth!.user, 'limits'));
  r.get('/admin/users', pageGate('admin'), (req, res) => render(res, 'admin-users.html', req.auth!.user, 'users'));

  return r;
}
