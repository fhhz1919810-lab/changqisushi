'use strict';

const { getDb } = require('./schema');
const { json, pack } = require('./store');
const { id: newId } = require('./crypto');

/* 配置与提示词都从数据库读，带一层内存缓存；管理员改动后清缓存即热切换 */
let configCache = null;
let templateCache = null;

function getConfig() {
  if (configCache) return configCache;
  const rows = getDb().prepare('SELECT key, value FROM app_config').all();
  configCache = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return configCache;
}
function getConfigNum(key, fallback) {
  const v = Number(getConfig()[key]);
  return Number.isFinite(v) ? v : fallback;
}
function getConfigBool(key, fallback) {
  const v = getConfig()[key];
  if (v === undefined) return fallback;
  return v === '1' || v === 'true';
}
function setConfig(patch) {
  const now = Date.now();
  const stmt = getDb().prepare('INSERT INTO app_config(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at');
  for (const [k, v] of Object.entries(patch)) stmt.run(k, String(v), now);
  configCache = null;
  return getConfig();
}
function clearConfigCache() { configCache = null; }

function allTemplates() {
  if (templateCache) return templateCache;
  const rows = getDb().prepare('SELECT * FROM prompt_templates ORDER BY key, version DESC').all();
  templateCache = rows.map((r) => ({
    key: r.key, version: r.version, content: r.content, active: !!r.active,
    note: r.note, createdAt: r.created_at,
  }));
  return templateCache;
}

function activeTemplate(key) {
  const list = allTemplates().filter((t) => t.key === key);
  const chosen = list.find((t) => t.active) || list.sort((a, b) => b.version - a.version)[0];
  return chosen || null;
}

/* AB：按任务与用户稳定分流，同一用户始终落在同一版本 */
function chooseTemplate(key, task, userId) {
  const rule = getDb().prepare('SELECT * FROM ab_rules WHERE task=?').get(task || key);
  if (!rule || !rule.enabled || !userId) {
    const t = activeTemplate(key);
    return t ? { template: t, version: t.version, bucket: 'A' } : null;
  }
  const hash = require('node:crypto').createHmac('sha256', String(userId)).digest('hex');
  const bucket = (parseInt(hash.slice(0, 8), 16) % 100) < rule.percent_b ? 'B' : 'A';
  const version = bucket === 'B' ? rule.version_b : rule.version_a;
  const row = getDb().prepare('SELECT * FROM prompt_templates WHERE key=? AND version=?').get(key, version);
  const template = row || activeTemplate(key);
  return template ? { template, version: template.version, bucket } : null;
}

function saveTemplate(key, content, note) {
  const d = getDb();
  const row = d.prepare('SELECT MAX(version) AS v FROM prompt_templates WHERE key=?').get(key);
  const version = (row.v || 0) + 1;
  d.prepare('INSERT INTO prompt_templates(key,version,content,active,note,created_at) VALUES(?,?,?,?,?,?)')
    .run(key, version, content, 1, note || '', Date.now());
  d.prepare('UPDATE prompt_templates SET active=0 WHERE key=? AND version<?').run(key, version);
  templateCache = null;
  return { key, version, content, active: true };
}
function setTemplateActive(key, version) {
  const d = getDb();
  d.prepare('UPDATE prompt_templates SET active=0 WHERE key=?').run(key);
  d.prepare('UPDATE prompt_templates SET active=1 WHERE key=? AND version=?').run(key, version);
  templateCache = null;
  return allTemplates().filter((t) => t.key === key);
}
function getAbRules() {
  return getDb().prepare('SELECT * FROM ab_rules').all().map((r) => ({
    task: r.task, enabled: !!r.enabled, versionA: r.version_a, versionB: r.version_b,
    percentB: r.percent_b, updatedAt: r.updated_at,
  }));
}
function updateAbRule(task, patch) {
  const cur = getDb().prepare('SELECT * FROM ab_rules WHERE task=?').get(task);
  if (!cur) return null;
  const v = {
    enabled: patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled,
    a: patch.versionA !== undefined ? patch.versionA : cur.version_a,
    b: patch.versionB !== undefined ? patch.versionB : cur.version_b,
    pct: patch.percentB !== undefined ? patch.percentB : cur.percent_b,
  };
  getDb().prepare('UPDATE ab_rules SET enabled=?,version_a=?,version_b=?,percent_b=?,updated_at=? WHERE task=?')
    .run(v.enabled, v.a, v.b, v.pct, Date.now(), task);
  return getAbRules().find((r) => r.task === task);
}

function log(level, event, detail) {
  const info = detail || {};
  getDb().prepare(`INSERT INTO operation_logs(id,level,event,user_id,project_id,detail,ms,created_at) VALUES(?,?,?,?,?,?,?,?)`)
    .run(newId('log'), level, event, info.userId || null, info.projectId || null,
      pack(info.detail || null), info.ms || null, Date.now());
}
function alert(level, event, message, detail) {
  const info = detail || {};
  getDb().prepare(`INSERT INTO alerts(id,level,event,message,detail,provider_id,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run(newId('al'), level, event, message, pack(info.detail || null), info.providerId || null, Date.now());
  log(level, 'alert_' + event, { detail: { message } });
}
function listAlerts(limit) {
  return getDb().prepare('SELECT * FROM alerts ORDER BY created_at DESC LIMIT ?').all(limit || 100).map((r) => ({
    id: r.id, level: r.level, event: r.event, message: r.message, detail: json(r.detail, null),
    providerId: r.provider_id, resolved: !!r.resolved, createdAt: r.created_at,
  }));
}
function resolveAlert(aid) {
  getDb().prepare('UPDATE alerts SET resolved=1 WHERE id=?').run(aid);
}
function listLogs(limit) {
  return getDb().prepare('SELECT * FROM operation_logs ORDER BY created_at DESC LIMIT ?').all(limit || 100).map((r) => ({
    id: r.id, level: r.level, event: r.event, userId: r.user_id, projectId: r.project_id,
    detail: json(r.detail, null), ms: r.ms, createdAt: r.created_at,
  }));
}
function bump(counterKey, amount) {
  getDb().prepare('UPDATE counters SET value=value+? WHERE key=?').run(amount || 1, counterKey);
}
function stats() {
  const d = getDb();
  const one = (sql, ...args) => d.prepare(sql).get(...args);
  return {
    users: one('SELECT COUNT(*) AS n FROM users').n,
    projects: one('SELECT COUNT(*) AS n FROM projects').n,
    drafts: one('SELECT COUNT(*) AS n FROM drafts').n,
    works: one('SELECT COUNT(*) AS n FROM works').n,
    providers: one('SELECT COUNT(*) AS n FROM providers').n,
    requests: one("SELECT value AS n FROM counters WHERE key='requests'").n,
    aiCalls: one("SELECT value AS n FROM counters WHERE key='ai_calls'").n,
    openAlerts: one('SELECT COUNT(*) AS n FROM alerts WHERE resolved=0').n,
    degradedProviders: one("SELECT COUNT(*) AS n FROM provider_health WHERE state!='active'").n,
  };
}

module.exports = {
  getConfig, getConfigNum, getConfigBool, setConfig, clearConfigCache,
  allTemplates, activeTemplate, chooseTemplate, saveTemplate, setTemplateActive,
  getAbRules, updateAbRule,
  log, alert, listAlerts, resolveAlert, listLogs, bump, stats,
};
