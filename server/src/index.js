'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { CONFIG, SERVER_DIR } = require('./config');
const { getDb } = require('./schema');
const { HttpError, sendJson, fail } = require('./http');
const runtime = require('./runtime');

const auth = require('./routes/auth');
const providers = require('./routes/providers');
const works = require('./routes/works');
const projects = require('./routes/projects');
const feedback = require('./routes/feedback');
const drafts = require('./routes/drafts');
const exporter = require('./routes/export');
const admin = require('./routes/admin');
const state = require('./routes/state');
const chat = require('./routes/chat');

const WEB_ROOT = path.resolve(SERVER_DIR, '..');

/* 路由表：method + 路径模板，:id 为单段参数 */
const routes = [
  ['POST', '/api/auth/register', auth.register],
  ['POST', '/api/auth/login', auth.login],
  ['POST', '/api/auth/logout', auth.logout],
  ['GET', '/api/auth/me', auth.me],

  ['GET', '/api/settings/preferences', auth.getPreferences],
  ['PUT', '/api/settings/preferences', auth.putPreferences],
  ['PUT', '/api/account/email', auth.changeEmail],
  ['PUT', '/api/account/password', auth.changePassword],
  ['GET', '/api/account/stats', auth.accountStats],
  ['DELETE', '/api/account', auth.deleteAccount],

  ['GET', '/api/state', state.read],
  ['PUT', '/api/state', state.write],
  ['POST', '/api/chat', chat.chat],

  ['GET', '/api/providers', providers.list],
  ['POST', '/api/providers', providers.create],
  ['POST', '/api/providers/test/:id', providers.test],
  ['GET', '/api/providers/probe-models/:id', providers.probeModels],
  ['GET', '/api/providers/models', providers.models],
  ['GET', '/api/providers/routing', providers.getRouting],
  ['PUT', '/api/providers/routing', providers.putRouting],
  ['PUT', '/api/providers/:id', providers.update],
  ['DELETE', '/api/providers/:id', providers.remove],

  ['GET', '/api/works', works.list],
  ['POST', '/api/works', works.create],
  ['DELETE', '/api/works/:id', works.remove],

  ['GET', '/api/projects', projects.list],
  ['POST', '/api/projects', projects.create],
  ['GET', '/api/projects/:id', projects.get],
  ['PATCH', '/api/projects/:id', projects.patch],
  ['DELETE', '/api/projects/:id', projects.remove],
  ['POST', '/api/ai/analyze/:id', projects.aiAnalyze],
  ['POST', '/api/ai/ideas/:id', projects.aiIdeas],
  ['POST', '/api/ai/genre/:id', projects.aiGenre],
  ['POST', '/api/ai/writing-prompt/:id', projects.aiWritingPrompt],
  ['POST', '/api/ai/style-prompt/:id', projects.aiStyle],
  ['POST', '/api/ai/draft/:id', projects.aiDraft],

  ['GET', '/api/drafts/:pid', drafts.list],
  ['GET', '/api/drafts/:pid/:did', drafts.get],
  ['PUT', '/api/drafts/:pid/:did', drafts.update],
  ['POST', '/api/drafts/:pid/activate', drafts.activate],
  ['POST', '/api/drafts/:pid/finalize', drafts.finalize],
  ['POST', '/api/drafts/:pid/reopen', drafts.reopen],

  ['POST', '/api/feedback', feedback.add],
  ['GET', '/api/feedback/:pid', feedback.list],

  ['GET', '/api/export/data', exporter.exportData],
  ['GET', '/api/export/file', exporter.exportFile],
  ['POST', '/api/import', exporter.importData],

  ['GET', '/api/admin/overview', admin.overview],
  ['GET', '/api/admin/users', admin.users],
  ['PUT', '/api/admin/users/:uid/status', admin.setUserStatus],
  ['GET', '/api/admin/alerts', admin.alerts],
  ['POST', '/api/admin/alerts/:aid/resolve', admin.resolveAlert],
  ['GET', '/api/admin/logs', admin.logs],
  ['GET', '/api/admin/config', admin.config],
  ['PUT', '/api/admin/config', admin.putConfig],
  ['GET', '/api/admin/templates', admin.templates],
  ['POST', '/api/admin/templates', admin.saveTemplate],
  ['POST', '/api/admin/templates/activate', admin.activateTemplate],
  ['PUT', '/api/admin/ab', admin.putAbRule],
];

function matchRoute(method, pathname) {
  const parts = pathname.split('/').filter(Boolean);
  for (const [m, template, handler] of routes) {
    if (m !== method) continue;
    const tpl = template.split('/').filter(Boolean);
    if (tpl.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < tpl.length; i += 1) {
      if (tpl[i].startsWith(':')) params[tpl[i].slice(1)] = decodeURIComponent(parts[i]);
      else if (tpl[i] !== parts[i]) { ok = false; break; }
    }
    if (ok) return { handler, params };
  }
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = rel.replace(/^\/+/, '');
  const target = path.resolve(WEB_ROOT, rel);
  if (!target.startsWith(WEB_ROOT + path.sep) && target !== WEB_ROOT) {
    return sendJson(res, 403, { ok: false, reason: '禁止访问' });
  }
  fs.stat(target, (err, st) => {
    if (err || !st.isFile()) return sendJson(res, 404, { ok: false, reason: '页面不存在' });
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, 'http://localhost');
  const pathname = parsed.pathname;
  const reqQuery = Object.fromEntries(parsed.searchParams.entries());

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, status: 'healthy', uptime: process.uptime(), stats: runtime.stats() });
  }
  if (pathname === '/api/metrics') {
    return sendJson(res, 200, { ok: true, stats: runtime.stats(), health: require('./lines').healthList() });
  }

  if (pathname.startsWith('/api/')) {
    const found = matchRoute(req.method, pathname);
    if (!found) return sendJson(res, 404, { ok: false, reason: '接口不存在', path: pathname });
    req.query = reqQuery;
    req.params = found.params;
    try {
      runtime.bump('requests', 1);
      await found.handler(req, res, found.params.id || found.params.pid || found.params.uid || found.params.aid);
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { ok: false, reason: err.message, code: err.code });
      }
      console.error('[error]', req.method, pathname, err);
      return sendJson(res, 500, { ok: false, reason: '服务器内部错误' });
    }
    return;
  }
  serveStatic(req, res, pathname);
});

getDb();
setInterval(() => require('./store').purgeExpiredSessions(), 3600 * 1000).unref();

server.listen(CONFIG.port, CONFIG.host, () => {
  console.log('写作辅助后端已启动：http://' + CONFIG.host + ':' + CONFIG.port);
  console.log('健康检查：http://' + CONFIG.host + ':' + CONFIG.port + '/api/health');
  if (CONFIG.adminEmail) console.log('管理员账号：' + CONFIG.adminEmail + '（用 init-admin 设置密码）');
});

module.exports = { server, routes };
