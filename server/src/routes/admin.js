'use strict';

const store = require('../store');
const runtime = require('../runtime');
const lines = require('../lines');
const { getDb } = require('../schema');
const { sendJson, fail, requireAdmin, readJson } = require('../http');

function overview(req, res) {
  requireAdmin(req);
  sendJson(res, 200, {
    ok: true,
    stats: runtime.stats(),
    health: lines.healthList(),
    openAlerts: runtime.listAlerts(20).filter((a) => !a.resolved),
  });
}

function users(req, res) {
  requireAdmin(req);
  sendJson(res, 200, { ok: true, users: store.listUsers() });
}

async function setUserStatus(req, res, uid) {
  requireAdmin(req);
  const body = await readJson(req);
  if (!['active', 'disabled'].includes(body.status)) fail(400, '状态只能是 active 或 disabled', 'bad_status');
  store.setUserStatus(uid, body.status);
  store.deleteSessionsOf(uid);
  sendJson(res, 200, { ok: true });
}

function alerts(req, res) {
  requireAdmin(req);
  sendJson(res, 200, { ok: true, alerts: runtime.listAlerts(200) });
}
function resolveAlert(req, res, aid) {
  requireAdmin(req);
  runtime.resolveAlert(aid);
  sendJson(res, 200, { ok: true });
}
function logs(req, res) {
  requireAdmin(req);
  sendJson(res, 200, { ok: true, logs: runtime.listLogs(300) });
}

function config(req, res) {
  requireAdmin(req);
  sendJson(res, 200, { ok: true, config: runtime.getConfig() });
}
async function putConfig(req, res) {
  requireAdmin(req);
  const body = await readJson(req);
  const allowed = ['retryPerRequest', 'retryBaseMs', 'failThreshold', 'cooldownMs',
    'probeTimeoutMs', 'requestTimeoutMs', 'streamTimeoutMs', 'injectionGuard', 'jsonStrict'];
  const patch = {};
  for (const k of allowed) if (body[k] !== undefined) patch[k] = String(body[k]);
  for (const [k, v] of Object.entries(patch)) {
    if (['retryPerRequest', 'retryBaseMs', 'failThreshold', 'cooldownMs', 'requestTimeoutMs', 'streamTimeoutMs'].includes(k)) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) fail(400, k + ' 必须是非负数字', 'bad_config');
    }
  }
  runtime.setConfig(patch);
  sendJson(res, 200, { ok: true, config: runtime.getConfig() });
}

function templates(req, res) {
  requireAdmin(req);
  const key = req.query.key;
  const list = key ? runtime.allTemplates().filter((t) => t.key === key) : runtime.allTemplates();
  sendJson(res, 200, { ok: true, templates: list, abRules: runtime.getAbRules() });
}
async function saveTemplate(req, res) {
  requireAdmin(req);
  const body = await readJson(req);
  const key = String(body.key || '');
  if (!key) fail(400, '缺少模板 key', 'missing_key');
  if (typeof body.content !== 'string' || !body.content.trim()) fail(400, '模板内容不能为空', 'empty_content');
  const t = runtime.saveTemplate(key, body.content, body.note || '');
  sendJson(res, 200, { ok: true, template: t });
}
async function activateTemplate(req, res) {
  requireAdmin(req);
  const body = await readJson(req);
  const list = runtime.setTemplateActive(body.key, Number(body.version));
  sendJson(res, 200, { ok: true, templates: list });
}
async function putAbRule(req, res) {
  requireAdmin(req);
  const body = await readJson(req);
  const task = String(body.task || '');
  if (!['ideas', 'genre', 'writingPrompt', 'style', 'draft'].includes(task)) fail(400, '任务不合法', 'bad_task');
  const rule = runtime.updateAbRule(task, body);
  sendJson(res, 200, { ok: true, rule });
}

module.exports = {
  overview, users, setUserStatus, alerts, resolveAlert, logs,
  config, putConfig, templates, saveTemplate, activateTemplate, putAbRule,
};
