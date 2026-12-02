'use strict';

const path = require('node:path');
const fs = require('node:fs');

const SERVER_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(SERVER_DIR, 'data');

function loadDotEnv() {
  const file = path.join(SERVER_DIR, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const eq = text.indexOf('=');
    if (eq < 0) continue;
    const key = text.slice(0, eq).trim();
    const value = text.slice(eq + 1).trim();
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}
loadDotEnv();

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const APP_SECRET = process.env.APP_SECRET || '';
if (!APP_SECRET && process.env.NODE_ENV === 'production') {
  throw new Error('生产环境必须设置 APP_SECRET（至少 32 位随机字符串）');
}
if (!APP_SECRET) {
  console.warn('[warn] 未设置 APP_SECRET，本次启动使用临时密钥；重启后已存的 API Key 将无法解密。写入 .env 可固定。');
}

const CONFIG = {
  port: Number(process.env.PORT || 8787),
  host: process.env.HOST || '127.0.0.1',
  dbPath: path.join(DATA_DIR, 'writing.db'),
  appSecret: APP_SECRET || require('node:crypto').randomBytes(32).toString('hex'),
  sessionTtlMs: (Number(process.env.SESSION_TTL_HOURS || 72)) * 3600 * 1000,
  cookieName: 'ws_session',
  adminEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
  registerWindowMs: 3600 * 1000,
  registerMaxPerIp: 15,
  defaults: {
    retryPerRequest: 2,
    retryBaseMs: 1000,
    failThreshold: 3,
    cooldownMs: 5 * 60 * 1000,
    probeTimeoutMs: 15000,
    requestTimeoutMs: 120000,
    streamTimeoutMs: 180000,
  },
};

module.exports = { CONFIG, SERVER_DIR, DATA_DIR };
