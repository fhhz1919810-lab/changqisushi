'use strict';

const readline = require('node:readline');
const { getDb } = require('./schema');
const store = require('./store');
const cryptoUtil = require('./crypto');
const { CONFIG } = require('./config');

const email = String(process.env.ADMIN_EMAIL || 'admin@example.com').trim().toLowerCase();

function prompt(question, hide) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    if (hide) {
      rl.stdoutMuted = true;
      rl._writeToOutput = () => {};
    }
    rl.question(question, (answer) => { rl.close(); resolve(answer); });
  });
}

async function main() {
  const db = getDb();
  const existing = store.userByEmail(email);
  const password = await prompt('管理员密码（至少 8 位）：', true);
  if (password.length < 8) { console.error('密码太短'); process.exit(1); }
  const salt = cryptoUtil.newSalt();
  if (existing) {
    db.prepare('UPDATE users SET password_hash=?,salt=?,role=?,status=? WHERE id=?')
      .run(cryptoUtil.hashPassword(password, salt), salt, 'admin', 'active', existing.id);
    console.log('已把 ' + email + ' 设为管理员并更新密码');
  } else {
    store.createUser({ email, salt, passwordHash: cryptoUtil.hashPassword(password, salt), role: 'admin' });
    console.log('已创建管理员：' + email);
  }
  console.log('端口：' + CONFIG.port);
}

main();
