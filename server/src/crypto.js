'use strict';

const crypto = require('node:crypto');
const { CONFIG } = require('./config');

/* 主密钥统一派生为 32 字节，APP_SECRET 任意长度都能用 */
const KEY = crypto.createHash('sha256').update(Buffer.from(CONFIG.appSecret, 'utf8')).digest();

/* API Key：AES-256-GCM 加密，随机 IV，密文带认证标签 */
function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain || ''), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, enc].map((b) => b.toString('base64')).join('.');
}

function decryptSecret(payload) {
  const parts = String(payload || '').split('.');
  if (parts.length !== 3) throw new Error('密钥密文格式不对');
  const [iv, tag, enc] = parts.map((x) => Buffer.from(x, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function keyHint(plain) {
  const k = String(plain || '');
  if (k.length <= 4) return 'sk-…' + k;
  return k.slice(0, 3) + '…' + k.slice(-4);
}

/* 密码：PBKDF2 加随机盐，只存散列 */
function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(String(password), salt, 120000, 32, 'sha256').toString('hex');
}

function newSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function verifyPassword(password, salt, expected) {
  const got = hashPassword(password, salt);
  const a = Buffer.from(got, 'hex');
  const b = Buffer.from(String(expected || ''), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* 会话令牌：HMAC 签名，payload 里只放 userId 和过期时间，不含密钥 */
function signSession(userId, expiresAt) {
  const payload = Buffer.from(JSON.stringify({ u: userId, e: expiresAt })).toString('base64url');
  const sig = crypto.createHmac('sha256', KEY).update(payload).digest('base64url');
  return payload + '.' + sig;
}

function verifySession(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', KEY).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.u || !data.e || Date.now() > data.e) return null;
    return { userId: data.u, expiresAt: data.e };
  } catch (err) {
    return null;
  }
}

function id(prefix) {
  return prefix + '_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

module.exports = {
  encryptSecret, decryptSecret, keyHint,
  hashPassword, newSalt, verifyPassword,
  signSession, verifySession, id,
};
