'use strict';

const { getDb } = require('./schema');
const { id: newId } = require('./crypto');

function json(value, fallback) {
  if (value == null || value === '') return fallback;
  try { return JSON.parse(value); } catch (err) { return fallback; }
}
function pack(value) { return JSON.stringify(value == null ? null : value); }

/* ------------------------------ 用户 ------------------------------ */
function createUser({ email, passwordHash, salt, role }) {
  const d = getDb();
  const uid = newId('u');
  d.prepare(`INSERT INTO users(id,email,password_hash,salt,role,created_at) VALUES(?,?,?,?,?,?)`)
    .run(uid, email, passwordHash, salt, role || 'user', Date.now());
  d.prepare(`INSERT INTO preferences(user_id,updated_at) VALUES(?,?)`).run(uid, Date.now());
  d.prepare(`INSERT INTO routing(user_id) VALUES(?)`).run(uid);
  return userById(uid);
}
function userById(uid) { return getDb().prepare('SELECT * FROM users WHERE id=?').get(uid) || null; }
function userByEmail(email) { return getDb().prepare('SELECT * FROM users WHERE email=?').get(String(email).toLowerCase()) || null; }
function listUsers() {
  return getDb().prepare(`SELECT u.id,u.email,u.role,u.created_at,u.status,u.failed_logins,u.locked_until,
    (SELECT COUNT(*) FROM projects p WHERE p.user_id=u.id) AS project_count
    FROM users u ORDER BY u.created_at DESC`).all().map((r) => ({
      id: r.id, email: r.email, role: r.role, createdAt: r.created_at, status: r.status,
      failedLogins: r.failed_logins, lockedUntil: r.locked_until, projectCount: r.project_count,
    }));
}
function setUserLock(uid, failed, until) {
  getDb().prepare('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?').run(failed, until, uid);
}
function setUserStatus(uid, status) { getDb().prepare('UPDATE users SET status=? WHERE id=?').run(status, uid); }

/* ------------------------------ 会话 ------------------------------ */
function createSession(token, uid, expiresAt) {
  getDb().prepare('INSERT INTO sessions(token,user_id,expires_at,created_at) VALUES(?,?,?,?)')
    .run(token, uid, expiresAt, Date.now());
}
function sessionExists(token) {
  const row = getDb().prepare('SELECT expires_at FROM sessions WHERE token=?').get(token);
  return !!row && row.expires_at > Date.now();
}
function deleteSession(token) { getDb().prepare('DELETE FROM sessions WHERE token=?').run(token); }
function deleteSessionsOf(uid) { getDb().prepare('DELETE FROM sessions WHERE user_id=?').run(uid); }
function purgeExpiredSessions() { getDb().prepare('DELETE FROM sessions WHERE expires_at<=?').run(Date.now()); }

/* ------------------------------ 偏好 ------------------------------ */
function getPrefs(uid) {
  const r = getDb().prepare('SELECT * FROM preferences WHERE user_id=?').get(uid);
  if (!r) return null;
  return {
    defaultGenre: r.default_genre, defaultLength: r.default_length, defaultPerson: r.default_person,
    ideaCount: r.idea_count, askStyleSample: !!r.ask_style_sample, temperature: r.temperature, theme: r.theme,
  };
}
function updatePrefs(uid, patch) {
  const cur = getPrefs(uid) || {};
  const v = { ...cur, ...patch };
  getDb().prepare(`UPDATE preferences SET default_genre=?,default_length=?,default_person=?,idea_count=?,
    ask_style_sample=?,temperature=?,theme=?,updated_at=? WHERE user_id=?`).run(
    v.defaultGenre, v.defaultLength, v.defaultPerson, v.ideaCount,
    v.askStyleSample ? 1 : 0, v.temperature, v.theme, Date.now(), uid);
  return getPrefs(uid);
}

