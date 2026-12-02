'use strict';

const store = require('../store');
const repo = require('../repo');
const { getDb } = require('../schema');
const { readJson, sendJson, fail, requireUser } = require('../http');
const cryptoUtil = require('../crypto');
const llm = require('../llm');
const lines = require('../lines');

function list(req, res) {
  const user = requireUser(req);
  sendJson(res, 200, { ok: true, providers: store.listProviders(user.id) });
}

async function create(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const label = String(body.label || '').trim();
  const baseUrl = String(body.baseUrl || '').trim().replace(/\/+$/, '');
  const apiKey = String(body.apiKey || '').trim();
  const modelName = String(body.modelName || '').trim();
  if (!label || !baseUrl || !apiKey || !modelName) fail(400, '四项都要填：名称、地址、模型名、密钥', 'missing_field');
  if (!/^https?:\/\//.test(baseUrl)) fail(400, '地址要以 http:// 或 https:// 开头', 'bad_url');
  const cipher = cryptoUtil.encryptSecret(apiKey);
  const provider = store.insertProvider(user.id, {
    label, baseUrl, modelName, apiKeyCipher: cipher, keyHint: cryptoUtil.keyHint(apiKey),
  });
  if (body.isDefault) {
    store.clearDefault(user.id);
    store.setDefault(user.id, provider.id);
  }
  sendJson(res, 200, { ok: true, provider: store.providerById(user.id, provider.id) });
}

async function update(req, res, pid) {
  const user = requireUser(req);
  const body = await readJson(req);
  if (!store.providerRecord(user.id, pid)) fail(404, '没有这家服务商', 'not_found');
  const patch = {};
  if (body.label !== undefined) patch.label = String(body.label).trim();
  if (body.baseUrl !== undefined) {
    const u = String(body.baseUrl).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(u)) fail(400, '地址要以 http:// 或 https:// 开头', 'bad_url');
    patch.baseUrl = u;
  }
  if (body.modelName !== undefined) patch.modelName = String(body.modelName).trim();
  if (body.apiKey) {
    patch.apiKeyCipher = cryptoUtil.encryptSecret(body.apiKey);
    patch.keyHint = cryptoUtil.keyHint(body.apiKey);
  }
  if (body.isDefault !== undefined && body.isDefault) {
    store.clearDefault(user.id);
    store.setDefault(user.id, pid);
  }
  store.updateProvider(user.id, pid, patch);
  sendJson(res, 200, { ok: true, provider: store.providerById(user.id, pid) });
}

function remove(req, res, pid) {
  const user = requireUser(req);
  const routing = store.getRouting(user.id);
  const referenced = Object.entries(routing).filter(([, v]) => v === pid).map(([k]) => k);
  if (referenced.length) fail(400, '有 ' + referenced.length + ' 个任务正在用这家服务商，请先改任务分配再删除', 'in_use');
  if (!store.providerRecord(user.id, pid)) fail(404, '没有这家服务商', 'not_found');
  store.deleteProvider(user.id, pid);
  sendJson(res, 200, { ok: true });
}

async function test(req, res, pid) {
  const user = requireUser(req);
  const rec = store.providerRecord(user.id, pid);
  if (!rec) fail(404, '没有这家服务商', 'not_found');
  const provider = {
    baseUrl: rec.base_url, modelName: rec.model_name,
    apiKey: cryptoUtil.decryptSecret(rec.api_key_cipher), id: rec.id, label: rec.label,
  };
  const started = Date.now();
  try {
    await llm.chatOnce(provider, [{ role: 'user', content: '回复一个字：好' }],
      { maxTokens: 128, retryPerRequest: 0, timeout: 20000 });
    lines.markSuccess(pid);
    sendJson(res, 200, { ok: true, ms: Date.now() - started, message: '可用' });
  } catch (err) {
    lines.markFailure(pid, err.reason || err.message);
    sendJson(res, 200, { ok: false, ms: Date.now() - started, reason: err.reason || err.message });
  }
}

async function models(req, res) {
  requireUser(req);
  const url = String(req.query.baseUrl || '').trim().replace(/\/+$/, '');
  const key = String(req.query.key || '').trim();
  if (!/^https?:\/\//.test(url)) fail(400, '地址要以 http:// 或 https:// 开头', 'bad_url');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url + '/models', {
      headers: { Authorization: 'Bearer ' + key }, signal: ctrl.signal,
    });
    if (!r.ok) fail(400, llm.describeStatus(r.status, await r.text().catch(() => '')), 'models_failed');
    const data = await r.json().catch(() => ({}));
    const list = Array.isArray(data.data) ? data.data.map((m) => m.id).filter(Boolean) : [];
    sendJson(res, 200, { ok: true, models: list });
  } catch (err) {
    if (err.status) throw err;
    fail(400, '拉取模型列表失败：' + err.message, 'models_failed');
  } finally {
    clearTimeout(timer);
  }
}

async function probeModels(req, res, pid) {
  const user = requireUser(req);
  const rec = store.providerRecord(user.id, pid);
  if (!rec) fail(404, '没有这家服务商', 'not_found');
  const key = cryptoUtil.decryptSecret(rec.api_key_cipher);
  const url = rec.base_url.replace(/\/+$/, '') + '/models';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + key }, signal: ctrl.signal });
    if (!r.ok) fail(400, llm.describeStatus(r.status, await r.text().catch(() => '')), 'models_failed');
    const data = await r.json().catch(() => ({}));
    const list = Array.isArray(data.data) ? data.data.map((m) => m.id).filter(Boolean) : [];
    sendJson(res, 200, { ok: true, models: list });
  } catch (err) {
    if (err.status) throw err;
    fail(400, '拉取模型列表失败：' + err.message, 'models_failed');
  } finally {
    clearTimeout(timer);
  }
}

function getRouting(req, res) {
  const user = requireUser(req);
  sendJson(res, 200, { ok: true, routing: store.getRouting(user.id) });
}
async function putRouting(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const providers = store.listProviders(user.id).map((p) => p.id);
  for (const t of store.ROUTE_TASKS) {
    const v = body[t];
    if (v !== undefined && v !== '' && !providers.includes(v)) {
      fail(400, '任务 ' + t + ' 关联的服务商不存在', 'bad_provider');
    }
  }
  sendJson(res, 200, { ok: true, routing: store.updateRouting(user.id, body) });
}

module.exports = { list, create, update, remove, test, models, getRouting, putRouting };
