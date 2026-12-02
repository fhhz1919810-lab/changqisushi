'use strict';

const { getDb } = require('./schema');
const store = require('./store');
const runtime = require('./runtime');
const cryptoUtil = require('./crypto');

function isProviderUsable(pid) {
  const h = getDb().prepare('SELECT * FROM provider_health WHERE provider_id=?').get(pid);
  if (!h) return true;
  if (h.state === 'active') return true;
  if (h.state === 'cooldown' && h.cooldown_until <= Date.now()) {
    getDb().prepare(`UPDATE provider_health SET state='active',fail_count=0,cooldown_until=0,probe_inflight=0 WHERE provider_id=?`).run(pid);
    return true;
  }
  return false;
}

/* 按任务选服务商：任务级分配优先，回落默认；避开处于冷却期的线路 */
function resolveProvider(uid, task) {
  const routing = store.getRouting(uid);
  const chosenId = routing[task] || null;
  const all = getDb().prepare('SELECT * FROM providers WHERE user_id=? ORDER BY is_default DESC, created_at ASC').all(uid);
  if (!all.length) return null;

  const picked = [chosenId, ...all.map((p) => p.id)]
    .map((id) => all.find((p) => p.id === id))
    .find((p) => p && isProviderUsable(p.id)) || null;
  if (!picked) return null;
  const health = getDb().prepare('SELECT * FROM provider_health WHERE provider_id=?').get(picked.id);
  return {
    id: picked.id,
    label: picked.label,
    baseUrl: picked.base_url,
    modelName: picked.model_name,
    apiKey: cryptoUtil.decryptSecret(picked.api_key_cipher),
    isFallback: !!chosenId && picked.id !== chosenId,
    health: health ? {
      state: health.state, failCount: health.fail_count,
      cooldownUntil: health.cooldown_until, lastFailReason: health.last_fail_reason,
    } : null,
  };
}

function markSuccess(pid) {
  getDb().prepare(`UPDATE provider_health SET state='active',fail_count=0,cooldown_until=0,
    probe_inflight=0,last_success_at=?,last_fail_reason=NULL WHERE provider_id=?`).run(Date.now(), pid);
}

function isRetryable(status, reasonText) {
  if (status === 429) return true;
  if (status >= 500) return true;
  if (status === 408) return true;
  const text = String(reasonText || '');
  if (/超时|timeout|网络|限流|429|临时|稍后/.test(text)) return true;
  return false;
}

/* 返回 true 表示本次失败把线路推入熔断 */
function markFailure(pid, reason) {
  const threshold = runtime.getConfigNum('failThreshold', 3);
  const cooldownMs = runtime.getConfigNum('cooldownMs', 300000);
  const row = getDb().prepare('SELECT * FROM provider_health WHERE provider_id=?').get(pid);
  const prev = row ? row.fail_count : 0;
  const count = prev + 1;
  if (count < threshold) {
    getDb().prepare(`UPDATE provider_health SET fail_count=?,state='active',last_fail_at=?,last_fail_reason=? WHERE provider_id=?`)
      .run(count, Date.now(), String(reason).slice(0, 300), pid);
    return false;
  }
  getDb().prepare(`UPDATE provider_health SET fail_count=?,state='cooldown',cooldown_until=?,
    last_fail_at=?,last_fail_reason=? WHERE provider_id=?`).run(count, Date.now() + cooldownMs,
    Date.now(), String(reason).slice(0, 300), pid);
  const prow = getDb().prepare('SELECT label FROM providers WHERE id=?').get(pid);
  const label = prow ? prow.label : pid;
  runtime.alert('warn', 'provider_cooldown',
    '线路「' + label + '」连续失败 ' + count + ' 次，暂时停用 ' + Math.round(cooldownMs / 60000) + ' 分钟，已切换备用线路',
    { providerId: pid, detail: { reason: String(reason).slice(0, 300) } });
  return true;
}

function healthList() {
  const rows = getDb().prepare(`SELECT ph.*, p.label, p.model_name FROM provider_health ph
    LEFT JOIN providers p ON p.id=ph.provider_id ORDER BY ph.last_fail_at DESC`).all();
  return rows.map((r) => ({
    providerId: r.provider_id, label: r.label || '已删除', modelName: r.model_name || '',
    state: r.state, failCount: r.fail_count, cooldownUntil: r.cooldown_until,
    lastFailAt: r.last_fail_at, lastFailReason: r.last_fail_reason, lastSuccessAt: r.last_success_at,
  }));
}

module.exports = { resolveProvider, markSuccess, markFailure, isRetryable, isProviderUsable, healthList };