/* ------------------------------ 服务商 ------------------------------ */
function providerRow(r) {
  if (!r) return null;
  return {
    id: r.id, label: r.label, baseUrl: r.base_url, modelName: r.model_name,
    keyHint: r.key_hint, isDefault: !!r.is_default, createdAt: r.created_at,
  };
}
function listProviders(uid) {
  return getDb().prepare('SELECT * FROM providers WHERE user_id=? ORDER BY created_at ASC').all(uid).map(providerRow);
}
function providerById(uid, pid) {
  return providerRow(getDb().prepare('SELECT * FROM providers WHERE id=? AND user_id=?').get(pid, uid));
}
function providerRecord(uid, pid) {
  return getDb().prepare('SELECT * FROM providers WHERE id=? AND user_id=?').get(pid, uid) || null;
}
function countProviders(uid) {
  return getDb().prepare('SELECT COUNT(*) AS n FROM providers WHERE user_id=?').get(uid).n;
}
function insertProvider(uid, data) {
  const d = getDb();
  const pid = newId('pv');
  const first = countProviders(uid) === 0;
  d.prepare(`INSERT INTO providers(id,user_id,label,base_url,model_name,api_key_cipher,key_hint,is_default,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(pid, uid, data.label, data.baseUrl, data.modelName,
    data.apiKeyCipher, data.keyHint, first ? 1 : 0, Date.now());
  if (first) d.prepare(`INSERT OR IGNORE INTO provider_health(provider_id) VALUES(?)`).run(pid);
  return providerById(uid, pid);
}
function updateProvider(uid, pid, patch) {
  const sets = [];
  const args = [];
  const map = {
    label: 'label', baseUrl: 'base_url', modelName: 'model_name',
    apiKeyCipher: 'api_key_cipher', keyHint: 'key_hint', isDefault: 'is_default',
  };
  for (const [k, col] of Object.entries(map)) {
    if (patch[k] !== undefined) { sets.push(col + '=?'); args.push(patch[k]); }
  }
  if (!sets.length) return providerById(uid, pid);
  args.push(pid, uid);
  getDb().prepare(`UPDATE providers SET ${sets.join(',')} WHERE id=? AND user_id=?`).run(...args);
  return providerById(uid, pid);
}
function deleteProvider(uid, pid) {
  getDb().prepare('DELETE FROM providers WHERE id=? AND user_id=?').run(pid, uid);
  getDb().prepare('DELETE FROM provider_health WHERE provider_id=?').run(pid);
}
function clearDefault(uid) { getDb().prepare('UPDATE providers SET is_default=0 WHERE user_id=?').run(uid); }
function setDefault(uid, pid) {
  getDb().prepare('UPDATE providers SET is_default=1 WHERE id=? AND user_id=?').run(pid, uid);
}
function defaultProviderRecord(uid) {
  return getDb().prepare('SELECT * FROM providers WHERE user_id=? ORDER BY is_default DESC, created_at ASC LIMIT 1').get(uid) || null;
}

/* ------------------------------ 路由 ------------------------------ */
const ROUTE_TASKS = ['ideas', 'genre', 'writingPrompt', 'style', 'draft'];
const ROUTE_COL = { ideas: 'ideas', genre: 'genre', writingPrompt: 'writing_prompt', style: 'style', draft: 'draft' };
function getRouting(uid) {
  const r = getDb().prepare('SELECT * FROM routing WHERE user_id=?').get(uid);
  if (!r) return Object.fromEntries(ROUTE_TASKS.map((t) => [t, '']));
  return Object.fromEntries(ROUTE_TASKS.map((t) => [t, r[ROUTE_COL[t]] || '']));
}
function updateRouting(uid, patch) {
  const cur = getRouting(uid);
  const v = { ...cur };
  for (const t of ROUTE_TASKS) if (patch[t] !== undefined) v[t] = patch[t];
  getDb().prepare(`UPDATE routing SET ideas=?,genre=?,writing_prompt=?,style=?,draft=? WHERE user_id=?`)
    .run(v.ideas, v.genre, v.writingPrompt, v.style, v.draft, uid);
  return getRouting(uid);
}

module.exports = {
  json, pack,
  createUser, userById, userByEmail, listUsers, setUserLock, setUserStatus,
  createSession, sessionExists, deleteSession, deleteSessionsOf, purgeExpiredSessions,
  getPrefs, updatePrefs,
  listProviders, providerById, providerRecord, countProviders, insertProvider, updateProvider,
  deleteProvider, clearDefault, setDefault, defaultProviderRecord,
  getRouting, updateRouting, ROUTE_TASKS,
};
