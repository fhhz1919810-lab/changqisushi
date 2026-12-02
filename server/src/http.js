'use strict';

const { CONFIG } = require('./config');
const store = require('./store');
const authCrypto = require('./crypto');

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || 'error';
  }
}
function fail(status, message, code) { throw new HttpError(status, message, code); }

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > (maxBytes || 2 * 1024 * 1024)) {
        reject(new HttpError(413, '请求体过大', 'too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try {
    const value = JSON.parse(raw.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      fail(400, '请求体必须是 JSON 对象', 'bad_body');
    }
    return value;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail(400, '请求体不是合法 JSON', 'bad_json');
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function setSessionCookie(res, token) {
  const maxAge = Math.floor(CONFIG.sessionTtlMs / 1000);
  res.setHeader('Set-Cookie',
    `${CONFIG.cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie',
    `${CONFIG.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

/* 从请求里解析出当前用户；会话在数据库里可撤销，签名校验防伪造 */
function currentUser(req) {
  const cookies = parseCookies(req);
  const token = cookies[CONFIG.cookieName];
  if (!token) return null;
  const payload = authCrypto.verifySession(token);
  if (!payload || !store.sessionExists(token)) return null;
  const user = store.userById(payload.userId);
  if (!user || user.status !== 'active') return null;
  return { ...user, sessionToken: token };
}

function requireUser(req) {
  const user = currentUser(req);
  if (!user) fail(401, '请先登录', 'unauthorized');
  return user;
}
function requireAdmin(req) {
  const user = requireUser(req);
  if (user.role !== 'admin') fail(403, '需要管理员权限', 'forbidden');
  return user;
}

const registerAttempts = new Map();
function rateLimitRegister(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const arr = (registerAttempts.get(ip) || []).filter((t) => now - t < CONFIG.registerWindowMs);
  if (arr.length >= CONFIG.registerMaxPerIp) fail(429, '这个地址注册太频繁，稍后再试', 'rate_limited');
  arr.push(now);
  registerAttempts.set(ip, arr);
}

module.exports = {
  sendJson, HttpError, fail, readBody, readJson, parseCookies,
  setSessionCookie, clearSessionCookie, currentUser, requireUser, requireAdmin, rateLimitRegister,
};
