'use strict';

const store = require('../store');
const { readJson, sendJson, fail, requireUser, setSessionCookie, clearSessionCookie,
  rateLimitRegister, currentUser } = require('../http');
const cryptoUtil = require('../crypto');
const { CONFIG } = require('../config');
const runtime = require('../runtime');

/* /api/auth/* */
async function register(req, res) {
  rateLimitRegister(req);
  const body = await readJson(req);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, '邮箱格式不对', 'bad_email');
  if (password.length < 6) fail(400, '密码至少 6 位', 'short_password');
  if (store.userByEmail(email)) fail(409, '这个邮箱已经注册过，直接登录', 'email_taken');
  const salt = cryptoUtil.newSalt();
  const user = store.createUser({
    email, salt, passwordHash: cryptoUtil.hashPassword(password, salt), role: 'user',
  });
  const token = issueSession(res, user.id);
  runtime.log('info', 'register', { userId: user.id });
  sendJson(res, 200, { ok: true, user: publicUser(user), token });
}

async function login(req, res) {
  const body = await readJson(req);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const user = store.userByEmail(email);
  const now = Date.now();
  if (user && user.locked_until > now) {
    fail(429, '尝试次数过多，账号暂时锁定，请 ' + Math.ceil((user.locked_until - now) / 60000) + ' 分钟后再试', 'locked');
  }
  if (!user || !cryptoUtil.verifyPassword(password, user.salt, user.password_hash)) {
    if (user) {
      const count = user.failed_logins + 1;
      const lock = count >= 5 ? now + 15 * 60 * 1000 : 0;
      store.setUserLock(user.id, count, lock);
    }
    runtime.log('warn', 'login_failed', { userId: user ? user.id : null, detail: { email } });
    fail(401, user ? '密码不正确' : '没有这个邮箱的账号，先注册', 'bad_credentials');
  }
  store.setUserLock(user.id, 0, 0);
  const token = issueSession(res, user.id);
  runtime.log('info', 'login', { userId: user.id });
  sendJson(res, 200, { ok: true, user: publicUser(user), token });
}

function issueSession(res, uid) {
  const expiresAt = Date.now() + CONFIG.sessionTtlMs;
  const token = cryptoUtil.signSession(uid, expiresAt);
  store.createSession(token, uid, expiresAt);
  setSessionCookie(res, token);
  return token;
}

function publicUser(u) { return { id: u.id, email: u.email, role: u.role, createdAt: u.created_at }; }

function logout(req, res) {
  const user = currentUser(req);
  if (user) store.deleteSession(user.sessionToken);
  clearSessionCookie(res);
  sendJson(res, 200, { ok: true });
}

function me(req, res) {
  const user = requireUser(req);
  sendJson(res, 200, { ok: true, user: publicUser(user) });
}

/* /api/settings/preferences */
async function getPreferences(req, res) {
  const user = requireUser(req);
  sendJson(res, 200, { ok: true, preferences: store.getPrefs(user.id) });
}
async function putPreferences(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const allowed = {};
  for (const k of ['defaultGenre', 'defaultLength', 'defaultPerson', 'ideaCount', 'askStyleSample', 'temperature', 'theme']) {
    if (body[k] !== undefined) allowed[k] = body[k];
  }
  if (allowed.defaultLength !== undefined) {
    const n = Number(allowed.defaultLength);
    if (!Number.isFinite(n) || n < 200 || n > 20000) fail(400, '字数档要在 200 到 20000 之间', 'bad_length');
    allowed.defaultLength = Math.round(n);
  }
  if (allowed.ideaCount !== undefined) {
    const n = Number(allowed.ideaCount);
    if (![3, 4, 5].includes(n)) fail(400, '灵感方向个数只能是 3、4、5', 'bad_count');
    allowed.ideaCount = n;
  }
  if (allowed.temperature !== undefined) {
    const n = Number(allowed.temperature);
    if (!Number.isFinite(n) || n < 0.3 || n > 1.1) fail(400, '风格值要在 0.3 到 1.1 之间', 'bad_temperature');
    allowed.temperature = n;
  }
  sendJson(res, 200, { ok: true, preferences: store.updatePrefs(user.id, allowed) });
}

/* /api/account/* */
async function changeEmail(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const email = String(body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, '邮箱格式不对', 'bad_email');
  if (!cryptoUtil.verifyPassword(String(body.password || ''), user.salt, user.password_hash)) {
    fail(403, '当前密码不正确', 'bad_password');
  }
  const exists = store.userByEmail(email);
  if (exists && exists.id !== user.id) fail(409, '这个邮箱已被使用', 'email_taken');
  require('../schema').getDb().prepare('UPDATE users SET email=? WHERE id=?').run(email, user.id);
  sendJson(res, 200, { ok: true, user: publicUser(store.userById(user.id)) });
}
async function changePassword(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  if (!cryptoUtil.verifyPassword(String(body.oldPassword || ''), user.salt, user.password_hash)) {
    fail(403, '旧密码不正确', 'bad_old_password');
  }
  const next = String(body.newPassword || '');
  if (next.length < 6) fail(400, '新密码至少 6 位', 'short_password');
  const salt = cryptoUtil.newSalt();
  require('../schema').getDb().prepare('UPDATE users SET salt=?,password_hash=? WHERE id=?')
    .run(salt, cryptoUtil.hashPassword(next, salt), user.id);
  store.deleteSessionsOf(user.id);
  clearSessionCookie(res);
  sendJson(res, 200, { ok: true, message: '密码已修改，请重新登录' });
}
function accountStats(req, res) {
  const user = requireUser(req);
  const repo = require('../repo');
  sendJson(res, 200, {
    ok: true,
    stats: {
      createdAt: user.created_at,
      projectCount: repo.countProjects(user.id),
      draftCount: repo.countDraftsOfUser(user.id),
      workCount: require('../schema').getDb().prepare('SELECT COUNT(*) AS n FROM works WHERE user_id=?').get(user.id).n,
    },
  });
}
async function deleteAccount(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  if (String(body.confirmEmail || '').trim().toLowerCase() !== user.email) {
    fail(400, '确认邮箱与账号邮箱不一致', 'confirm_mismatch');
  }
  const d = require('../schema').getDb();
  d.prepare('DELETE FROM users WHERE id=?').run(user.id);
  clearSessionCookie(res);
  runtime.log('warn', 'account_deleted', { userId: user.id });
  sendJson(res, 200, { ok: true });
}

module.exports = {
  register, login, logout, me,
  getPreferences, putPreferences,
  changeEmail, changePassword, accountStats, deleteAccount,
};
