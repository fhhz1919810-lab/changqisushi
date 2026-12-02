'use strict';

/* ===================================================================
   写作辅助 · 前端实现
   数据保存在服务端：登录用 Cookie 会话，服务商 Key 只存服务端，
   模型请求经服务端代理发送。localStorage 只作离线缓存。
   =================================================================== */

const DB_KEY = 'writingSite.v1';
const API_BASE = '';

async function api(path, opts) {
  const options = { credentials: 'same-origin', ...(opts || {}) };
  if (options.body !== undefined && typeof options.body !== 'string') {
    options.headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(API_BASE + path, options);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (err) { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(json.reason || json.message || ('请求失败（' + res.status + '）'));
    err.status = res.status;
    err.code = json.code;
    throw err;
  }
  return json;
}

/* ------------------------- 基础工具 ------------------------- */

function uid(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function icon(name, cls) {
  if (!name) return '';
  return '<svg class="ic ' + (cls || '') + '" aria-hidden="true"><use href="#i-' + esc(name) + '"></use></svg>';
}

function el(html) {
  const box = document.createElement('div');
  box.innerHTML = html.trim();
  return box.firstElementChild;
}

function countChars(text) {
  return String(text || '').replace(/\s/g, '').length;
}

function fmtNum(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fmtDate(ts) {
  const d = new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function fmtAgo(ts) {
  const diff = Date.now() - ts;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
  if (diff < 30 * 86400000) return Math.floor(diff / 86400000) + ' 天前';
  return fmtDate(ts).slice(0, 10);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* 关键词重合率：用于灵感方向去重 */
function keywords(text) {
  const stop = new Set(['这个', '那个', '一个', '我们', '他们', '可以', '没有', '什么', '自己', '已经', '进行', '通过', '其中', '一些', '这样', '那样', '不是', '就是', '而且', '但是']);
  const words = String(text || '').toLowerCase().match(/[a-z0-9]+|[一-龥]{2,4}/g) || [];
  const set = new Set();
  for (const w of words) {
    if (stop.has(w)) continue;
    set.add(w);
  }
  return set;
}

function overlapRate(a, b) {
  const ka = keywords(a);
  const kb = keywords(b);
  if (!ka.size || !kb.size) return 0;
  let hit = 0;
  for (const k of ka) if (kb.has(k)) hit += 1;
  return hit / Math.min(ka.size, kb.size);
}

/* 文本抽样：素材取开头/中段/结尾，文风样本按更长的额度 */
function sampleText(text, mode) {
  const src = String(text || '');
  const cfg = mode === 'style'
    ? { limit: 8000, head: 4000, mid: 2000, tail: 2000 }
    : { limit: 8000, head: 3000, mid: 3000, tail: 2000 };
  if (src.length <= cfg.limit) {
    return { text: src, sampled: false, used: src.length, total: src.length };
  }
  const midStart = Math.floor(Math.random() * Math.max(1, src.length - cfg.head - cfg.tail - cfg.mid)) + cfg.head;
  const parts = [
    src.slice(0, cfg.head),
    '…[略]…',
    src.slice(midStart, midStart + cfg.mid),
    '…[略]…',
    src.slice(src.length - cfg.tail),
  ];
  return { text: parts.join('\n'), sampled: true, used: cfg.head + cfg.mid + cfg.tail, total: src.length };
}

/* ------------------------- 数据层 ------------------------- */

function emptyDb() {
  return {
    version: 1,
    user: null,
    users: [],
    session: { userId: null },
    pendingIntent: null,
    providers: [],
    routing: { ideas: '', genre: '', writingPrompt: '', style: '', draft: '' },
    prefs: {
      defaultGenre: '散文',
      defaultLength: 1200,
      defaultPerson: '第一人称',
      ideaCount: 4,
      askStyleSample: true,
      temperature: 0.7,
      theme: 'system',
    },
    works: [],
    projects: [],
    drafts: [],
    feedback: [],
    lastProjectId: null,
  };
}

let db;
try {
  db = JSON.parse(localStorage.getItem(DB_KEY) || 'null') || emptyDb();
} catch (err) {
  db = emptyDb();
}
for (const [k, v] of Object.entries(emptyDb())) if (db[k] === undefined) db[k] = v;

let saveTimer = null;
let syncing = false;
let syncAgain = false;

function stateSnapshot() {
  return {
    providers: db.providers,
    routing: db.routing,
    prefs: db.prefs,
    works: db.works,
    projects: db.projects,
    drafts: db.drafts,
    feedback: db.feedback,
  };
}

async function pushState() {
  if (!requireLogin() || syncing) {
    if (syncing) syncAgain = true;
    return;
  }
  syncing = true;
  try {
    await api('/api/state', { method: 'PUT', body: stateSnapshot() });
    syncAgain = false;
    setSyncStatus('saved');
  } catch (err) {
    setSyncStatus('error', err.message);
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; pushState(); }
  }
}

let syncStatus = 'idle';
let syncStatusAt = 0;
function setSyncStatus(status, reason) {
  syncStatus = status;
  syncStatusAt = Date.now();
  syncReason = reason || '';
  document.dispatchEvent(new CustomEvent('sync-status', { detail: { status, reason: syncReason } }));
}
let syncReason = '';

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
    pushState();
  }, 120);
}
function saveNow() {
  clearTimeout(saveTimer);
  localStorage.setItem(DB_KEY, JSON.stringify(db));
  pushState();
}

function syncLabel() {
  if (syncStatus === 'saving') return '正在保存…';
  if (syncStatus === 'error') return '保存失败：' + syncReason;
  if (syncStatus === 'saved') return '已保存到服务器 · ' + fmtDate(syncStatusAt).slice(11);
  return '数据保存在服务器';
}

async function loadFromServer() {
  const data = await api('/api/state');
  const s = data.state;
  db.user = s.user;
  db.providers = s.providers || [];
  db.routing = { ...db.routing, ...(s.routing || {}) };
  db.prefs = { ...db.prefs, ...(s.prefs || {}) };
  db.works = s.works || [];
  db.projects = s.projects || [];
  db.drafts = s.drafts || [];
  db.feedback = s.feedback || [];
  localStorage.setItem(DB_KEY, JSON.stringify(db));
  setSyncStatus('saved');
}

function currentUser() {
  return db.user || null;
}

function requireLogin() {
  return !!currentUser();
}

/* 密码散列只在兼容旧本地缓存时保留，登录校验已交给服务端 */
async function hashPassword(password, salt) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' },
    baseKey, 256,
  );
  return Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function registerUser(email, password) {
  const data = await api('/api/auth/register', { method: 'POST', body: { email, password } });
  db.user = data.user;
  await loadFromServer();
  return db.user;
}

async function loginUser(email, password) {
  const data = await api('/api/auth/login', { method: 'POST', body: { email, password } });
  db.user = data.user;
  await loadFromServer();
  return db.user;
}

async function logoutUser() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (err) { /* 会话失效也要清本地 */ }
  db.user = null;
  db.session.userId = null;
  db.providers = [];
  db.projects = [];
  db.works = [];
  db.drafts = [];
  db.feedback = [];
  saveNow();
  authMode = 'login';
}

/* ------------------------- 服务商与模型调用 ------------------------- */

function keyHint(key) {
  const k = String(key || '');
  if (k.length <= 4) return 'sk-…' + k;
  return k.slice(0, 3) + '…' + k.slice(-4);
}

function providerById(id) {
  return db.providers.find((p) => p.id === id) || null;
}

function defaultProvider() {
  return db.providers.find((p) => p.isDefault) || db.providers[0] || null;
}

/* 任务级分配：未单独指定时回落到默认服务商 */
function providerForTask(task) {
  const id = db.routing[task];
  if (id && providerById(id)) return providerById(id);
  return defaultProvider();
}

function normalizeBaseUrl(url) {
  let u = String(url || '').trim().replace(/\/+$/, '');
  return u;
}

class LlmError extends Error {
  constructor(message, reason) {
    super(message);
    this.reason = reason || message;
  }
}

async function callChat(task, messages, opts) {
  const data = await api('/api/chat', {
    method: 'POST',
    body: {
      task, messages, maxTokens: opts.maxTokens,
      temperature: opts.temperature ?? db.prefs.temperature,
      stream: false,
    },
  });
  if (!data.ok) throw new LlmError(data.reason || '模型调用失败', data.reason || '模型调用失败');
  return { content: data.content, ms: data.ms || 0, modelName: data.modelName };
}

/* 一次非流式对话：经服务端代理，Key 不进入浏览器 */
async function chatOnce(provider, messages, opts) {
  return callChat(opts && opts.task || 'draft', messages, opts || {});
}

/* 流式对话：服务端代理 SSE，逐段回调增量文本 */
async function chatStream(provider, messages, opts) {
  const started = Date.now();
  const res = await fetch(API_BASE + '/api/chat', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      task: (opts && opts.task) || 'draft', messages, stream: true,
      maxTokens: opts.maxTokens, temperature: opts.temperature ?? db.prefs.temperature,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let reason = text;
    try { reason = JSON.parse(text).reason || text; } catch (err) { /* 原样展示 */ }
    throw new LlmError(reason, reason);
  }
  let full = '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop();
    for (const evt of events) {
      let event = '';
      let payload = '';
      for (const line of evt.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) payload = line.slice(5).trim();
      }
      if (!payload || event === 'ping') continue;
      let obj;
      try { obj = JSON.parse(payload); } catch (err) { continue; }
      if (event === 'error') throw new LlmError(obj.reason || '生成失败', obj.reason || '生成失败');
      if (event === 'delta') {
        const delta = obj.text || '';
        if (delta) { full += delta; if (opts.onDelta) opts.onDelta(delta, full); }
      }
      if (event === 'done' && obj.content) full = obj.content;
    }
  }
  if (!full.trim()) throw new LlmError('没有收到正文', '流式返回为空，换一个模型试试');
  return { content: full, ms: Date.now() - started };
}

/* JSON 任务：解析失败自动重试一次，第二次仍失败给出可读错误 */
async function chatJson(provider, messages, validate, opts) {
  const first = await chatOnce(provider, messages, { ...opts, json: true });
  const parsed = tryParseJson(first.content);
  const checked = parsed.ok ? validate(parsed.value) : { ok: false, errors: ['返回的不是合法 JSON'] };
  if (parsed.ok && checked.ok) return { value: checked.value, ms: first.ms, attempts: 1 };

  const retryMsg = messages.concat([
    { role: 'assistant', content: first.content },
    {
      role: 'user',
      content: '上一次输出有问题：' + checked.errors.join('；') +
        '。请重新输出，只输出修正后的 JSON 对象，不要 markdown 代码块，不要解释。',
    },
  ]);
  const second = await chatOnce(provider, retryMsg, { ...opts, json: true });
  const parsed2 = tryParseJson(second.content);
  const checked2 = parsed2.ok ? validate(parsed2.value) : { ok: false, errors: ['返回的不是合法 JSON'] };
  if (parsed2.ok && checked2.ok) return { value: checked2.value, ms: first.ms + second.ms, attempts: 2 };
  throw new LlmError(
    '模型输出格式不符合要求',
    '重试一次后仍然失败：' + checked2.errors.join('；') + '。可以换一个模型或稍后再试。',
  );
}

function tryParseJson(raw) {
  const text = String(raw || '').trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim();
  try {
    const value = JSON.parse(text);
    if (value === null || typeof value !== 'object') return { ok: false };
    return { ok: true, value };
  } catch (err) {
    return { ok: false };
  }
}

const T0 = '你是一名资深中文写作教练与选题策划。你只输出严格合法的 JSON，不带 markdown 代码块、不带任何解释文字。全部内容使用简体中文。不要写正文，除非任务明确要求生成正文。';

function asArray(v, min, max, label) {
  const errors = [];
  if (!Array.isArray(v)) return { value: [], errors: [label + ' 不是数组'] };
  let out = v.map((x) => (typeof x === 'string' ? x.trim() : (x && typeof x === 'object' ? x : null))).filter(Boolean);
  if (out.length < min) errors.push(label + ' 至少需要 ' + min + ' 条，实际 ' + out.length + ' 条');
  if (out.length > max) out = out.slice(0, max);
  return { value: out, errors };
}

function asString(v, label) {
  if (typeof v !== 'string' || !v.trim()) return { value: '', errors: [label + ' 为空'] };
  return { value: v.trim(), errors: [] };
}

/* T1 素材分析 */
function validateAnalysis(raw) {
  const errors = [];
  const themes = asArray(raw.themes, 3, 6, 'themes');
  const angles = asArray(raw.angles, 3, 5, 'angles');
  const emotion = asString(raw.emotion, 'emotion');
  const materials = asArray(raw.materials, 3, 6, 'materials');
  const risks = asArray(raw.risks, 1, 3, 'risks');
  errors.push(...themes.errors, ...angles.errors, ...emotion.errors, ...materials.errors, ...risks.errors);
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { themes: themes.value, angles: angles.value, emotion: emotion.value, materials: materials.value, risks: risks.value } };
}

/* T2 灵感方向 */
function validateCards(raw, want) {
  const errors = [];
  const list = Array.isArray(raw.cards) ? raw.cards : [];
  if (list.length < 3) errors.push('cards 至少 3 张，实际 ' + list.length + ' 张');
  const cards = [];
  list.slice(0, want).forEach((c, i) => {
    if (!c || typeof c !== 'object') { errors.push('第 ' + (i + 1) + ' 张卡片不是对象'); return; }
    const title = typeof c.title === 'string' ? c.title.trim() : '';
    const direction = typeof c.direction === 'string' ? c.direction.trim() : '';
    if (!title) errors.push('第 ' + (i + 1) + ' 张卡片缺少 title');
    if (!direction) errors.push('第 ' + (i + 1) + ' 张卡片缺少 direction');
    cards.push({
      title: title.slice(0, 24),
      direction,
      angle: String(c.angle || '').trim(),
      hook: String(c.hook || '').trim(),
      suggestedGenre: String(c.suggestedGenre || '').trim(),
      risk: String(c.risk || '').trim(),
    });
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { cards } };
}

/* T3 文体与长度 */
function validateGenres(raw) {
  const list = Array.isArray(raw.options) ? raw.options : [];
  const errors = [];
  if (list.length < 2) errors.push('options 至少 2 组，实际 ' + list.length + ' 组');
  const options = [];
  list.slice(0, 3).forEach((o, i) => {
    if (!o || typeof o !== 'object') { errors.push('第 ' + (i + 1) + ' 组不是对象'); return; }
    const genre = String(o.genre || '').trim();
    const length = Number(o.length);
    if (!genre) errors.push('第 ' + (i + 1) + ' 组缺少 genre');
    if (!Number.isFinite(length) || length < 200) errors.push('第 ' + (i + 1) + ' 组的 length 不是有效字数');
    options.push({ genre, length: Math.round(length) || 1200, why: String(o.why || '').trim() });
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { options } };
}

/* T4 写作提示词 */
function validateWritingPrompt(raw, targetLength) {
  const errors = [];
  const titles = asArray(raw.title, 1, 3, 'title');
  const coreIdea = asString(raw.coreIdea, 'coreIdea');
  const structure = Array.isArray(raw.structure) ? raw.structure : [];
  if (structure.length < 2) errors.push('structure 至少 2 段，实际 ' + structure.length + ' 段');
  const segs = [];
  structure.forEach((s, i) => {
    if (!s || typeof s !== 'object') { errors.push('第 ' + (i + 1) + ' 段不是对象'); return; }
    const words = Number(s.words);
    if (!Number.isFinite(words) || words <= 0) errors.push('第 ' + (i + 1) + ' 段缺少有效 words');
    segs.push({ section: String(s.section || '第' + (i + 1) + '段').trim(), goal: String(s.goal || '').trim(), words: Math.round(words) || 0 });
  });
  const mustInclude = asArray(raw.mustInclude, 3, 6, 'mustInclude');
  const avoid = asArray(raw.avoid, 3, 5, 'avoid');
  const hc = raw.hardConstraints && typeof raw.hardConstraints === 'object' ? raw.hardConstraints : {};
  errors.push(...titles.errors, ...coreIdea.errors, ...mustInclude.errors, ...avoid.errors);
  const sum = segs.reduce((a, s) => a + s.words, 0);
  if (targetLength && sum && Math.abs(sum - targetLength) / targetLength > 0.1) {
    errors.push('structure 各段字数合计 ' + sum + '，与目标 ' + targetLength + ' 偏差超过 10%');
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      title: titles.value.map((t) => String(t)),
      coreIdea: coreIdea.value,
      structure: segs,
      mustInclude: mustInclude.value.map((m) => String(m)),
      avoid: avoid.value.map((m) => String(m)),
      hardConstraints: {
        genre: String(hc.genre || '').trim(),
        person: String(hc.person || db.prefs.defaultPerson).trim(),
        tense: String(hc.tense || '过去').trim(),
        targetLength: Number(hc.targetLength) || targetLength || segs.reduce((a, s) => a + s.words, 0),
      },
    },
  };
}

/* T5 文风提示词 */
function validateStyle(raw) {
  const errors = [];
  const a = raw.analysis && typeof raw.analysis === 'object' ? raw.analysis : null;
  if (!a) errors.push('缺少 analysis 对象');
  const fields = ['sentenceLength', 'rhythm', 'person', 'diction', 'rhetoric', 'punctuation', 'taboo'];
  const analysis = {};
  if (a) {
    for (const f of fields) {
      const v = a[f];
      if (v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length)) errors.push('analysis.' + f + ' 为空');
      analysis[f] = Array.isArray(v) ? v.map(String) : String(v == null ? '' : v).trim();
    }
  }
  const stylePrompt = asString(raw.stylePrompt, 'stylePrompt');
  errors.push(...stylePrompt.errors);
  if (stylePrompt.value && stylePrompt.value.length < 80) errors.push('stylePrompt 太短，至少 80 字');
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { analysis, stylePrompt: stylePrompt.value } };
}

async function runTask(task, provider, messages, validate, opts) {
  if (!provider) throw new LlmError('还没有配置服务商', '先到服务商页面填一家 OpenAI 兼容接口');
  return chatJson(provider, [{ role: 'system', content: T0 }].concat(messages), validate, { ...opts, task });
}

/* 测试连接：由服务端用已保存的 Key 探活 */
async function testConnection(provider) {
  try {
    const data = await api('/api/providers/test/' + encodeURIComponent(provider.id), { method: 'POST' });
    return { ok: !!data.ok, ms: data.ms || 0, reason: data.reason || '' };
  } catch (err) {
    return { ok: false, ms: 0, reason: err.message };
  }
}

async function listModels(baseUrl, apiKey) {
  const q = '/api/providers/models?baseUrl=' + encodeURIComponent(baseUrl) + '&key=' + encodeURIComponent(apiKey || '');
  const data = await api(q);
  return data.models || [];
}

/* ------------------------- 会话状态机 ------------------------- */

const FLOW = ['DRAFT', 'IDEA_PENDING', 'IDEA_SELECTED', 'GENRE_SET', 'PROMPT_REVIEW', 'STYLE_PENDING', 'STYLE_READY', 'DRAFTING', 'FINAL'];

const LEGAL = {
  DRAFT: ['IDEA_PENDING'],
  IDEA_PENDING: ['IDEA_SELECTED'],
  IDEA_SELECTED: ['GENRE_SET'],
  GENRE_SET: ['PROMPT_REVIEW'],
  PROMPT_REVIEW: ['STYLE_PENDING'],
  STYLE_PENDING: ['STYLE_READY', 'DRAFTING'],
  STYLE_READY: ['DRAFTING'],
  DRAFTING: ['FINAL'],
  FINAL: ['DRAFTING'],
};

const STAGE_LABEL = {
  DRAFT: '想法', IDEA_PENDING: '灵感', IDEA_SELECTED: '灵感', GENRE_SET: '提示词',
  PROMPT_REVIEW: '提示词', STYLE_PENDING: '写作', STYLE_READY: '写作', DRAFTING: '写作', FINAL: '已定稿',
};

function progressOf(state) {
  const idx = FLOW.indexOf(state);
  return Math.round(((idx + 1) / FLOW.length) * 100);
}

function canMove(from, to) {
  return (LEGAL[from] || []).includes(to);
}

function move(project, to) {
  if (project.state === to) return project;
  if (!canMove(project.state, to)) {
    throw new Error('状态跳转非法：' + project.state + ' → ' + to);
  }
  project.state = to;
  project.updatedAt = Date.now();
  save();
  return project;
}

function createProject(ideaSeed) {
  const project = {
    id: uid('p'),
    title: (ideaSeed || '').trim() ? String(ideaSeed).trim().slice(0, 18) : '未命名创作',
    state: 'DRAFT',
    ideaSeed: (ideaSeed || '').trim() || null,
    workIds: [],
    analysis: null,
    currentIdea: null,
    excludedIdeas: [],
    genre: null,
    targetLength: db.prefs.defaultLength,
    writingPrompt: null,
    stylePrompt: null,
    styleAnalysis: null,
    styleWorkIds: [],
    finalDraftId: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  db.projects.unshift(project);
  db.lastProjectId = project.id;
  saveNow();
  return project;
}

function projectById(id) {
  return db.projects.find((p) => p.id === id) || null;
}

function draftsOf(projectId) {
  return db.drafts.filter((d) => d.projectId === projectId).sort((a, b) => a.version - b.version);
}

function addDraft(project, content, meta) {
  const version = draftsOf(project.id).length + 1;
  const draft = {
    id: uid('d'),
    projectId: project.id,
    version,
    content,
    wordCount: countChars(content),
    promptSnapshot: { writingPrompt: project.writingPrompt, stylePrompt: project.stylePrompt },
    providerId: meta.providerId,
    modelName: meta.modelName,
    ms: meta.ms || 0,
    rejected: false,
    rejectTags: [],
    rejectNote: null,
    createdAt: Date.now(),
  };
  db.drafts.push(draft);
  project.updatedAt = Date.now();
  saveNow();
  return draft;
}

function addFeedback(projectId, stage, tags, note) {
  const event = { id: uid('f'), projectId, stage, tags: tags.slice(), note: note || null, createdAt: Date.now() };
  db.feedback.push(event);
  save();
  return event;
}

function feedbackOf(projectId, stage) {
  return db.feedback.filter((f) => f.projectId === projectId && (!stage || f.stage === stage)).sort((a, b) => a.createdAt - b.createdAt);
}

/* ------------------------- 文件解析 ------------------------- */

let libLoading = {};

function loadScript(src) {
  if (libLoading[src]) return libLoading[src];
  libLoading[src] = new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = src;
    tag.onload = () => resolve(true);
    tag.onerror = () => { delete libLoading[src]; reject(new Error('脚本加载失败：' + src)); };
    document.head.appendChild(tag);
  });
  return libLoading[src];
}

async function parseFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.txt') || name.endsWith('.md') || name.endsWith('.markdown')) {
    return await file.text();
  }
  if (name.endsWith('.docx')) {
    await loadScript('vendor/mammoth.browser.min.js');
    if (!window.mammoth) throw new Error('docx 解析库没有加载成功');
    const arrayBuffer = await file.arrayBuffer();
    const result = await window.mammoth.extractRawText({ arrayBuffer });
    return result.value;
  }
  if (name.endsWith('.pdf')) {
    await loadScript('vendor/pdf.min.js');
    if (!window.pdfjsLib) throw new Error('PDF 解析库没有加载成功');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    const data = new Uint8Array(await file.arrayBuffer());
    const doc = await window.pdfjsLib.getDocument({ data }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((it) => it.str).join(''));
    }
    return pages.join('\n\n');
  }
  throw new Error('只支持 .txt .md .docx .pdf');
}

/* ------------------------- 主题 ------------------------- */

function applyTheme() {
  const mode = db.prefs.theme;
  const dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (db.prefs.theme === 'system') applyTheme();
});

/* ------------------------- 应用外壳与路由 ------------------------- */

const NAV = [
  { route: 'landing', label: '首页', icon: 'home' },
  { route: 'projects', label: '会话', icon: 'folder' },
  { route: 'works', label: '作品', icon: 'library_books' },
  { route: 'settings', label: '设置', icon: 'settings' },
];

const ui = {
  route: 'landing',
  params: {},
  busy: null,
  elapsed: {},
  errors: {},
  ms: {},
  editingPrompt: false,
  draftText: '',
  landingIdea: '',
};

const screens = {};
const actions = {};
const changes = {};

function resolveRoute(route, params) {
  if (!screens[route]) route = requireLogin() ? 'home' : 'landing';
  if (route !== 'login' && route !== 'landing' && !requireLogin()) {
    db.pendingIntent = JSON.stringify({ route, params: params || {} });
    saveNow();
    return { route: 'login', params: {} };
  }
  return { route, params: params || {} };
}

function routeHash(route, params) {
  return '#/' + route + (params && params.id ? '/' + params.id : '');
}

function setRoute(route, params) {
  const r = resolveRoute(route, params);
  ui.route = r.route;
  ui.params = r.params;
  location.hash = routeHash(r.route, r.params);
  renderAtTop();
}

window.addEventListener('hashchange', () => {
  const parsed = parseHash();
  const r = resolveRoute(parsed.route, parsed.params);
  if (r.route !== parsed.route || r.params.id !== parsed.params.id) location.hash = routeHash(r.route, r.params);
  if (r.route === ui.route && r.params.id === ui.params.id) return;
  ui.route = r.route;
  ui.params = r.params;
  renderAtTop();
});

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [route, id] = raw.split('/');
  if (route === 'providers') return { route: 'settings', params: { id: 'providers' } };
  return { route: screens[route] ? route : 'landing', params: id ? { id } : {} };
}

function render() {
  applyTheme();
  const fn = screens[ui.route] || screens.landing;
  const main = document.getElementById('main');
  main.innerHTML = fn();
  renderNav();
  bindDropZone();
}

function renderAtTop() {
  render();
  window.scrollTo(0, 0);
}

function renderNav() {
  const active = ui.route === 'promptReview' || ui.route === 'editor' ? 'projects' : ui.route;
  const rail = document.getElementById('rail');
  rail.innerHTML = '<div class="rail-brand">' + icon('auto_awesome') + '</div>' +
    NAV.map((n) =>
      '<button class="rail-item" data-nav="' + n.route + '" aria-current="' + (active === n.route) + '">' +
      icon(n.icon) + '<span>' + n.label + '</span></button>').join('');
  const bar = document.getElementById('tabbar');
  bar.innerHTML = NAV.map((n) =>
    '<button class="tabbar-item" data-nav="' + n.route + '" aria-current="' + (active === n.route) + '">' +
    '<span class="tabbar-ind">' + icon(n.icon, 'ic-sm') + '</span><span>' + n.label + '</span></button>').join('');
}

document.addEventListener('click', (ev) => {
  const navBtn = ev.target.closest('[data-nav]');
  if (navBtn) {
    setRoute(navBtn.getAttribute('data-nav'));
    return;
  }
  const sw = ev.target.closest('button[data-change]');
  if (sw && changes[sw.getAttribute('data-change')]) {
    changes[sw.getAttribute('data-change')](sw, ev);
    return;
  }
  const act = ev.target.closest('[data-act]');
  if (act) {
    const name = act.getAttribute('data-act');
    if (actions[name]) actions[name](act, ev);
    return;
  }
  if (!ev.target.closest('.menu-wrap')) closeMenus();
});

document.addEventListener('change', (ev) => {
  const act = ev.target.closest('[data-change]');
  if (act && changes[act.getAttribute('data-change')]) changes[act.getAttribute('data-change')](act, ev);
});

function appbar({ title, back, actions: acts }) {
  const left = back
    ? '<button class="icon-btn" data-act="goBack" title="返回">' + icon('arrow_back') + '</button>'
    : '';
  const right = (acts || []).map((a) =>
    '<button class="icon-btn" data-act="' + a.act + '" data-id="' + esc(a.id || '') + '" title="' + esc(a.title || '') + '">' +
    icon(a.icon) + '</button>').join('');
  return '<header class="appbar">' + left + '<h1 class="appbar-title">' + esc(title) + '</h1>' + right + '</header>';
}

function page(inner, wide) {
  return '<div class="page' + (wide ? ' page-wide' : '') + '">' + inner + '</div>';
}

function secTitle(ic, text) {
  return '<h2 class="sec-title title">' + icon(ic, 'ic-sm') + esc(text) + '</h2>';
}

const STEP_OF = {
  DRAFT: 1, IDEA_PENDING: 1, IDEA_SELECTED: 2, GENRE_SET: 3, PROMPT_REVIEW: 4,
  STYLE_PENDING: 4, STYLE_READY: 4, DRAFTING: 5, FINAL: 5,
};

function stepBar(state) {
  const total = 5;
  const step = STEP_OF[state] || 1;
  return '<div class="steps"><div class="steps-n">' + step + '</div><div class="min0">' +
    '<p class="title-sm">' + stepTitles[step] + '</p>' +
    '<div class="steps-i">' + Array.from({ length: total }, (_, i) =>
      '<i class="' + (i < step ? 'done' : '') + '"></i>').join('') + '</div>' +
    '</div><span class="spacer"></span><span class="badge step">第 ' + step + ' / ' + total + ' 步</span></div>';
}

const stepTitles = {
  1: '想法与灵感方向',
  2: '挑一个方向',
  3: '确认文体与篇幅',
  4: '写作提示词与文风',
  5: '生成正文',
};

/* ------------------------- 浮层：提示条 / 对话框 / 菜单 ------------------------- */

function toast(message, kind) {
  const old = document.querySelector('.snackbar');
  if (old) old.remove();
  const node = el('<div class="snackbar" role="status">' +
    icon(kind === 'error' ? 'error' : 'check_circle', 'ic-sm') + '<span>' + esc(message) + '</span></div>');
  document.getElementById('overlay').appendChild(node);
  setTimeout(() => node.remove(), kind === 'error' ? 5200 : 2600);
}

function dialog({ title, body, confirmText, cancelText, danger, onConfirm, width }) {
  const overlay = document.createElement('div');
  overlay.className = 'scrim';
  overlay.innerHTML = '<div class="dialog" role="dialog" aria-modal="true"' + (width ? ' style="width:min(' + width + 'px,100%)"' : '') + '>' +
    '<h3 class="headline">' + esc(title) + '</h3>' +
    '<div class="col">' + body + '</div>' +
    '<div class="dialog-actions">' +
    (cancelText === null ? '' : '<button class="btn btn-text" data-x="cancel">' + esc(cancelText || '取消') + '</button>') +
    '<button class="btn ' + (danger ? 'btn-err' : '') + '" data-x="ok">' + esc(confirmText || '确定') + '</button>' +
    '</div></div>';
  document.getElementById('overlay').appendChild(overlay);
  overlay.addEventListener('click', async (ev) => {
    const x = ev.target.closest('[data-x]');
    if (ev.target === overlay) { overlay.remove(); return; }
    if (!x) return;
    if (x.getAttribute('data-x') === 'cancel') { overlay.remove(); return; }
    if (!onConfirm) { overlay.remove(); return; }
    x.disabled = true;
    x.textContent = '处理中…';
    try {
      const keep = await onConfirm(overlay);
      if (!keep) overlay.remove();
    } catch (err) {
      x.disabled = false;
      x.textContent = confirmText || '确定';
      let box = overlay.querySelector('[data-x-error]');
      if (!box) {
        box = el('<p class="hint-err" data-x-error></p>');
        overlay.querySelector('.dialog-actions').before(box);
      }
      box.textContent = err.message || String(err);
    }
  });
  return overlay;
}

function confirmDialog(title, body, confirmText, onConfirm) {
  return dialog({ title, body, confirmText: confirmText || '确认', danger: true, onConfirm });
}

function closeMenus() {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
}

function openMenu(btn, items) {
  closeMenus();
  const wrap = btn.closest('.menu-wrap') || btn.parentElement;
  const menu = el('<div class="menu" role="menu">' + items.map((it, i) =>
    '<button data-menu="' + i + '" class="' + (it.danger ? 'danger' : '') + '">' + icon(it.icon, 'ic-sm') + esc(it.label) + '</button>').join('') + '</div>');
  menu.addEventListener('click', (ev) => {
    const hit = ev.target.closest('[data-menu]');
    if (!hit) return;
    closeMenus();
    items[Number(hit.getAttribute('data-menu'))].run();
  });
  wrap.appendChild(menu);
}

function busyWrap(key, label) {
  return '<div class="card card-tonal" data-busy="' + key + '"><div class="row"><span class="spin">' +
    icon('refresh', 'ic-sm') + '</span><span class="body">' + esc(label) +
    '</span><span class="spacer"></span><span class="label" data-elapsed="' + key + '">0.0s</span></div></div>';
}

function startTimer(key) {
  const started = Date.now();
  ui.elapsed[key] = setInterval(() => {
    const node = document.querySelector('[data-elapsed="' + key + '"]');
    if (node) node.textContent = ((Date.now() - started) / 1000).toFixed(1) + 's';
  }, 100);
  return () => {
    clearInterval(ui.elapsed[key]);
    delete ui.elapsed[key];
    return ((Date.now() - started) / 1000).toFixed(1);
  };
}

function fmtDur(ms) {
  return ms < 1000 ? Math.round(ms) + 'ms' : (ms / 1000).toFixed(1) + 's';
}

function errorCard(err, retryAct, retryId) {
  const reason = err && err.reason ? err.reason : (err && err.message) || String(err);
  return '<div class="banner err">' + icon('error', 'ic-sm') +
    '<div class="min0"><b>调用失败</b><br>' + esc(reason) + '</div>' +
    (retryAct ? '<button class="btn btn-text" data-act="' + retryAct + '" data-id="' + esc(retryId || '') + '">重试</button>' : '') +
    '</div>';
}

function emptyState(ic, title, hint, actionHtml) {
  return '<div class="empty"><div class="empty-ic">' + icon(ic, 'ic-lg') + '</div>' +
    '<p class="title">' + esc(title) + '</p><p class="label">' + esc(hint) + '</p>' + (actionHtml || '') + '</div>';
}

/* 没有配置服务商时的拦截条 */
function providerGuard() {
  if (db.providers.length) return '';
  return '<div class="banner" data-act="goProviders">' + icon('key', 'ic-sm') +
    '<span>还没配置模型服务商，先去配一家 →</span></div>';
}

/* ------------------------- 屏幕：落地页 ------------------------- */

screens.landing = function () {
  const logged = requireLogin();
  const hasProvider = db.providers.length > 0;
  const recent = logged ? db.projects.slice(0, 6) : [];
  const disabled = hasProvider ? '' : ' disabled';
  return appbar({
    title: '写作辅助',
    actions: logged
      ? [{ icon: 'account_circle', act: 'goSettings', title: '设置' }]
      : [{ icon: 'login', act: 'goLogin', title: '登录' }],
  }) + providerGuard() + page(
    '<div class="hero">' +
    '<span class="hero-badge">' + icon('auto_awesome', 'ic-sm') + 'AI 驱动的中文写作流程</span>' +
    '<h2 class="display">从一句话，到一篇你愿意署名的稿子</h2>' +
    '<p class="body" style="max-width:520px">先把模糊想法收敛成写作提示词，再学你的文风生成文风提示词，两份都确认后才开写。</p>' +
    '</div>' +

    '<div class="card" style="gap:14px">' +
    '<h2 class="headline">你今天想写点什么？</h2>' +
    '<textarea class="textarea textarea-hero" id="landingIdea" data-input="landingIdea" placeholder="随便说一句，模糊也行。比如：楼下那家开了二十年的修表铺要关门了">' + esc(ui.landingIdea) + '</textarea>' +
    '<div class="chips">' + ideaExamples().map((x) =>
      '<button class="chip" data-act="useExample" data-id="' + esc(x) + '">' + icon('lightbulb', 'ic-sm') + esc(x) + '</button>').join('') + '</div>' +
    '<div class="btn-row">' +
    '<button class="btn btn-lg" id="landingStart" data-act="startFromLanding" data-mode="idea"' + (disabled || (ui.landingIdea.trim() ? '' : ' disabled')) + '>' +
    icon('edit_note') + '开始</button>' +
    '<button class="btn btn-lg btn-tonal" data-act="startFromLanding" data-mode="blind"' + disabled + '>' + icon('auto_awesome') + '我没想法，帮我发挥</button>' +
    '</div>' +
    '<p class="label-sm">' + (hasProvider
      ? '输入的内容不会因为登录而丢失。每一步都自动保存到服务器，在任意设备的浏览器里登录都能接着写。'
      : '先到服务商页面填一家模型接口，填完就能开始。') + '</p>' +
    '</div>' +

    (logged
      ? '<div class="row-between">' + secTitle('history', '最近创作') +
        '<button class="btn btn-text" data-act="goProjects">查看全部' + icon('arrow_forward', 'ic-sm') + '</button></div>' +
        (recent.length
          ? '<div class="card-grid">' + recent.map(projectCard).join('') + '</div>'
          : emptyState('inbox', '还没有作品。', '从上面一句话开始，或者点「帮我发挥」。',
            '<button class="btn" data-act="startFromLanding" data-mode="blind"' + disabled + '>' + icon('auto_awesome') + '帮我发挥</button>'))
      : '<div class="card"><p class="title">登录后在这里继续你的创作</p>' +
        '<p class="label">会话、素材与正文版本都保存在服务器；登录后可以直接接着上次的步骤写。</p>' +
        '<button class="btn btn-tonal" data-act="goLogin">' + icon('login', 'ic-sm') + '登录 / 注册</button></div>') +

    '<details class="fold" id="helpfold"><summary>' + icon('help_outline', 'ic-sm') + '怎么用（三步）</summary><div class="fold-body">' +
    '<div class="list">' +
    [['lightbulb', '给个想法', '写下模糊的想法，或者什么都不写，让模型自己发挥几个方向。'],
     ['gesture', '挑一个方向', '从 3–5 张灵感卡片里选一张，可以换一批；再确认文体与大致字数。'],
     ['save', '出稿或重来', '两份提示词都确认后开写，正文不满意就带标签重生，满意就定稿导出。']]
      .map(([ic, t, d], i) => '<div class="list-item"><div class="list-lead">' + icon(ic, 'ic-sm') + '</div>' +
        '<div class="min0"><p class="permalink">' + (i + 1) + '. ' + t + '</p><p class="label">' + d + '</p></div></div>').join('') +
    '</div></div></details>',
  );
};

actions.startFromLanding = function (btn) {
  const mode = btn.getAttribute('data-mode');
  const box = document.getElementById('landingIdea');
  const idea = (box ? box.value : ui.landingIdea).trim();
  if (mode === 'idea' && !idea) return toast('先写一句，或点右边让我发挥', 'error');
  if (!db.providers.length) return setRoute('settings', { id: 'providers' });
  if (!requireLogin()) {
    ui.landingIdea = idea;
    db.pendingIntent = JSON.stringify({ route: 'workbench', params: {}, intent: 'startFromLanding', mode, idea });
    saveNow();
    return setRoute('login');
  }
  const p = createProject(mode === 'idea' ? idea : '');
  return setRoute('workbench', { id: p.id });
};

/* ------------------------- 屏幕：登录与注册 ------------------------- */

let authMode = 'login';

screens.login = function () {
  const isRegister = authMode === 'register';
  return appbar({ title: isRegister ? '注册账号' : '登录', back: true }) + page(
    '<div class="card" style="gap:14px">' +
    '<h2 class="headline">' + (isRegister ? '创建账号' : '欢迎回来') + '</h2>' +
    '<p class="label">账号与创作数据保存在服务器，登录状态会记住；在这台设备的浏览器里登录一次，以后打开就不用再填。</p>' +
    '<label class="field"><span>邮箱</span><input class="input" id="loginEmail" type="email" placeholder="you@example.com" autocomplete="username"></label>' +
    '<label class="field"><span>密码</span><input class="input" id="loginPass" type="password" placeholder="至少 6 位" autocomplete="current-password"></label>' +
    '<div data-auth-error></div>' +
    '<button class="btn btn-lg btn-block" data-act="submitAuth">' + icon(isRegister ? 'add' : 'login') + (isRegister ? '注册并登录' : '登录') + '</button>' +
    '<button class="btn btn-text btn-block" data-act="toggleAuth">' + (isRegister ? '已有账号，去登录' : '没有账号，去注册') + '</button>' +
    '</div>');
};

actions.submitAuth = async function () {
  const email = document.getElementById('loginEmail').value;
  const pass = document.getElementById('loginPass').value;
  const box = document.querySelector('[data-auth-error]');
  const btn = document.querySelector('[data-act="submitAuth"]');
  btn.disabled = true;
  try {
    if (authMode === 'register') await registerUser(email, pass);
    else await loginUser(email, pass);
    const pending = db.pendingIntent ? JSON.parse(db.pendingIntent) : null;
    db.pendingIntent = null;
    saveNow();
    toast('已登录');
    const intent = pending && pending.intent;
    if (intent === 'startFromLanding') {
      const p = createProject(pending.mode === 'idea' ? pending.idea : '');
      return setRoute('workbench', { id: p.id });
    }
    if (pending && screens[pending.route]) setRoute(pending.route, pending.params || {});
    else setRoute('home');
  } catch (err) {
    box.innerHTML = '<p class="hint-err">' + esc(err.message || String(err)) + '</p>';
    btn.disabled = false;
  }
};

actions.toggleAuth = function () {
  authMode = authMode === 'register' ? 'login' : 'register';
  render();
};

/* ------------------------- 屏幕：首页 / 工作台 ------------------------- */

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 13) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

screens.home = function () {
  const user = currentUser();
  const projects = db.projects;
  const recent = projects.slice(0, 3);
  const done = draftsOfAllFinal().length;
  const totalChars = db.drafts.reduce((a, d) => a + d.wordCount, 0);
  const last = projects[0];

  return appbar({ title: '工作台', actions: [{ icon: 'account_circle', act: 'goSettings', title: '账户设置' }] }) +
    providerGuard() +
    page(
      '<p class="display">' + greeting() + '，开始今天的写作</p>' +
      '<div class="stat-grid">' +
      [['folder', projects.length, '创作会话'], ['done_all', done, '已定稿'], ['short_text', fmtNum(totalChars), '累计字数']]
        .map(([ic, n, t]) => '<div class="card card-tonal" style="gap:4px"><div class="row"><span>' + icon(ic, 'ic-sm') + '</span>' +
          '<span class="stat-num">' + n + '</span></div><p class="label-sm">' + t + '</p></div>').join('') +
      '</div>' +

      secTitle('play_arrow', '快速操作') +
      '<div class="stat-grid" style="grid-template-columns:repeat(2,minmax(0,1fr))">' +
      (last ? tileHtml('openProject', last.id, 'play_arrow', '继续上次创作', last.title + ' · ' + STAGE_LABEL[last.state]) : '') +
      tileHtml('newProject', '', 'edit_note', '新建创作', '输入想法或让模型发挥') +
      tileHtml('goWorks', '', 'library_books', '灵感与文风素材', '上传、粘贴、查看') +
      tileHtml('goProviders', '', 'key', '管理服务商', db.providers.length + ' 家已配置') +
      '</div>' +

      '<div class="row-between">' + secTitle('history', '最近创作') +
      '<button class="btn btn-text" data-act="goProjects">查看全部' + icon('arrow_forward', 'ic-sm') + '</button></div>' +
      (recent.length
        ? '<div class="card" style="padding:6px 16px"><div class="list">' + recent.map(projectRow).join('') + '</div></div>'
        : emptyState('inbox', '还没有创作记录', '从一句话开始，或者让模型先给你几个方向。',
          '<button class="btn" data-act="newProject">' + icon('add') + '新建创作</button>')),
    );
};

function tileHtml(act, id, ic, title, sub) {
  return '<button class="tile" data-act="' + act + '" data-id="' + esc(String(id || '')) + '">' + icon(ic) +
    '<div class="min0"><p class="title-sm">' + esc(title) + '</p><p class="label-sm">' + esc(sub) + '</p></div></button>';
}

function projectRow(p) {
  return '<button class="list-item" data-act="openProject" data-id="' + p.id + '">' +
    '<div class="list-lead">' + icon('description', 'ic-sm') + '</div>' +
    '<div class="min0" style="flex:1"><p class="permalink">' + esc(p.title) + '</p>' +
    '<p class="label-sm">' + fmtAgo(p.updatedAt) + ' · ' + STAGE_LABEL[p.state] + '</p>' +
    '<div class="progress" style="margin-top:6px"><i style="width:' + progressOf(p.state) + '%"></i></div></div>' +
    '<span class="badge">' + STAGE_LABEL[p.state] + '</span>' +
    '<span style="color:var(--on-surface-variant)">' + icon('arrow_forward', 'ic-sm') + '</span></button>';
}

function draftsOfAllFinal() {
  return db.projects.filter((p) => p.state === 'FINAL');
}

/* ------------------------- 屏幕：创作会话 ------------------------- */

let projectFilter = 'all';

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'run', label: '进行中' },
  { id: 'draft', label: '草稿' },
  { id: 'final', label: '已定稿' },
];

function filterMatch(p, id) {
  if (id === 'all') return true;
  if (id === 'draft') return p.state === 'DRAFT';
  if (id === 'final') return p.state === 'FINAL';
  return p.state !== 'FINAL' && p.state !== 'DRAFT';
}

screens.projects = function () {
  const list = db.projects.filter((p) => filterMatch(p, projectFilter));
  return appbar({ title: '创作会话', actions: [{ icon: 'add', act: 'newProject', title: '新建创作' }] }) +
    providerGuard() +
    page(
      '<div class="row-between"><h2 class="headline">你的创作</h2>' +
      '<button class="btn btn-tonal" data-act="newProject">' + icon('add', 'ic-sm') + '新建创作</button></div>' +

      '<div class="chips">' + FILTERS.map((f) =>
        '<button class="chip" data-act="filterProjects" data-id="' + f.id + '" aria-pressed="' + (projectFilter === f.id) + '">' + f.label + '</button>').join('') + '</div>' +

      (list.length
        ? '<div class="card-grid">' + list.map(projectCard).join('') + '</div>'
        : emptyState('folder', db.projects.length ? '这个筛选条件下没有会话' : '还没有创作会话',
          db.projects.length ? '换一个筛选条件看看。' : '每一个会话都会自动保存进度，关掉页面也能接着写。',
          '<button class="btn" data-act="newProject">' + icon('add') + '新建创作</button>')),
    );
};

function projectCard(p) {
  const drafts = draftsOf(p.id);
  return '<div class="card">' +
    '<div class="row"><span class="badge step">' + STAGE_LABEL[p.state] + '</span>' +
    '<span class="spacer"></span><div class="menu-wrap"><button class="icon-btn" data-act="projectMenu" data-id="' + p.id + '" title="更多">' +
    icon('more_vert', 'ic-sm') + '</button></div></div>' +
    '<p class="title">' + esc(p.title) + '</p>' +
    '<p class="label">' + esc(p.ideaSeed ? p.ideaSeed.slice(0, 42) : '（没写想法，让模型发挥）') + '</p>' +
    '<div class="progress"><i style="width:' + progressOf(p.state) + '%"></i></div>' +
    '<p class="label-sm">' + fmtDate(p.updatedAt) + ' · ' + drafts.length + ' 个版本' +
    (p.genre ? ' · ' + esc(p.genre) : '') + '</p>' +
    '<button class="btn btn-tonal btn-block" data-act="openProject" data-id="' + p.id + '">打开会话' + icon('arrow_forward', 'ic-sm') + '</button>' +
    '</div>';
}

actions.newProject = function () {
  if (!db.providers.length) {
    toast('先配置一家模型服务商', 'error');
    setRoute('providers');
    return;
  }
  const p = createProject('');
  setRoute('workbench', { id: p.id });
};

actions.openProject = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  if (!p) return toast('会话不存在', 'error');
  db.lastProjectId = p.id;
  save();
  if (p.state === 'DRAFT' || p.state === 'IDEA_PENDING' || p.state === 'IDEA_SELECTED' || p.state === 'GENRE_SET') setRoute('workbench', { id: p.id });
  else if (p.state === 'PROMPT_REVIEW' || p.state === 'STYLE_PENDING' || p.state === 'STYLE_READY') setRoute('promptReview', { id: p.id });
  else setRoute('editor', { id: p.id });
};

actions.projectMenu = function (btn) {
  const id = btn.getAttribute('data-id');
  const p = projectById(id);
  openMenu(btn, [
    { icon: 'arrow_forward', label: '继续创作', run: () => actions.openProject({ getAttribute: () => id }) },
    { icon: 'edit', label: '重命名', run: () => dialog({
      title: '重命名会话',
      body: '<label class="field"><span>标题</span><input class="input" id="rnTitle" value="' + esc(p.title) + '"></label>',
      confirmText: '保存',
      onConfirm: () => { p.title = document.getElementById('rnTitle').value.trim() || p.title; saveNow(); render(); },
    }) },
    { icon: 'delete', label: '删除会话', danger: true, run: () => confirmDialog('删除这个会话？',
      '会话的灵感、提示词和全部 ' + draftsOf(id).length + ' 个正文版本都会从服务器移除，无法恢复。', '删除',
      () => {
        db.projects = db.projects.filter((x) => x.id !== id);
        db.drafts = db.drafts.filter((d) => d.projectId !== id);
        db.feedback = db.feedback.filter((f) => f.projectId !== id);
        saveNow();
        toast('已删除');
        render();
      }) },
  ]);
};

actions.filterProjects = function (btn) {
  projectFilter = btn.getAttribute('data-id');
  render();
};

actions.goBack = function () {
  if (ui.route === 'login') return setRoute(requireLogin() ? 'home' : 'landing');
  if (ui.route === 'promptReview') return setRoute('workbench', { id: ui.params.id });
  if (ui.route === 'editor') return setRoute('promptReview', { id: ui.params.id });
  if (ui.route === 'workbench') return setRoute('projects');
  return setRoute('home');
};

/* ------------------------- 屏幕：作品库 ------------------------- */

let workQuery = '';
let workPurpose = 'all';

screens.works = function () {
  const q = workQuery.trim().toLowerCase();
  const list = db.works
    .filter((w) => workPurpose === 'all' || w.purpose === workPurpose)
    .filter((w) => !q || w.title.toLowerCase().includes(q) || w.rawText.toLowerCase().includes(q));
  const insp = db.works.filter((w) => w.purpose === 'inspiration').length;
  const sty = db.works.filter((w) => w.purpose === 'style').length;

  return appbar({ title: '作品库', actions: [{ icon: 'upload_file', act: 'pickWork', title: '上传文件' }] }) +
    page(
      secTitle('library_books', '作品库') +
      '<label class="field"><span>搜索</span><input class="input" data-input="workQuery" value="' + esc(workQuery) + '" placeholder="按标题或正文搜索"></label>' +
      '<div class="btn-row">' +
      '<button class="btn" data-act="pickWork">' + icon('upload_file') + '上传文件</button>' +
      '<button class="btn btn-tonal" data-act="pasteWork">' + icon('content_paste') + '粘贴文本</button></div>' +
      '<p class="label-sm">支持 .txt .md .docx .pdf，单文件不超过 20MB。解析失败或没有文字层时，可以直接粘贴文本。素材一律由你自己上传，系统不会自动引用历史文件。</p>' +

      '<div class="chips">' + [['all', '全部 ' + db.works.length], ['inspiration', '灵感素材 ' + insp], ['style', '文风样本 ' + sty]]
        .map(([id, label]) => '<button class="chip" data-act="filterWorks" data-id="' + id + '" aria-pressed="' + (workPurpose === id) + '">' + label + '</button>').join('') + '</div>' +

      (list.length
        ? '<div class="card" style="padding:6px 16px"><div class="list">' + list.map(workRow).join('') + '</div></div>'
        : emptyState('description', db.works.length ? '没有匹配的作品' : '作品库还是空的',
          db.works.length ? '换个关键词，或者切换上面的筛选。' : '上传素材用来出灵感，上传自己的作品用来学文风，两处互不共用。',
          '<button class="btn" data-act="pickWork">' + icon('upload_file') + '上传第一个文件</button>')),
    );
};

function workRow(w) {
  return '<div class="list-item" style="cursor:default">' +
    '<div class="list-lead">' + icon(w.purpose === 'style' ? 'edit_note' : 'lightbulb', 'ic-sm') + '</div>' +
    '<div class="min0" style="flex:1"><p class="permalink">' + esc(w.title) + '</p>' +
    '<p class="label-sm">' + fmtNum(w.charCount) + ' 字 · ' + (w.source === 'upload' ? '上传' : '粘贴') + ' · ' + fmtAgo(w.createdAt) + '</p></div>' +
    '<span class="chip-tag ' + (w.purpose === 'style' ? 'ok' : '') + '">' + (w.purpose === 'style' ? '文风样本' : '灵感素材') + '</span>' +
    '<div class="menu-wrap"><button class="icon-btn" data-act="workMenu" data-id="' + w.id + '">' + icon('more_vert', 'ic-sm') + '</button></div></div>';
}

actions.filterWorks = function (btn) {
  workPurpose = btn.getAttribute('data-id');
  render();
};

actions.workMenu = function (btn) {
  const id = btn.getAttribute('data-id');
  const w = db.works.find((x) => x.id === id);
  openMenu(btn, [
    { icon: 'visibility', label: '查看全文', run: () => dialog({
      title: w.title,
      cancelText: null,
      body: '<div class="paper" style="max-height:60vh">' + esc(w.rawText.slice(0, 4000)) + (w.rawText.length > 4000 ? '\n\n……（仅显示前 4000 字）' : '') + '</div>',
      confirmText: '关闭',
      width: 680,
    }) },
    { icon: 'edit', label: '重命名', run: () => dialog({
      title: '重命名作品',
      body: '<label class="field"><span>标题</span><input class="input" id="wkTitle" value="' + esc(w.title) + '"></label>',
      confirmText: '保存',
      onConfirm: () => { w.title = document.getElementById('wkTitle').value.trim() || w.title; saveNow(); render(); },
    }) },
    { icon: 'delete', label: '删除', danger: true, run: () => confirmDialog('删除这份作品？',
      '正文文本会从服务器移除，已引用它的会话不受影响。', '删除',
      () => { db.works = db.works.filter((x) => x.id !== id); saveNow(); toast('已删除'); render(); }) },
  ]);
};

actions.pickWork = function () {
  const purpose = workPurpose === 'style' ? 'style' : 'inspiration';
  filePicker(purpose);
};

function filePicker(purpose) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.txt,.md,.markdown,.docx,.pdf';
  input.multiple = true;
  input.onchange = async () => {
    const files = Array.from(input.files).slice(0, 5);
    if (!files.length) return;
    await ingestFiles(files, purpose);
  };
  input.click();
}

async function ingestFiles(files, purpose) {
  const results = [];
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) {
      results.push({ ok: false, name: file.name, msg: '超过 20MB，改用粘贴文本' });
      continue;
    }
    try {
      const text = await parseFile(file);
      const clean = String(text || '').replace(/\n{3,}/g, '\n\n').trim();
      if (!clean) {
        results.push({ ok: false, name: file.name, msg: '没有解析到文字，可能是扫描版，试试粘贴文本' });
        continue;
      }
      results.push({ ok: true, work: addWork(file.name.replace(/\.[^.]+$/, ''), clean, 'upload', purpose) });
    } catch (err) {
      results.push({ ok: false, name: file.name, msg: err.message || String(err) });
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  const bad = results.filter((r) => !r.ok);
  if (okCount) toast('已解析 ' + okCount + ' 份' + (bad.length ? '，' + bad.length + ' 份失败' : ''));
  if (bad.length) {
    dialog({
      title: '有文件没能解析',
      cancelText: '关闭',
      confirmText: '改用粘贴文本',
      body: bad.map((b) => '<div class="banner err">' + icon('error', 'ic-sm') + '<span>' + esc(b.name) + '：' + esc(b.msg) + '</span></div>').join(''),
      onConfirm: () => { pasteWorkDialog(purpose); return false; },
    });
  }
  render();
}

function addWork(title, rawText, source, purpose) {
  const work = {
    id: uid('w'),
    title: title || '未命名作品',
    purpose: purpose || 'inspiration',
    source,
    rawText,
    charCount: rawText.length,
    createdAt: Date.now(),
  };
  db.works.unshift(work);
  saveNow();
  return work;
}

actions.pasteWork = function () {
  pasteWorkDialog(workPurpose === 'style' ? 'style' : 'inspiration');
};

function pasteWorkDialog(purpose) {
  dialog({
    title: '粘贴文本',
    confirmText: '保存为作品',
    body: '<label class="field"><span>标题</span><input class="input" id="pwTitle" placeholder="例如：某次采访记录"></label>' +
      '<label class="field"><span>用途</span><div class="chips">' +
      '<button class="chip" data-pw-purpose="inspiration" aria-pressed="' + (purpose !== 'style') + '">灵感素材</button>' +
      '<button class="chip" data-pw-purpose="style" aria-pressed="' + (purpose === 'style') + '">文风样本</button></div></label>' +
      '<label class="field"><span>正文</span><textarea class="textarea textarea-hero" id="pwText" placeholder="把内容贴进来，加密 PDF、图片、网页文字都可以"></textarea></label>',
    width: 620,
    onConfirm: (overlay) => {
      const text = document.getElementById('pwText').value.trim();
      if (!text) {
        let box = overlay.querySelector('[data-x-error]');
        if (!box) { box = el('<p class="hint-err" data-x-error></p>'); overlay.querySelector('.dialog-actions').before(box); }
        box.textContent = '文本是空的';
        return true;
      }
      const chosen = overlay.querySelector('[data-pw-purpose][aria-pressed="true"]');
      addWork(document.getElementById('pwTitle').value.trim() || '粘贴文本 ' + fmtDate(Date.now()).slice(5, 10), text, 'paste', chosen ? chosen.getAttribute('data-pw-purpose') : purpose);
      toast('已保存到作品库');
      render();
    },
  });
  document.querySelectorAll('[data-pw-purpose]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-pw-purpose]').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    });
  });
}

/* ------------------------- 屏幕：服务商设置 ------------------------- */

function providersTabContent() {
  return secTitle('key', '模型服务商') +
    '<p class="label">填任意 OpenAI 兼容接口。Key 由服务器加密保存，页面只显示后几位；模型调用统一经服务器发送。</p>' +
    (db.providers.length ? '<button class="btn btn-tonal" data-act="addProvider">' + icon('add', 'ic-sm') + '添加服务商</button>' : '') +

    (db.providers.length
      ? db.providers.map(providerCard).join('')
      : emptyState('key', '还没有服务商', '填一家就能开始创作，测试连接通过再保存更稳。',
        '<button class="btn" data-act="addProvider">' + icon('add') + '添加服务商</button>')) +

    (db.providers.length ? routingCard() : '');
}

function providerCard(p) {
  return '<div class="card card-out">' +
    '<div class="row"><p class="title">' + esc(p.label) + '</p>' +
    (p.isDefault ? '<span class="badge step">默认</span>' : '') +
    '<span class="spacer"></span>' +
    '<span data-test="' + p.id + '"></span></div>' +
    '<p class="label-sm">baseURL ' + esc(p.baseUrl) + '</p>' +
    '<p class="label-sm">模型 ' + esc(p.modelName) + ' · ' + esc(p.keyHint || keyHint(p.apiKey)) + '</p>' +
    '<div class="btn-row">' +
    '<button class="btn btn-out" data-act="testProvider" data-id="' + p.id + '">' + icon('play_arrow', 'ic-sm') + '测试连接</button>' +
    '<button class="btn btn-out" data-act="editProvider" data-id="' + p.id + '">' + icon('edit', 'ic-sm') + '编辑</button>' +
    (p.isDefault ? '' : '<button class="btn btn-text" data-act="defaultProvider" data-id="' + p.id + '">' + icon('check', 'ic-sm') + '设为默认</button>') +
    '<button class="btn btn-text" data-act="delProvider" data-id="' + p.id + '">' + icon('delete', 'ic-sm') + '删除</button>' +
    '</div></div>';
}

function routingCard() {
  const tasks = [['ideas', '灵感方向 T2'], ['genre', '文体推荐 T3'], ['writingPrompt', '写作提示词 T4'], ['style', '文风分析 T5'], ['draft', '正文生成 T6']];
  const opts = (cur) => '<option value="">默认服务商</option>' + db.providers.map((p) =>
    '<option value="' + p.id + '"' + (cur === p.id ? ' selected' : '') + '>' + esc(p.label) + ' · ' + esc(p.modelName) + '</option>').join('');
  return '<div class="card">' + secTitle('tune', '任务级模型分配') +
    '<p class="label-sm">便宜的模型跑灵感与文体，强的模型写正文；没单独指定的任务走默认服务商。</p>' +
    tasks.map(([k, label]) => '<div class="row-between"><span class="body">' + label + '</span>' +
      '<div class="select-wrap min0" style="max-width:220px"><select class="select" data-change="routing" data-id="' + k + '">' + opts(db.routing[k]) + '</select>' +
      '<span class="caret">' + icon('menu_open', 'ic-sm') + '</span></div></div>').join('') +
    '</div>';
}

changes.routing = function (sel) {
  db.routing[sel.getAttribute('data-id')] = sel.value;
  saveNow();
  toast('任务分配已保存');
};

function providerDialog(existing) {
  const p = existing || { label: '', baseUrl: '', modelName: '', apiKey: '', isDefault: !db.providers.length };
  dialog({
    title: existing ? '编辑服务商' : '添加服务商',
    confirmText: existing ? '保存修改' : '保存',
    width: 560,
    body:
      '<label class="field"><span>名称</span><input class="input" id="pvLabel" value="' + esc(p.label) + '" placeholder="例如：DeepSeek 官方"></label>' +
      '<label class="field"><span>Base URL</span><input class="input" id="pvBase" value="' + esc(p.baseUrl) + '" placeholder="https://api.deepseek.com/v1"></label>' +
      '<label class="field"><span>API Key</span><div class="row"><input class="input" id="pvKey" type="password" value="" placeholder="' + (existing ? '已保存，留空表示不修改' : 'sk-...') + '">' +
      '<button class="icon-btn" data-act="toggleKey" type="button" title="显示">' + icon('visibility', 'ic-sm') + '</button></div>' +
      (existing ? '<span class="hint">Key 只保存在服务器，此处不显示；留空即沿用原 Key。</span>' : '') + '</label>' +
      '<label class="field"><span>模型名</span><div class="row"><input class="input" id="pvModel" value="' + esc(p.modelName) + '" placeholder="deepseek-chat">' +
      '<button class="btn btn-out" id="pvPull" type="button">' + icon('refresh', 'ic-sm') + '拉取模型</button></div>' +
      '<span class="hint" id="pvPullMsg">拉取失败也可以手填模型名。</span></label>' +
      '<label class="field"><span>设为默认</span><div><button class="switch" id="pvDefault" role="switch" aria-checked="' + (!!p.isDefault) + '"></button></div></label>' +
      '<div data-pv-test></div>',
    onConfirm: () => {
      const label = document.getElementById('pvLabel').value.trim();
      const baseUrl = normalizeBaseUrl(document.getElementById('pvBase').value);
      const apiKey = document.getElementById('pvKey').value.trim();
      const modelName = document.getElementById('pvModel').value.trim();
      if (!label || !baseUrl || !modelName) throw new Error('名称、Base URL、模型名都要填');
      if (!existing && !apiKey) throw new Error('添加服务商需要填 API Key');
      if (!/^https?:\/\//.test(baseUrl)) throw new Error('Base URL 需要以 http:// 或 https:// 开头');
      const isDefault = document.getElementById('pvDefault').getAttribute('aria-checked') === 'true';
      if (isDefault) db.providers.forEach((x) => { x.isDefault = false; });
      if (existing) {
        Object.assign(existing, { label, baseUrl, apiKey, modelName, isDefault });
      } else {
        db.providers.push({ id: uid('pv'), label, baseUrl, apiKey, modelName, isDefault });
      }
      if (!db.providers.some((x) => x.isDefault)) db.providers[0].isDefault = true;
      saveNow();
      toast(existing ? '已保存' : '已添加服务商');
      render();
    },
  });

  const sw = document.getElementById('pvDefault');
  sw.addEventListener('click', () => sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true')));
  document.getElementById('pvKey').addEventListener('input', () => {
    const box = document.querySelector('[data-pv-test]');
    if (box) box.innerHTML = '';
  });
  document.getElementById('pvPull').addEventListener('click', async () => {
    const btn = document.getElementById('pvPull');
    const msg = document.getElementById('pvPullMsg');
    btn.disabled = true;
    btn.innerHTML = '<span class="spin">' + icon('refresh', 'ic-sm') + '</span>拉取中';
    msg.textContent = '正在通过服务器请求模型列表 …';
    try {
      const typed = document.getElementById('pvKey').value.trim();
      let models;
      if (typed) {
        models = await listModels(document.getElementById('pvBase').value, typed);
      } else if (existing && existing.id) {
        const data = await api('/api/providers/probe-models/' + encodeURIComponent(existing.id));
        models = data.models || [];
      } else {
        throw new Error('请先填 API Key');
      }
      const input = document.getElementById('pvModel');
      const wrap = input.parentElement.parentElement;
      const select = el('<select class="select" id="pvModelSel"><option value="">从列表选择（共 ' + models.length + ' 个）</option>' +
        models.map((m) => '<option value="' + esc(m) + '">' + esc(m) + '</option>').join('') + '</select>');
      select.addEventListener('change', () => { if (select.value) input.value = select.value; });
      wrap.after(select);
      msg.textContent = '已拉到 ' + models.length + ' 个模型，选一个或继续手填。';
    } catch (err) {
      msg.textContent = '拉取失败：' + (err.reason || err.message) + '；模型名手填即可。';
    } finally {
      btn.disabled = false;
      btn.innerHTML = icon('refresh', 'ic-sm') + '拉取模型';
    }
  });
}

actions.addProvider = function () {
  providerDialog(null);
};

actions.editProvider = function (btn) {
  providerDialog(providerById(btn.getAttribute('data-id')));
};

actions.toggleKey = function () {
  const input = document.getElementById('pvKey');
  input.type = input.type === 'password' ? 'text' : 'password';
};

actions.defaultProvider = function (btn) {
  const id = btn.getAttribute('data-id');
  db.providers.forEach((p) => { p.isDefault = p.id === id; });
  saveNow();
  toast('已设为默认');
  render();
};

actions.delProvider = function (btn) {
  const p = providerById(btn.getAttribute('data-id'));
  const used = Object.values(db.routing).filter((v) => v === p.id).length;
  confirmDialog('删除服务商「' + p.label + '」？',
    used ? '有 ' + used + ' 个任务正在用它，删除后这些任务会回落到默认服务商。' : 'Key 会一并从服务器移除。', '删除',
    () => {
      db.providers = db.providers.filter((x) => x.id !== p.id);
      for (const k of Object.keys(db.routing)) if (db.routing[k] === p.id) db.routing[k] = '';
      if (db.providers.length && !db.providers.some((x) => x.isDefault)) db.providers[0].isDefault = true;
      saveNow();
      toast('已删除');
      render();
    });
};

actions.testProvider = async function (btn) {
  const p = providerById(btn.getAttribute('data-id'));
  const box = document.querySelector('[data-test="' + p.id + '"]');
  btn.disabled = true;
  if (box) box.innerHTML = '<span class="chip-tag">' + icon('pending', 'ic-sm') + ' 测试中…</span>';
  try {
    const res = await testConnection(p);
    if (!res.ok) {
      if (box) box.innerHTML = '<span class="chip-tag warn">' + icon('error', 'ic-sm') + ' 失败</span>';
      toast(p.label + '：' + res.reason, 'error');
      return;
    }
    if (box) box.innerHTML = '<span class="chip-tag ok">' + icon('check', 'ic-sm') + ' 可用 · ' + res.ms + 'ms</span>';
    toast(p.label + ' 连接正常 · ' + res.ms + 'ms');
  } catch (err) {
    if (box) box.innerHTML = '<span class="chip-tag warn">' + icon('error', 'ic-sm') + ' 失败</span>';
    toast(p.label + '：' + (err.reason || err.message), 'error');
  } finally {
    btn.disabled = false;
  }
};

/* ------------------------- 屏幕：账户设置 ------------------------- */

const GENRES = ['散文', '短篇小说', '时评', '人物特写', '口播稿', '公众号长文', '剧本片段', '其他'];
const LENGTHS = [500, 800, 1200, 2000, 3000];

const SETTINGS_TABS = [
  { id: 'providers', label: '模型服务商', icon: 'key' },
  { id: 'account', label: '账号', icon: 'account_circle' },
  { id: 'preferences', label: '写作偏好', icon: 'tune' },
  { id: 'data', label: '数据', icon: 'save' },
];

function settingsTab() {
  return SETTINGS_TABS.some((t) => t.id === ui.params.id) ? ui.params.id : 'account';
}

screens.settings = function () {
  const tab = settingsTab();
  const content = tab === 'providers' ? providersTabContent()
    : tab === 'account' ? accountTabContent(currentUser())
    : tab === 'preferences' ? preferencesTabContent()
    : dataTabContent();

  return appbar({ title: '设置', actions: [{ icon: 'logout', act: 'logout', title: '退出登录' }] }) +
    page(
      '<div class="settings-shell">' +
      '<div class="settings-tabs">' + SETTINGS_TABS.map((t) =>
        '<button class="settings-tab" data-act="setSettingsTab" data-id="' + t.id + '" aria-current="' + (tab === t.id) + '">' +
        icon(t.icon, 'ic-sm') + esc(t.label) + '</button>').join('') + '</div>' +
      '<div class="settings-mobile-tabs select-wrap"><select class="select" data-change="settingsTab">' +
      SETTINGS_TABS.map((t) => '<option value="' + t.id + '"' + (tab === t.id ? ' selected' : '') + '>' + esc(t.label) + '</option>').join('') +
      '</select><span class="caret">' + icon('menu_open', 'ic-sm') + '</span></div>' +
      '<div class="settings-content">' + content + '</div></div>',
      true,
    );
};

actions.setSettingsTab = function (btn) {
  setRoute('settings', { id: btn.getAttribute('data-id') });
};

changes.settingsTab = function (sel) {
  setRoute('settings', { id: sel.value });
};

function accountTabContent(user) {
  return secTitle('account_circle', '账号信息') +
    '<div class="card">' +
    '<div class="row"><div class="list-lead">' + icon('account_circle') + '</div>' +
    '<div class="min0"><p class="title">' + esc(user.email) + '</p><p class="label-sm">注册于 ' + fmtDate(user.createdAt) + '</p></div>' +
    '<span class="spacer"></span><button class="btn btn-out" data-act="logout">' + icon('logout', 'ic-sm') + '退出</button></div>' +
    '<div class="stat-grid" style="grid-template-columns:repeat(2,minmax(0,1fr))">' +
    [['注册时间', fmtDate(user.createdAt).slice(0, 10)], ['作品数', db.works.length],
      ['会话数', db.projects.length], ['已生成版本数', db.drafts.length]]
      .map(([label, value]) => '<div class="card card-tonal card-dense"><p class="stat-num">' + esc(String(value)) + '</p><p class="label-sm">' + label + '</p></div>').join('') +
    '</div>' +
    '<div class="btn-row">' +
    '<button class="btn btn-out" data-act="changeEmail">' + icon('mail', 'ic-sm') + '修改邮箱</button>' +
    '<button class="btn btn-out" data-act="changePass">' + icon('lock', 'ic-sm') + '修改密码</button>' +
    '<button class="btn btn-text" data-act="logout">' + icon('logout', 'ic-sm') + '退出登录</button></div>' +
    '</div>';
}

function preferencesTabContent() {
  const prefs = db.prefs;
  return secTitle('tune', '写作偏好') +
    '<div class="card">' +
    rowSelect('默认文体', 'defaultGenre', prefs.defaultGenre, GENRES) +
    '<div class="field"><span>默认字数</span><div class="chips">' + LENGTHS.map((n) =>
      '<button class="chip" data-act="setLength" data-id="' + n + '" aria-pressed="' + (prefs.defaultLength === n) + '">' + n + ' 字</button>').join('') +
    '<input class="input" style="width:96px" type="number" min="200" max="8000" step="100" data-change="customLength" value="' + (LENGTHS.includes(prefs.defaultLength) ? '' : prefs.defaultLength) + '" placeholder="自定义"></div></div>' +
    '<div class="field"><span>默认人称</span><div class="chips">' + ['第一人称', '第三人称'].map((n) =>
      '<button class="chip" data-act="setPerson" data-id="' + n + '" aria-pressed="' + (prefs.defaultPerson === n) + '">' + n + '</button>').join('') + '</div></div>' +
    '<div class="field"><span>灵感方向个数</span><div class="chips">' + [3, 4, 5].map((n) =>
      '<button class="chip" data-act="setIdeaCount" data-id="' + n + '" aria-pressed="' + (prefs.ideaCount === n) + '">' + n + '</button>').join('') + '</div></div>' +
    '<div class="row-between"><div class="min0"><p class="body">每次都询问是否上传文风样本</p></div>' +
    '<button class="switch" role="switch" data-change="askStyleSample" aria-checked="' + (!!prefs.askStyleSample) + '"></button></div>' +
    '<div class="field"><span>生成风格：<span data-temp-label>' + (prefs.temperature <= 0.5 ? '更稳' : prefs.temperature >= 0.9 ? '更放' : '适中') + '</span> · 当前 ' + prefs.temperature.toFixed(1) + '</span>' +
    '<input class="slider" type="range" min="0.3" max="1.1" step="0.1" data-change="temperature" value="' + prefs.temperature + '">' +
    '<div class="row-between"><span class="label-sm">更稳</span><span class="label-sm">更放</span></div></div>' +
    rowSelect('默认服务商', 'defaultProvider', (defaultProvider() || {}).id || '', db.providers.map((p) => [p.id, p.label + ' · ' + p.modelName])) +
    '</div>' +

    secTitle('light_mode', '界面外观') +
    '<div class="card"><div class="chips">' + [['system', '跟随系统', 'pending'], ['light', '浅色', 'light_mode'], ['dark', '深色', 'dark_mode']]
      .map(([v, label, ic]) => '<button class="chip" data-act="setTheme" data-id="' + v + '" aria-pressed="' + (prefs.theme === v) + '">' + icon(ic, 'ic-sm') + label + '</button>').join('') +
    '</div><p class="label-sm">深色与浅色使用同一套 Mono 色板的两个版本。</p></div>';
}

function dataTabContent() {
  return secTitle('download', '数据') +
    '<div class="card">' +
    '<p class="label-sm">数据保存在服务器，登录后自动同步。JSON 导出用于留档，里面不含 API Key 与登录口令；文章导出为 Markdown。导入时只会追加作品、会话、正文与反馈，不会覆盖已有的服务商配置。</p>' +
    '<div class="btn-row">' +
    '<button class="btn btn-out" data-act="exportJson">' + icon('download', 'ic-sm') + '导出全部数据</button>' +
    '<button class="btn btn-out" data-act="exportMd">' + icon('description', 'ic-sm') + '导出全部文章</button>' +
    '<button class="btn btn-tonal" data-act="importData">' + icon('upload_file', 'ic-sm') + '导入 JSON</button>' +
    '</div>' +
    '<div class="banner">' + icon('save', 'ic-sm') + '<span>改动即时保存到服务器，同步状态：' + (db.user ? '正常' : '未登录') + '</span></div>' +
    '</div>' +

    secTitle('delete_forever', '危险操作') +
    '<div class="card card-out">' +
    '<button class="btn btn-out" data-act="clearHistory">' + icon('history', 'ic-sm') + '清空创作历史</button>' +
    '<button class="btn btn-err" data-act="deleteAccount">' + icon('delete_forever', 'ic-sm') + '注销账号并清除全部数据</button>' +
    '</div>';
}

function rowSelect(label, key, value, options) {
  const list = options[0] && Array.isArray(options[0]) ? options : options.map((v) => [v, v]);
  return '<div class="field"><span>' + esc(label) + '</span><div class="select-wrap">' +
    '<select class="select" data-change="' + key + '">' +
    list.map(([v, t]) => '<option value="' + esc(v) + '"' + (String(value) === String(v) ? ' selected' : '') + '>' + esc(t) + '</option>').join('') +
    '</select><span class="caret">' + icon('menu_open', 'ic-sm') + '</span></div></div>';
}

actions.logout = function () {
  logoutUser();
  toast('已退出登录');
  setRoute('landing');
};

actions.setTheme = function (btn) {
  db.prefs.theme = btn.getAttribute('data-id');
  saveNow();
  applyTheme();
  render();
};

actions.setLength = function (btn) {
  db.prefs.defaultLength = Number(btn.getAttribute('data-id'));
  saveNow();
  toast('默认字数已保存');
  render();
};

actions.setPerson = function (btn) {
  db.prefs.defaultPerson = btn.getAttribute('data-id');
  saveNow();
  toast('默认人称已保存');
  render();
};

actions.setIdeaCount = function (btn) {
  db.prefs.ideaCount = Number(btn.getAttribute('data-id'));
  saveNow();
  toast('灵感方向个数已保存');
  render();
};

changes.askStyleSample = function (btn) {
  const next = btn.getAttribute('aria-checked') !== 'true';
  btn.setAttribute('aria-checked', String(next));
  db.prefs.askStyleSample = next;
  saveNow();
  toast('偏好已保存');
};

changes.temperature = function (input) {
  const t = Number(input.value);
  db.prefs.temperature = t;
  saveNow();
  const label = document.querySelector('[data-temp-label]');
  label.textContent = t <= 0.5 ? '更稳' : t >= 0.9 ? '更放' : '适中';
  label.nextSibling.textContent = ' · 当前 ' + t.toFixed(1);
};

changes.customLength = function (input) {
  const n = Math.round(Number(input.value));
  if (!Number.isFinite(n) || n < 200 || n > 8000) {
    toast('自定义字数请在 200 到 8000 之间', 'error');
    return;
  }
  db.prefs.defaultLength = n;
  saveNow();
  toast('默认字数已设为 ' + n + ' 字');
};

changes.defaultGenre = function (sel) {
  db.prefs.defaultGenre = sel.value;
  saveNow();
  toast('默认文体已保存');
};

changes.defaultProvider = function (sel) {
  db.providers.forEach((p) => { p.isDefault = p.id === sel.value; });
  saveNow();
  toast('默认服务商已保存');
};

actions.changeEmail = function () {
  const user = currentUser();
  dialog({
    title: '修改邮箱',
    confirmText: '保存',
    body: '<label class="field"><span>新邮箱</span><input class="input" id="ceMail" type="email" value="' + esc(user.email) + '"></label>' +
      '<label class="field"><span>当前密码</span><input class="input" id="cePass" type="password"></label>',
    onConfirm: async () => {
      const mail = document.getElementById('ceMail').value.trim().toLowerCase();
      const pass = document.getElementById('cePass').value;
      const data = await api('/api/account/email', { method: 'PUT', body: { email: mail, password: pass } });
      db.user = data.user;
      localStorage.setItem(DB_KEY, JSON.stringify(db));
      toast('邮箱已更新');
      render();
    },
  });
};

actions.changePass = function () {
  dialog({
    title: '修改密码',
    confirmText: '保存',
    body: '<label class="field"><span>旧密码</span><input class="input" id="cpOld" type="password"></label>' +
      '<label class="field"><span>新密码</span><input class="input" id="cpNew" type="password" placeholder="至少 6 位"></label>' +
      '<label class="field"><span>确认新密码</span><input class="input" id="cpNew2" type="password"></label>',
    onConfirm: async () => {
      const old = document.getElementById('cpOld').value;
      const nw = document.getElementById('cpNew').value;
      if (nw.length < 6) throw new Error('新密码至少 6 位');
      if (nw !== document.getElementById('cpNew2').value) throw new Error('两次输入的新密码不一致');
      await api('/api/account/password', { method: 'PUT', body: { oldPassword: old, newPassword: nw } });
      db.user = null;
      localStorage.removeItem(DB_KEY);
      toast('密码已修改，请重新登录');
      setRoute('login');
    },
  });
};

actions.clearHistory = function () {
  confirmDialog('清空创作历史？', '全部会话、正文版本与反馈记录都会被删除，作品库和账号保留。', '清空',
    () => {
      db.projects = [];
      db.drafts = [];
      db.feedback = [];
      db.lastProjectId = null;
      saveNow();
      toast('创作历史已清空');
      render();
    });
};

actions.deleteAccount = function () {
  const user = currentUser();
  dialog({
    title: '注销账号',
    confirmText: '永久删除',
    danger: true,
    body: '<p class="body">这会删除该账号及其全部创作数据：所有会话、正文版本、作品、反馈、服务商与 Key，无法恢复。</p>' +
      '<label class="field"><span>输入邮箱确认</span><input class="input" id="daMail" placeholder="' + esc(user.email) + '"></label>',
    onConfirm: async () => {
      if (document.getElementById('daMail').value.trim().toLowerCase() !== user.email) throw new Error('输入的邮箱与当前账号不一致');
      await api('/api/account', { method: 'DELETE', body: { confirmEmail: user.email } });
      db.user = null;
      db.projects = [];
      db.drafts = [];
      db.feedback = [];
      db.works = [];
      db.providers = [];
      db.pendingIntent = null;
      localStorage.removeItem(DB_KEY);
      authMode = 'login';
      toast('账号已注销');
      setRoute('landing');
    },
  });
};

/* ------------------------- 屏幕：创作工作台 ------------------------- */

screens.workbench = function () {
  const p = projectById(ui.params.id) || projectById(db.lastProjectId);
  if (!p) return appbar({ title: '创作工作台', back: true }) + page(emptyState('folder', '会话不存在', '回到会话列表新建一个。', '<button class="btn" data-act="newProject">' + icon('add') + '新建创作</button>'));
  db.lastProjectId = p.id;
  if (['PROMPT_REVIEW', 'STYLE_PENDING', 'STYLE_READY'].includes(p.state)) {
    setTimeout(() => setRoute('promptReview', { id: p.id }), 0);
  }
  if (['DRAFTING', 'FINAL'].includes(p.state)) {
    setTimeout(() => setRoute('editor', { id: p.id }), 0);
  }

  return appbar({
    title: p.title,
    back: true,
    actions: [{ icon: 'more_vert', act: 'projectMenu', id: p.id, title: '更多' }],
  }) + providerGuard() + page(
    stepBar(p.state) +
    (p.state === 'DRAFT' ? stepIdea(p) : '') +
    (p.state === 'DRAFT' && ui.busy === 'analyze' ? busyWrap('analyze', '正在分析你上传的素材…') : '') +
    (p.state === 'IDEA_PENDING' ? stepIdeas(p) : '') +
    (p.state === 'IDEA_SELECTED' || p.state === 'GENRE_SET' ? stepGenre(p) : ''),
    true,
  );
};

function stepIdea(p) {
  const works = p.workIds.map((id) => db.works.find((w) => w.id === id)).filter(Boolean);
  const totalChars = works.reduce((a, w) => a + w.charCount, 0);
  const examples = ideaExamples();
  return '<div class="card">' +
    '<h2 class="headline">你今天想写点什么？</h2>' +
    '<textarea class="textarea textarea-hero" data-input="ideaSeed" placeholder="随便说一句，模糊也行。比如：楼下那家开了二十年的修表铺要关门了">' + esc(p.ideaSeed || '') + '</textarea>' +
    '<div class="chips">' + examples.map((x) => '<button class="chip" data-act="useExample" data-id="' + esc(x) + '">' + icon('lightbulb', 'ic-sm') + esc(x) + '</button>').join('') + '</div>' +
    '<div class="btn-row">' +
    '<button class="btn" data-act="genIdeas" data-id="' + p.id + '"' + (db.providers.length ? '' : ' disabled') + '>' + icon('play_arrow') + '开始</button>' +
    '<button class="btn btn-tonal" data-act="genIdeasBlind" data-id="' + p.id + '"' + (db.providers.length ? '' : ' disabled') + '>' + icon('auto_awesome') + '我没想法，帮我发挥</button>' +
    '</div></div>' +

    '<div class="card">' + secTitle('upload_file', '上传素材（可选）') +
    '<div class="dash" id="dropZone">' + icon('upload_file', 'ic-lg') +
    '<p class="body">把素材拖进来，或点击选择文件</p>' +
    '<p class="label-sm">.txt .md .docx .pdf，单文件 ≤ 20MB，单次最多 5 个。素材只用于本次灵感，系统不会自动引用任何历史文件。</p>' +
    '<div class="btn-row" style="margin-top:4px">' +
    '<button class="btn btn-out" data-act="pickInspiration">' + icon('upload_file', 'ic-sm') + '选择文件</button>' +
    '<button class="btn btn-text" data-act="pasteInspiration">' + icon('content_paste', 'ic-sm') + '粘贴文本</button></div></div>' +
    (works.length
      ? '<div class="card-grid">' + works.map((w) =>
        '<div class="card card-out card-dense"><div class="row"><span>' + icon('description', 'ic-sm') + '</span>' +
        '<p class="title-sm min0" style="flex:1">' + esc(w.title) + '</p></div>' +
        '<p class="label-sm">' + fmtNum(w.charCount) + ' 字 · ' + (w.source === 'upload' ? '上传' : '粘贴') + '</p>' +
        '<button class="btn btn-text" data-act="removeInspiration" data-id="' + w.id + '" data-pid="' + p.id + '">' + icon('close', 'ic-sm') + '移除</button></div>').join('') + '</div>'
      : '<p class="label-sm">还没有素材。不上传也能直接出灵感。</p>') +
    (works.length ? '<p class="label-sm">已解析 ' + works.length + ' 份，共 ' + fmtNum(totalChars) + ' 字；分析时每份按开头 + 中段 + 结尾抽样，最多使用 8,000 字。</p>' : '') +
    '</div>';
}

function stepIdeas(p) {
  if (ui.busy === 'ideas') {
    return '<div class="card">' + secTitle('lightbulb', '灵感方向') + busyWrap('ideas', '模型正在给出 ' + db.prefs.ideaCount + ' 个方向…') + '</div>';
  }
  const err = ui.errors.ideas ? errorCard(ui.errors.ideas, 'genIdeas', p.id) : '';
  const cards = p.ideaCards || [];
  if (!cards.length) {
    const swapped = (p.excludedIdeas || []).length > 0;
    return err + '<div class="card">' + secTitle('lightbulb', '灵感方向') +
      '<p class="label">' + (swapped ? '这一批和之前看过的方向太像，模型没给出新的东西。' : '还没有生成方向。') + '</p>' +
      '<button class="btn" data-act="genIdeas" data-id="' + p.id + '">' + icon('refresh') +
      (swapped ? '再要一批' : '生成灵感方向') + '</button></div>';
  }
  return err + '<div class="row-between">' + secTitle('lightbulb', '挑一个方向') +
    '<button class="btn btn-tonal" data-act="swapIdeas" data-id="' + p.id + '">' + icon('refresh', 'ic-sm') + '换一批</button></div>' +
    (p.excludedIdeas.length ? '<p class="label-sm">已排除 ' + p.excludedIdeas.length + ' 个看过的方向，新卡片不会与它们实质重复。</p>' : '') +
    '<div class="card-grid">' + cards.map((c, i) => ideaCardHtml(c, i, p)).join('') + '</div>';
}

function ideaCardHtml(c, i, p) {
  return '<div class="card card-out">' +
    '<div class="row"><span class="badge">' + esc(c.suggestedGenre || '文体待定') + '</span>' +
    (c.selected ? '<span class="chip-tag ok">' + icon('check', 'ic-sm') + ' 已选</span>' : '') + '</div>' +
    '<p class="title">' + esc(c.title) + '</p>' +
    '<p class="body">' + esc(c.direction) + '</p>' +
    (c.angle ? '<p class="body"><span class="mark">' + esc(c.angle) + '</span></p>' : '') +
    (c.hook ? '<p class="quote">' + esc(c.hook) + '</p>' : '') +
    (c.risk ? '<p class="label-sm">' + icon('error', 'ic-sm') + ' 风险：' + esc(c.risk) + '</p>' : '') +
    '<button class="btn btn-tonal btn-block" data-act="pickIdea" data-id="' + p.id + '" data-i="' + i + '">' + icon('check', 'ic-sm') + '就写这个</button>' +
    '</div>';
}

function stepGenre(p) {
  const options = p.genreOptions || [];
  const chosen = p.genre || '';
  const len = p.targetLength || db.prefs.defaultLength;
  return '<div class="card">' + secTitle('short_text', '确认文体与篇幅') +
    (ui.busy === 'genre' ? busyWrap('genre', '正在根据方向推荐文体与字数…') : (options.length
      ? '<div class="card-grid">' + options.map((o, i) =>
        '<button class="card card-out" style="text-align:left;cursor:pointer" data-act="pickGenre" data-id="' + p.id + '" data-i="' + i + '">' +
        '<div class="row"><span class="badge' + (chosen === o.genre && p.targetLength === o.length ? ' step' : '') + '">' + (chosen === o.genre && p.targetLength === o.length ? '已选' : '推荐 ' + (i + 1)) + '</span></div>' +
        '<p class="title">' + esc(o.genre) + ' · ' + o.length + ' 字</p>' +
        '<p class="label">' + esc(o.why) + '</p></button>').join('') + '</div>'
      : '<p class="label">没有拿到推荐，可以在下面直接选。</p>')) +
    (ui.errors.genre ? errorCard(ui.errors.genre, 'recGenre', p.id) : '') +

    '<div class="field"><span>文体</span><div class="chips">' + GENRES.map((g) =>
      '<button class="chip" data-act="setGenre" data-id="' + esc(g) + '" data-pid="' + p.id + '" aria-pressed="' + (chosen === g) + '">' + g + '</button>').join('') + '</div>' +
    '<input class="input" data-change="freeGenre" data-pid="' + p.id + '" placeholder="或填一个自由文体" value="' + esc(GENRES.includes(chosen) ? '' : chosen) + '"></div>' +

    '<div class="field"><span>目标字数</span><div class="chips">' + LENGTHS.map((n) =>
      '<button class="chip" data-act="setLengthP" data-id="' + n + '" data-pid="' + p.id + '" aria-pressed="' + (len === n) + '">' + n + '</button>').join('') +
    '<input class="input" style="width:110px" type="number" min="200" max="8000" step="100" data-change="freeLength" data-pid="' + p.id + '" value="' + (LENGTHS.includes(len) ? '' : len) + '" placeholder="自定义"></div></div>' +

    '<div class="btn-row"><button class="btn" data-act="toPrompt" data-id="' + p.id + '"' + (db.providers.length ? '' : ' disabled') + '>' +
    icon('edit_note') + '生成写作提示词</button></div></div>';
}

const IDEA_POOL = [
  '楼下那家开了二十年的修表铺要关门了',
  '外婆学会了视频通话，但只用来发养生链接',
  '县城的网吧改成了自习室',
  '第一次一个人去医院挂号',
  '同事离职后把工位上的仙人掌送给了我',
  '老家河里的鱼又出现了',
];

function ideaExamples() {
  const pool = IDEA_POOL.slice();
  const out = [];
  while (out.length < 3 && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  return out;
}

/* ------------------------- AI 流水线 ------------------------- */

function inspirationTexts(p) {
  return p.workIds.map((id) => db.works.find((w) => w.id === id)).filter(Boolean);
}

function feedbackBlock(projectId) {
  const list = feedbackOf(projectId);
  if (!list.length) return '';
  return '\n\n这个项目里，以下意见已被用户驳回，不要再犯：\n' + list.map((f) =>
    '- [' + f.stage + '] ' + f.tags.join('/') + (f.note ? '：' + f.note : '')).join('\n');
}

async function runAnalyze(p) {
  const works = inspirationTexts(p);
  if (!works.length) {
    p.analysis = null;
    return null;
  }
  const provider = providerForTask('ideas');
  if (!provider) throw new Error('还没有配置服务商');
  const joined = works.map((w, i) => {
    const s = sampleText(w.rawText, 'material');
    return '【素材 ' + (i + 1) + '：' + w.title + '，共 ' + fmtNum(s.total) + ' 字，已抽取 ' + fmtNum(s.used) + ' 字】\n' + s.text;
  }).join('\n\n');
  const out = await runTask('analyze', provider, [{
    role: 'user',
    content: '用户的想法：' + (p.ideaSeed || '（还没想好）') + '\n\n以下是用户本次上传的素材抽样片段，省略处用 …[略]… 标记：\n\n' + joined +
      '\n\n请分析这批素材，输出 JSON：{"themes":["主题关键词3-6个"],"angles":["可切入角度3-5条"],"emotion":"整体情绪基调一句话","materials":["可直接复用的具体细节/场景/数据3-6条"],"risks":["原素材里已经俗套或重复的地方1-3条"]}',
  }], validateAnalysis, { maxTokens: 1200 });
  p.analysis = out.value;
  saveNow();
  return out.value;
}

async function generateIdeas(p) {
  const provider = providerForTask('ideas');
  if (!provider) throw new Error('还没有配置服务商');
  if (p.state === 'DRAFT') move(p, 'IDEA_PENDING');
  const want = db.prefs.ideaCount;
  const excluded = p.excludedIdeas || [];
  let prompt = '任务：给出 ' + want + ' 个中文写作灵感方向。\n';
  prompt += '用户的想法：' + (p.ideaSeed || '（用户没有想法，请给出风格差异明显、互不相似的方向）') + '\n';
  if (p.analysis) {
    prompt += '本次素材分析结果：主题 ' + p.analysis.themes.join('、') + '；角度 ' + p.analysis.angles.join('；') +
      '；情绪基调：' + p.analysis.emotion + '；可复用细节：' + p.analysis.materials.join('；') +
      '；俗套风险：' + p.analysis.risks.join('；') + '\n';
  } else {
    prompt += '用户没有上传素材，不要假装引用任何素材内容。\n';
  }
  if (excluded.length) {
    prompt += '已经展示过并且用户没选的方向，新卡片不得与它们实质重复：\n' + excluded.map((x, i) => (i + 1) + '. ' + x).join('\n') + '\n';
  }
  prompt += feedbackBlock(p.id);
  prompt += '\n输出 JSON：{"cards":[{"title":"方向名不超过10字","direction":"这个方向具体写什么，2-3句","angle":"切入角度一句话，必须非主流视角","hook":"可能的开篇第一句或开场场景","suggestedGenre":"推荐文体","risk":"这个方向最容易写俗的地方一句话"}]}';

  const out = await runTask('ideas', provider, [{ role: 'user', content: prompt }], (raw) => validateCards(raw, want), { maxTokens: 1600 });
  const before = out.value.cards.length;
  const cards = out.value.cards.filter((c) => !excluded.some((x) => overlapRate(x, c.direction + ' ' + c.title) > 0.7));
  p.ideaCards = cards.map((c) => ({ ...c, selected: false }));
  p.ideaBatch = { before, kept: cards.length };
  saveNow();
  return cards;
}

async function recommendGenre(p) {
  const provider = providerForTask('genre');
  if (!provider) throw new Error('还没有配置服务商');
  const c = p.currentIdea || {};
  const out = await runTask('genre', provider, [{
    role: 'user',
    content: '灵感方向：' + c.title + '。' + c.direction + '\n切入角度：' + (c.angle || '—') +
      (p.analysis ? '\n素材情绪：' + p.analysis.emotion : '') +
      '\n\n请推荐 2-3 组文体与篇幅组合，输出 JSON：{"options":[{"genre":"散文|短篇小说|时评|人物特写|口播稿|公众号长文|剧本片段|其他","length":800,"why":"为什么这个灵感配这个文体与篇幅，一句话"}]}',
  }], validateGenres, { maxTokens: 700 });
  p.genreOptions = out.value.options;
  saveNow();
  return out.value.options;
}

async function generateWritingPrompt(p) {
  const provider = providerForTask('writingPrompt');
  if (!provider) throw new Error('还没有配置服务商');
  const c = p.currentIdea || {};
  const target = p.targetLength || db.prefs.defaultLength;
  const out = await runTask('writingPrompt', provider, [{
    role: 'user',
    content: '灵感方向：' + c.title + '。' + c.direction + '\n切入角度：' + (c.angle || '—') +
      (c.hook ? '\n开场钩子：' + c.hook : '') +
      (p.analysis ? '\n素材分析：主题 ' + p.analysis.themes.join('、') + '；可复用细节 ' + p.analysis.materials.join('；') : '\n（本次没有素材，凭方向本身写）') +
      '\n目标文体：' + p.genre + '；目标字数：' + target + '；人称偏好：' + db.prefs.defaultPerson +
      feedbackBlock(p.id) +
      '\n\n输出 JSON：{"title":["候选标题1","候选标题2","候选标题3"],"coreIdea":"一句话核心表达",' +
      '"structure":[{"section":"段落名","goal":"这一段要完成的叙事或论证任务","words":200}],' +
      '"mustInclude":["必须出现的具体细节3-6条"],"avoid":["必须避免的俗套或口癖3-5条"],' +
      '"hardConstraints":{"genre":"' + p.genre + '","person":"' + db.prefs.defaultPerson + '","tense":"过去","targetLength":' + target + '}}' +
      '。structure 各段 words 之和必须等于 ' + target + '，误差不超过 10%。',
  }], (raw) => validateWritingPrompt(raw, target), { maxTokens: 1800 });
  const hc = out.value.hardConstraints;
  hc.genre = p.genre;
  hc.person = db.prefs.defaultPerson;
  hc.targetLength = target;
  p.writingPrompt = out.value;
  return out;
}

async function generateStylePrompt(p, works) {
  const provider = providerForTask('style');
  if (!provider) throw new Error('还没有配置服务商');
  const joined = works.map((w, i) => {
    const s = sampleText(w.rawText, 'style');
    return '【样本 ' + (i + 1) + '：' + w.title + '，共 ' + s.total + ' 字' + (s.sampled ? '，已抽取 ' + s.used + ' 字' : '') + '】\n' + s.text;
  }).join('\n\n');
  const out = await runTask('style', provider, [{
    role: 'user',
    content: '下面是作者自己的文本，省略处用 …[略]… 标记。先分析文风，再写出一条可直接粘贴进模型的文风指令。\n\n' + joined +
      feedbackBlock(p.id) +
      '\n\n输出 JSON：{"analysis":{"sentenceLength":"短句为主或长短交错，带例证","rhythm":"节奏描述","person":"常用人称",' +
      '"diction":"词汇偏好，举5个实际用过的词","rhetoric":"偏好的修辞手法，举2例","punctuation":"标点习惯","taboo":["该作者明显不用的写法2-3条"]},' +
      '"stylePrompt":"150-300字，只写怎么写不写写什么，开头必须写明：在不违反给定体裁、人称与篇幅要求的前提下。"}',
  }], validateStyle, { maxTokens: 1600 });
  p.styleAnalysis = out.value.analysis;
  p.stylePrompt = out.value.stylePrompt;
  return out;
}

function buildDraftSystem(p) {
  const wp = p.writingPrompt;
  const hc = wp.hardConstraints;
  const lines = [
    '你是一名中文作者。按下面的写作提示词完成一篇' + hc.genre + '，全文约 ' + hc.targetLength + ' 字。',
    '【硬性要求，不可违反】体裁：' + hc.genre + '；人称：' + hc.person + '；时态：' + hc.tense + '；篇幅：约 ' + hc.targetLength + ' 字。',
    '【核心表达】' + wp.coreIdea,
    '【结构骨架】\n' + wp.structure.map((s, i) => (i + 1) + '. ' + s.section + '（约 ' + s.words + ' 字）：' + s.goal).join('\n'),
    '【必须出现的具体细节】\n' + wp.mustInclude.map((m) => '- ' + m).join('\n'),
    '【必须避免】\n' + wp.avoid.map((m) => '- ' + m).join('\n'),
  ];
  if (p.stylePrompt) {
    lines.push('【文风要求】以下文风指令在不违反上述体裁、人称与篇幅要求的前提下适用：\n' + p.stylePrompt);
  }
  return lines.join('\n\n');
}

async function runDraft(p, onText) {
  const provider = providerForTask('draft');
  if (!provider) throw new Error('还没有配置服务商');
  const wp = p.writingPrompt;
  const target = wp.hardConstraints.targetLength;
  const system = buildDraftSystem(p);
  const fb = feedbackBlock(p.id);
  const segs = wp.structure;
  const out = { text: '', ms: 0 };

  if (target <= 1500 || segs.length < 2) {
    const res = await chatStream(provider, [
      { role: 'system', content: system },
      { role: 'user', content: '请写全文，直接给正文，不要标题、不要解释、不要分段小标题。' + fb },
    ], { maxTokens: Math.ceil(target * 2.2), onDelta: (d, full) => onText(full, false) });
    out.text = res.content;
    out.ms = res.ms;
  } else {
    let written = '';
    for (let i = 0; i < segs.length; i += 1) {
      const s = segs[i];
      const res = await chatStream(provider, [
        { role: 'system', content: system },
        {
          role: 'user',
          content: '全文骨架：\n' + segs.map((x, j) => (j + 1) + '. ' + x.section + '（约 ' + x.words + ' 字）').join('\n') +
            (written ? '\n\n已写部分的结尾：\n…' + written.slice(-300) : '\n\n这是开头，前面还没有内容。') +
            '\n\n现在只写第 ' + (i + 1) + ' 段「' + s.section + '」：' + s.goal +
            '\n要求约 ' + s.words + ' 字，直接输出这一段正文，不要写小标题，不要复述前面内容。' + fb,
        },
      ], { maxTokens: Math.ceil(s.words * 2.6), onDelta: (d, full) => onText(written + full, false) });
      out.ms += res.ms;
      written = (written ? written + '\n\n' : '') + res.content.trim();
      onText(written, false);
    }
    out.text = written;
  }

  const got = countChars(out.text);
  if (Math.abs(got - target) / target > 0.15) {
    onText(out.text, true, '字数 ' + got + ' 与目标 ' + target + ' 差距较大，正在调整…');
    const adj = await chatOnce(provider, [
      { role: 'system', content: system },
      {
        role: 'user',
        content: '下面这篇稿子目前 ' + got + ' 字，目标是 ' + target + ' 字（允许 ±10%）。' +
          (got > target ? '请删减到目标字数，保留结构骨架和必须出现的细节。' : '请补写到目标字数，不要新增小标题。') +
          '\n只输出调整后的全文。\n\n' + out.text,
      },
    ], { maxTokens: Math.ceil(target * 2.4) });
    out.text = adj.content;
    out.ms += adj.ms;
    onText(out.text, false);
  }
  return out;
}

/* ------------------------- 工作台交互 ------------------------- */

actions.useExample = function (btn) {
  const text = btn.getAttribute('data-id');
  const box = document.querySelector('[data-input="ideaSeed"]') || document.getElementById('landingIdea');
  if (box) box.value = text;
  const p = projectById(ui.params.id);
  if (p && box && box.hasAttribute('data-input')) { p.ideaSeed = text; save(); }
  ui.landingIdea = document.getElementById('landingIdea') ? text : ui.landingIdea;
  const start = document.getElementById('landingStart');
  if (start) start.disabled = !text.trim() || !db.providers.length;
};

async function runFlow(key, fn) {
  if (ui.busy) return undefined;
  ui.busy = key;
  ui.errors[key] = null;
  const stop = startTimer(key);
  render();
  try {
    const out = await fn();
    ui.ms[key] = stop();
    return out;
  } catch (err) {
    stop();
    ui.errors[key] = err;
    toast(err.reason || err.message || String(err), 'error');
  } finally {
    ui.busy = null;
    render();
  }
}

actions.genIdeas = function (btn) {
  const p = projectById(btn.getAttribute('data-id') || ui.params.id);
  if (!p) return;
  const box = document.querySelector('[data-input="ideaSeed"]');
  if (box) p.ideaSeed = box.value.trim() || null;
  if (p.state === 'DRAFT' && !p.ideaSeed) return toast('先写一句，或点右边让我发挥', 'error');
  runFlow('ideas', async () => {
    if (inspirationTexts(p).length) {
      ui.busy = 'analyze';
      render();
      ui.busy = 'ideas';
      try {
        await runAnalyze(p);
      } catch (err) {
        p.analysis = null;
        toast('素材分析失败，本次改用无素材路径：' + (err.reason || err.message), 'error');
      }
    }
    await generateIdeas(p);
  });
};

actions.genIdeasBlind = function (btn) {
  const p = projectById(btn.getAttribute('data-id') || ui.params.id);
  if (!p) return;
  p.ideaSeed = null;
  saveNow();
  runFlow('ideas', async () => { await generateIdeas(p); });
};

actions.swapIdeas = function (btn) {
  const p = projectById(btn.getAttribute('data-id') || ui.params.id);
  if (!p) return;
  const shown = (p.ideaCards || []).map((c) => c.title + '：' + c.direction);
  p.excludedIdeas = Array.from(new Set(p.excludedIdeas.concat(shown)));
  p.ideaCards = [];
  saveNow();
  runFlow('ideas', async () => {
    await generateIdeas(p);
    if (p.ideaCards.length < 2) await generateIdeas(p);
    if (!p.ideaCards.length) toast('这一批与看过的方向重复过多，没有新卡片', 'error');
  });
};

actions.pickIdea = function (btn) {
  const p = projectById(btn.getAttribute('data-id') || ui.params.id);
  const i = Number(btn.getAttribute('data-i'));
  const card = p.ideaCards[i];
  p.ideaCards.forEach((c, j) => { c.selected = j === i; });
  p.currentIdea = card;
  p.excludedIdeas = Array.from(new Set(p.excludedIdeas.concat(
    p.ideaCards.filter((c) => c !== card).map((c) => c.title + '：' + c.direction))));
  p.genre = GENRES.includes(card.suggestedGenre) ? card.suggestedGenre : db.prefs.defaultGenre;
  p.targetLength = db.prefs.defaultLength;
  p.title = card.title;
  move(p, 'IDEA_SELECTED');
  saveNow();
  runFlow('genre', async () => { await recommendGenre(p); });
};

actions.pickGenre = function (btn) {
  const p = projectById(btn.getAttribute('data-id') || ui.params.id);
  const o = p.genreOptions[Number(btn.getAttribute('data-i'))];
  p.genre = o.genre;
  p.targetLength = o.length;
  saveNow();
  render();
};

actions.setGenre = function (btn) {
  const p = projectById(btn.getAttribute('data-pid'));
  p.genre = btn.getAttribute('data-id');
  saveNow();
  render();
};

changes.freeGenre = function (input) {
  const p = projectById(input.getAttribute('data-pid'));
  if (input.value.trim()) p.genre = input.value.trim();
  save();
};

actions.setLengthP = function (btn) {
  const p = projectById(btn.getAttribute('data-pid'));
  p.targetLength = Number(btn.getAttribute('data-id'));
  saveNow();
  render();
};

changes.freeLength = function (input) {
  const p = projectById(input.getAttribute('data-pid'));
  const v = Number(input.value);
  if (v >= 200 && v <= 8000) p.targetLength = Math.round(v);
  save();
};

actions.recGenre = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  runFlow('genre', async () => { await recommendGenre(p); });
};

actions.toPrompt = function (btn) {
  const p = projectById(btn.getAttribute('data-id') || ui.params.id);
  if (!p.genre) return toast('先选一个文体', 'error');
  if (!p.targetLength) return toast('先定目标字数', 'error');
  if (p.writingPrompt) {
    if (canMove(p.state, 'PROMPT_REVIEW')) move(p, 'PROMPT_REVIEW');
    return setRoute('promptReview', { id: p.id });
  }
  if (p.state === 'IDEA_SELECTED') move(p, 'GENRE_SET');
  runFlow('prompt', async () => {
    await generateWritingPrompt(p);
    if (canMove(p.state, 'PROMPT_REVIEW')) move(p, 'PROMPT_REVIEW');
    saveNow();
    setRoute('promptReview', { id: p.id });
  });
};

actions.pickInspiration = function () {
  filePicker('inspiration');
};

actions.pasteInspiration = function () {
  const p = projectById(ui.params.id);
  pasteWorkInto(p, 'inspiration');
};

function pasteWorkInto(p, purpose) {
  dialog({
    title: '粘贴素材文本',
    confirmText: '加入本次素材',
    body: '<label class="field"><span>标题</span><input class="input" id="piTitle" placeholder="例如：修表师傅的采访笔记"></label>' +
      '<label class="field"><span>正文</span><textarea class="textarea textarea-hero" id="piText" placeholder="支持从加密 PDF、图片、网页里复制出来的文字"></textarea></label>',
    onConfirm: () => {
      const text = document.getElementById('piText').value.trim();
      if (!text) throw new Error('文本是空的');
      const w = addWork(document.getElementById('piTitle').value.trim() || '粘贴素材', text, 'paste', purpose);
      if (p && !p.workIds.includes(w.id)) p.workIds.push(w.id);
      saveNow();
      toast('已加入本次素材');
      render();
      bindDropZone();
    },
  });
}

actions.removeInspiration = function (btn) {
  const p = projectById(btn.getAttribute('data-pid'));
  const id = btn.getAttribute('data-id');
  p.workIds = p.workIds.filter((x) => x !== id);
  saveNow();
  render();
  bindDropZone();
};

function bindDropZone() {
  const zone = document.getElementById('dropZone');
  if (!zone) return;
  const p = projectById(ui.params.id);
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => {
    e.preventDefault();
    zone.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, (e) => {
    e.preventDefault();
    zone.classList.remove('over');
  }));
  zone.addEventListener('drop', async (e) => {
    const files = Array.from(e.dataTransfer.files).slice(0, 5);
    if (!files.length) return;
    await ingestFilesForProject(p, files);
  });
  zone.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    filePickerForProject(p);
  });
}

function filePickerForProject(p) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.txt,.md,.markdown,.docx,.pdf';
  input.multiple = true;
  input.onchange = () => {
    const files = Array.from(input.files).slice(0, 5);
    if (files.length) ingestFilesForProject(p, files);
  };
  input.click();
}

async function ingestFilesForProject(p, files) {
  let okCount = 0;
  const bad = [];
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) { bad.push({ name: file.name, msg: '超过 20MB，改用粘贴文本' }); continue; }
    try {
      const text = String(await parseFile(file) || '').replace(/\n{3,}/g, '\n\n').trim();
      if (!text) { bad.push({ name: file.name, msg: '没有解析到文字，可能是扫描版，试试粘贴文本' }); continue; }
      const w = addWork(file.name.replace(/\.[^.]+$/, ''), text, 'upload', 'inspiration');
      p.workIds.push(w.id);
      okCount += 1;
    } catch (err) {
      bad.push({ name: file.name, msg: err.message || String(err) });
    }
  }
  saveNow();
  if (okCount) toast('已解析 ' + okCount + ' 份素材');
  if (bad.length) {
    dialog({
      title: '有文件没能解析',
      cancelText: '关闭',
      confirmText: '改用粘贴文本',
      body: bad.map((b) => '<div class="banner err">' + icon('error', 'ic-sm') + '<span>' + esc(b.name) + '：' + esc(b.msg) + '</span></div>').join(''),
      onConfirm: () => { pasteWorkInto(p, 'inspiration'); return false; },
    });
  }
  render();
  bindDropZone();
}

/* ------------------------- 屏幕：提示词确认 ------------------------- */

screens.promptReview = function () {
  const p = projectById(ui.params.id) || projectById(db.lastProjectId);
  if (!p || !p.writingPrompt) {
    return appbar({ title: '提示词确认', back: true }) + page(emptyState('edit_note', '还没有写作提示词', '回到工作台，先选方向、定文体，再生成提示词。',
      '<button class="btn" data-act="backToWorkbench" data-id="' + (p ? p.id : '') + '">' + icon('arrow_back') + '回到工作台</button>'));
  }
  db.lastProjectId = p.id;
  return appbar({ title: '提示词确认', back: true, actions: [{ icon: 'edit', act: 'editPrompt', id: p.id, title: '编辑' }] }) +
    page(
      stepBar(p.state) +
      writingPromptCard(p) +
      (ui.busy === 'prompt' ? busyWrap('prompt', '正在按你的意见重生写作提示词…') : (ui.errors.prompt ? errorCard(ui.errors.prompt, 'regenPrompt', p.id) : '')) +
      (p.state === 'PROMPT_REVIEW' ? '' : styleStep(p)) +
      (p.styleAnalysis ? stylePromptCard(p) : ''),
      true,
    ) +
    actionbar(p);
};

function writingPromptCard(p) {
  const wp = p.writingPrompt;
  const sum = wp.structure.reduce((a, s) => a + s.words, 0);
  const edit = ui.editingPrompt;
  return '<div class="card card-out">' +
    '<div class="row"><span class="badge step">写作提示词</span><span class="label-sm">管“写什么”</span><span class="spacer"></span>' +
    '<button class="btn btn-text" data-act="editPrompt" data-id="' + p.id + '">' + icon(edit ? 'done_all' : 'edit', 'ic-sm') + (edit ? '完成编辑' : '编辑') + '</button></div>' +
    (edit ? editingPromptForm(p) :
      '<p class="title">' + esc(wp.title.join(' / ')) + '</p>' +
      '<p class="body">' + esc(wp.coreIdea) + '</p>' +
      '<div class="prompt-block">' + wp.structure.map((s) =>
        '<div class="seg-row"><span class="chip-tag">' + s.words + ' 字</span><div class="min0"><b>' + esc(s.section) + '</b>' +
        '<p class="label">' + esc(s.goal) + '</p></div></div>').join('') + '</div>' +
      '<p class="label-sm">骨架合计 ' + sum + ' 字 · 目标 ' + wp.hardConstraints.targetLength + ' 字' +
      (Math.abs(sum - wp.hardConstraints.targetLength) / wp.hardConstraints.targetLength > 0.1 ? '（偏差超过 10%，建议编辑）' : '') + '</p>' +
      '<div class="prompt-block"><div class="prompt-line">' + icon('check', 'ic-sm') + '<div>' +
      wp.mustInclude.map((m) => '<span class="chip-tag ok" style="margin-right:6px">' + esc(m) + '</span>').join('') + '</div></div>' +
      '<div class="prompt-line">' + icon('close', 'ic-sm') + '<div>' +
      wp.avoid.map((m) => '<span class="chip-tag warn" style="margin-right:6px">' + esc(m) + '</span>').join('') + '</div></div></div>' +
      '<p class="label-sm">硬约束：' + esc(wp.hardConstraints.genre) + ' · ' + esc(wp.hardConstraints.person) + ' · ' +
      esc(wp.hardConstraints.tense) + '时 · 约 ' + wp.hardConstraints.targetLength + ' 字</p>') +
    '</div>';
}

function editingPromptForm(p) {
  const wp = p.writingPrompt;
  return '<label class="field"><span>候选标题（每行一个）</span><textarea class="textarea" id="epTitle" style="min-height:80px">' + esc(wp.title.join('\n')) + '</textarea></label>' +
    '<label class="field"><span>核心表达</span><textarea class="textarea" id="epCore" style="min-height:64px">' + esc(wp.coreIdea) + '</textarea></label>' +
    '<div class="field"><span>结构骨架（段落名 / 任务 / 字数）</span>' +
    wp.structure.map((s, i) => '<div class="seg-row">' +
      '<input class="input" style="flex:1" data-seg="section" data-i="' + i + '" value="' + esc(s.section) + '">' +
      '<input class="input" style="flex:2" data-seg="goal" data-i="' + i + '" value="' + esc(s.goal) + '">' +
      '<input class="input" type="number" style="width:74px;text-align:right" data-seg="words" data-i="' + i + '" value="' + s.words + '"></div>').join('') +
    '<p class="label-sm">合计 <span data-seg-sum>' + wp.structure.reduce((a, x) => a + x.words, 0) + '</span> 字 · 目标 ' + wp.hardConstraints.targetLength + ' 字</p></div>' +
    '<label class="field"><span>必须出现（每行一条）</span><textarea class="textarea" id="epMust" style="min-height:80px">' + esc(wp.mustInclude.join('\n')) + '</textarea></label>' +
    '<label class="field"><span>必须避免（每行一条）</span><textarea class="textarea" id="epAvoid" style="min-height:80px">' + esc(wp.avoid.join('\n')) + '</textarea></label>' +
    '<div class="btn-row"><button class="btn" data-act="savePrompt" data-id="' + p.id + '">' + icon('save') + '保存修改</button></div>';
}

function styleStep(p) {
  if (p.state === 'STYLE_PENDING') {
    const works = p.styleWorkIds.map((id) => db.works.find((w) => w.id === id)).filter(Boolean);
    const pick = db.works.filter((w) => w.purpose === 'style');
    return '<div class="card">' + secTitle('edit_note', '要上传自己的作品学文风吗？') +
      '<p class="label">这一步与灵感素材互不共用。没有样本也能直接开写。</p>' +
      (pick.length ? '<div class="chips">' + pick.map((w) =>
        '<button class="chip" data-act="toggleStyleWork" data-id="' + w.id + '" data-pid="' + p.id + '" aria-pressed="' + p.styleWorkIds.includes(w.id) + '">' +
        icon('description', 'ic-sm') + esc(w.title) + '</button>').join('') + '</div>' : '') +
      (works.length ? '<div class="label-sm">' + works.map((w) => esc(w.title) + ' ' + fmtNum(w.charCount) + ' 字').join(' · ') + '</div>' : '') +
      (ui.busy === 'style' ? busyWrap('style', '正在分析文风并生成文风提示词…') : '') +
      (ui.errors.style ? errorCard(ui.errors.style, 'runStyle', p.id) : '') +
      '<div class="btn-row">' +
      '<button class="btn btn-out" data-act="skipStyle" data-id="' + p.id + '">' + icon('arrow_forward') + '跳过，直接写</button>' +
      '<button class="btn btn-tonal" data-act="pickStyleFile" data-id="' + p.id + '">' + icon('upload_file') + '上传样本</button>' +
      '<button class="btn btn-text" data-act="pasteStyle" data-id="' + p.id + '">' + icon('content_paste') + '粘贴</button>' +
      '<button class="btn" data-act="runStyle" data-id="' + p.id + '"' + (works.length ? '' : ' disabled') + '>' + icon('auto_awesome') + '分析文风</button>' +
      '</div></div>';
  }
  return '';
}

function stylePromptCard(p) {
  const a = p.styleAnalysis || {};
  return '<div class="card card-out">' +
    '<div class="row"><span class="badge step">文风提示词</span><span class="label-sm">管“怎么写”</span></div>' +
    '<div class="chips">' + [['sentenceLength', '句长'], ['rhythm', '节奏'], ['person', '人称'], ['diction', '词汇'], ['rhetoric', '修辞'], ['punctuation', '标点']]
      .map(([k, label]) => '<span class="chip-tag">' + label + '：' + esc(String(a[k] || '—').slice(0, 24)) + '</span>').join('') + '</div>' +
    (a.taboo && a.taboo.length ? '<p class="label-sm">明显不用：' + esc(a.taboo.join('、')) + '</p>' : '') +
    '<label class="field"><span>可编辑</span><textarea class="textarea" data-change="stylePromptText" data-pid="' + p.id + '" style="min-height:120px">' + esc(p.stylePrompt || '') + '</textarea></label>' +
    (ui.busy === 'style' ? busyWrap('style', '正在重生文风提示词…') : '') +
    (ui.errors.style ? errorCard(ui.errors.style, 'runStyle', p.id) : '') +
    '</div>';
}

changes.stylePromptText = function (input) {
  const p = projectById(input.getAttribute('data-pid'));
  p.stylePrompt = input.value;
  save();
};

function actionbar(p) {
  if (p.state === 'PROMPT_REVIEW') {
    return '<footer class="actionbar">' +
      '<button class="btn btn-out" data-act="rejectPrompt" data-id="' + p.id + '">' + icon('refresh') + '不满意，重来</button>' +
      '<button class="btn" data-act="approvePrompt" data-id="' + p.id + '">' + icon('check') + '满意，下一步</button></footer>';
  }
  if (p.state === 'STYLE_READY') {
    return '<footer class="actionbar">' +
      '<button class="btn btn-out" data-act="rejectStyle" data-id="' + p.id + '">' + icon('refresh') + '不满意，重来</button>' +
      '<button class="btn" data-act="approveStyle" data-id="' + p.id + '">' + icon('play_arrow') + '满意，开始写正文</button></footer>';
  }
  if (p.state === 'STYLE_PENDING') {
    return '<footer class="actionbar">' +
      '<button class="btn btn-out" data-act="skipStyle" data-id="' + p.id + '">' + icon('arrow_forward') + '跳过文风，直接写</button>' +
      '<span class="spacer"></span></footer>';
  }
  return '';
}

actions.backToWorkbench = function (btn) {
  setRoute('workbench', { id: btn.getAttribute('data-id') || ui.params.id });
};

actions.editPrompt = function () {
  ui.editingPrompt = !ui.editingPrompt;
  render();
};

actions.savePrompt = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  const lines = (id) => document.getElementById(id).value.split('\n').map((x) => x.trim()).filter(Boolean);
  p.writingPrompt.title = lines('epTitle').slice(0, 3);
  p.writingPrompt.coreIdea = document.getElementById('epCore').value.trim();
  p.writingPrompt.mustInclude = lines('epMust');
  p.writingPrompt.avoid = lines('epAvoid');
  document.querySelectorAll('[data-seg]').forEach((input) => {
    const i = Number(input.getAttribute('data-i'));
    const key = input.getAttribute('data-seg');
    p.writingPrompt.structure[i][key] = key === 'words' ? Number(input.value) || 0 : input.value;
  });
  p.writingPrompt.hardConstraints.targetLength = p.targetLength || p.writingPrompt.hardConstraints.targetLength;
  ui.editingPrompt = false;
  saveNow();
  toast('提示词已保存');
  render();
};

const PROMPT_TAGS = ['太抽象', '没抓住我', '结构乱', '语气不对', '太长', '太短', '太AI味', '俗套'];

function feedbackDialog(title, tags, onSend) {
  dialog({
    title,
    confirmText: '提交并重生',
    body: '<p class="label">选几个标签，再补一句具体意见；重生时会把这些一并喂给模型。</p>' +
      '<div class="chips">' + tags.map((t) => '<button class="chip" data-fb="' + esc(t) + '" aria-pressed="false">' + esc(t) + '</button>').join('') + '</div>' +
      '<label class="field"><span>自由输入</span><textarea class="textarea" id="fbNote" placeholder="例如：开头太空，先把那个人写出来"></textarea></label>',
    onConfirm: () => {
      const picked = Array.from(document.querySelectorAll('[data-fb][aria-pressed="true"]')).map((x) => x.getAttribute('data-fb'));
      const note = document.getElementById('fbNote').value.trim();
      if (!picked.length && !note) throw new Error('至少选一个标签或写一句意见');
      onSend(picked, note);
    },
  });
  document.querySelectorAll('[data-fb]').forEach((chip) => chip.addEventListener('click', () => {
    chip.setAttribute('aria-pressed', String(chip.getAttribute('aria-pressed') !== 'true'));
  }));
}

actions.rejectPrompt = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  feedbackDialog('哪里不满意？', PROMPT_TAGS, (tags, note) => {
    addFeedback(p.id, 'writingPrompt', tags, note);
    runFlow('prompt', async () => {
      await generateWritingPrompt(p);
      saveNow();
      toast('已按你的意见重生提示词');
    });
  });
};

actions.regenPrompt = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  feedbackDialog('哪里不满意？', PROMPT_TAGS, (tags, note) => {
    addFeedback(p.id, 'writingPrompt', tags, note);
    runFlow('prompt', async () => {
      await generateWritingPrompt(p);
      saveNow();
    });
  });
};

actions.approvePrompt = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  move(p, 'STYLE_PENDING');
  saveNow();
  render();
};

actions.skipStyle = function (btn) {
  const p = projectById(btn.getAttribute('data-id') || ui.params.id);
  if (p.state === 'STYLE_PENDING') move(p, 'DRAFTING');
  saveNow();
  setRoute('editor', { id: p.id });
  startDraftGen(p);
};

actions.pickStyleFile = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.txt,.md,.markdown,.docx,.pdf';
  input.multiple = true;
  input.onchange = async () => {
    const files = Array.from(input.files).slice(0, 5);
    if (!files.length) return;
    await ingestStyleFiles(p, files);
  };
  input.click();
};

async function ingestStyleFiles(p, files) {
  const bad = [];
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) { bad.push({ name: file.name, msg: '超过 20MB，改用粘贴文本' }); continue; }
    try {
      const text = String(await parseFile(file) || '').replace(/\n{3,}/g, '\n\n').trim();
      if (!text) { bad.push({ name: file.name, msg: '这个文件没有文字层，试试粘贴文本' }); continue; }
      const w = addWork(file.name.replace(/\.[^.]+$/, ''), text, 'upload', 'style');
      p.styleWorkIds.push(w.id);
    } catch (err) {
      bad.push({ name: file.name, msg: err.message || String(err) });
    }
  }
  saveNow();
  if (bad.length) {
    dialog({
      title: '有文件没能解析',
      cancelText: '关闭',
      confirmText: '改用粘贴文本',
      body: bad.map((b) => '<div class="banner err">' + icon('error', 'ic-sm') + '<span>' + esc(b.name) + '：' + esc(b.msg) + '</span></div>').join(''),
      onConfirm: () => { actions.pasteStyle({ getAttribute: () => p.id }); return false; },
    });
  }
  render();
}

actions.pasteStyle = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  dialog({
    title: '粘贴文风样本',
    confirmText: '加入样本',
    body: '<label class="field"><span>标题</span><input class="input" id="psTitle" placeholder="例如：我写的《南方周末》稿子"></label>' +
      '<label class="field"><span>正文（≤8000 字用于分析，超长会自动抽样）</span><textarea class="textarea textarea-hero" id="psText"></textarea></label>',
    onConfirm: () => {
      const text = document.getElementById('psText').value.trim();
      if (!text) throw new Error('文本是空的');
      const w = addWork(document.getElementById('psTitle').value.trim() || '粘贴样本', text, 'paste', 'style');
      p.styleWorkIds.push(w.id);
      saveNow();
      toast('已加入文风样本');
      render();
    },
  });
};

actions.toggleStyleWork = function (btn) {
  const p = projectById(btn.getAttribute('data-pid'));
  const id = btn.getAttribute('data-id');
  p.styleWorkIds = p.styleWorkIds.includes(id) ? p.styleWorkIds.filter((x) => x !== id) : p.styleWorkIds.concat(id);
  saveNow();
  render();
};

actions.runStyle = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  const works = p.styleWorkIds.map((id) => db.works.find((w) => w.id === id)).filter(Boolean);
  if (!works.length) return toast('先上传或选择文风样本', 'error');
  runFlow('style', async () => {
    await generateStylePrompt(p, works);
    if (canMove(p.state, 'STYLE_READY')) move(p, 'STYLE_READY');
    saveNow();
    toast('文风提示词已生成');
  });
};

actions.rejectStyle = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  feedbackDialog('文风哪里不对？', ['太AI味', '不像我', '太平', '太做作', '口癖没抓到', '节奏不对'], (tags, note) => {
    addFeedback(p.id, 'stylePrompt', tags, note);
    actions.runStyle({ getAttribute: () => p.id });
  });
};

actions.approveStyle = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  move(p, 'DRAFTING');
  saveNow();
  setRoute('editor', { id: p.id });
  startDraftGen(p);
};

/* ------------------------- 屏幕：正文编辑 ------------------------- */

let versionOpen = null;

screens.editor = function () {
  const p = projectById(ui.params.id) || projectById(db.lastProjectId);
  if (!p || !p.writingPrompt) {
    return appbar({ title: '正文编辑', back: true }) + page(emptyState('description', '还没有正文', '回到提示词确认页，把两份提示词定下来就能开写。',
      '<button class="btn" data-act="backToWorkbench" data-id="' + (p ? p.id : '') + '">' + icon('arrow_back') + '回到工作台</button>'));
  }
  db.lastProjectId = p.id;
  const list = draftsOf(p.id);
  const active = list.find((d) => d.id === (p.activeDraftId || (list[list.length - 1] || {}).id)) || null;
  const target = p.writingPrompt.hardConstraints.targetLength;

  return appbar({ title: p.title, back: true, actions: [{ icon: 'more_vert', act: 'projectMenu', id: p.id, title: '更多' }] }) +
    page(
      stepBar(p.state) +
      '<div class="chips">' +
      '<button class="chip" data-act="openVersions" data-id="' + p.id + '">' + icon('history', 'ic-sm') + '版本 ' + list.length + '</button>' +
      '<button class="chip" data-act="regenDraft" data-id="' + p.id + '">' + icon('refresh', 'ic-sm') + '重新生成</button>' +
      '<button class="chip" data-act="exportMdOne" data-id="' + p.id + '">' + icon('download', 'ic-sm') + '导出 MD</button>' +
      '<button class="chip" data-act="exportTxtOne" data-id="' + p.id + '">' + icon('download', 'ic-sm') + '导出 TXT</button>' +
      '<button class="chip" data-act="copyDraft" data-id="' + p.id + '">' + icon('content_copy', 'ic-sm') + '复制全文</button>' +
      '</div>' +

      (list.length ? '<div class="chips">' +
        '<span class="chip-tag ok">' + icon('check', 'ic-sm') + ' 当前 v' + (active ? active.version : '—') + '</span>' +
        '<span class="chip-tag" data-count="draft">' + (active ? fmtNum(active.wordCount) : 0) + ' / ' + target + ' 字</span>' +
        '<span class="chip-tag">' + icon('pending', 'ic-sm') + ' 模型 ' + esc((active && active.modelName) || '—') + '</span>' +
        '<span class="chip-tag">' + icon('pending', 'ic-sm') + ' 用时 ' + fmtDur(active ? active.ms : 0) + '</span>' +
        (p.state === 'FINAL' ? '<span class="badge step">已定稿</span>' : '') + '</div>' : '') +

      (!list.length && !ui.busy
        ? '<div class="card">' + secTitle('play_arrow', '开始生成正文') +
          '<p class="label">' + (target > 1500 ? '目标 ' + target + ' 字，按结构骨架逐段生成再拼接。' : '目标 ' + target + ' 字，一次生成。') + '</p>' +
          (p.stylePrompt ? '<p class="label-sm">已带文风提示词。</p>' : '<p class="label-sm">未使用文风样本，按写作提示词直接写。</p>') +
          '<button class="btn btn-lg" data-act="startDraft" data-id="' + p.id + '">' + icon('play_arrow') + '生成 v1</button></div>'
        : '') +
      (ui.busy === 'draft' ? busyWrap('draft', '正在逐字生成…') : '') +
      (ui.errors.draft ? errorCard(ui.errors.draft, 'startDraft', p.id) : '') +

      '<label class="field"><span>标题</span><input class="input" data-change="draftTitle" data-pid="' + p.id + '" value="' + esc(p.draftTitle || (p.writingPrompt.title[0] || p.title)) + '"></label>' +
      (active || ui.draftText
        ? '<textarea class="textarea paper paper-edit" data-change="draftBody" data-pid="' + p.id + '" data-paper' +
          (ui.busy === 'draft' ? ' readonly' : '') + '>' + esc(ui.busy === 'draft' ? ui.draftText : (active ? active.content : '')) + '</textarea>'
        : '<div class="paper" data-paper>' + (list.length ? '' : '正文会在这里逐字出现。') + '</div>') +
      (active ? '<p class="label-sm">生成于 ' + fmtDate(active.createdAt) + ' · 服务商 ' +
        esc((providerById(active.providerId) || {}).label || '已删除') + ' · 提示词快照已随版本保存</p>' : ''),
      true,
    ) + (p.state === 'FINAL'
      ? '<footer class="actionbar"><button class="btn btn-out" data-act="reopenDraft" data-id="' + p.id + '">' + icon('edit') + '继续修改</button>' +
        '<button class="btn" data-act="exportMdOne" data-id="' + p.id + '">' + icon('download') + '导出定稿</button></footer>'
      : '<footer class="actionbar">' +
        '<button class="btn btn-out" data-act="rejectDraft" data-id="' + p.id + '">' + icon('refresh') + '不满意，重来</button>' +
        '<button class="btn" data-act="finalize" data-id="' + p.id + '"' + (active ? '' : ' disabled') + '>' + icon('done_all') + '满意，定稿</button></footer>');
};

changes.draftTitle = function (input) {
  const p = projectById(input.getAttribute('data-pid'));
  p.draftTitle = input.value;
  if (p.activeDraftId) {
    const d = db.drafts.find((x) => x.id === p.activeDraftId);
    if (d) d.title = input.value;
  }
  save();
};

changes.draftBody = function (input) {
  const p = projectById(input.getAttribute('data-pid'));
  const d = db.drafts.find((x) => x.id === p.activeDraftId) || draftsOf(p.id).slice(-1)[0];
  if (d && !ui.busy) {
    d.content = input.value;
    d.wordCount = countChars(input.value);
    d.editedAt = Date.now();
    const chip = document.querySelector('[data-count="draft"]');
    if (chip) chip.textContent = fmtNum(d.wordCount) + ' / ' + (p.targetLength || db.prefs.defaultLength) + ' 字';
    save();
  }
};

function startDraftGen(p) {
  if (ui.busy) return undefined;
  ui.draftText = '';
  return runFlow('draft', async () => {
    try {
      const out = await runDraft(p, (full, adjust, note) => {
        ui.draftText = full;
        const box = document.querySelector('[data-paper]');
        if (box) {
          box.value = full;
          box.scrollTop = box.scrollHeight;
        }
        const chip = document.querySelector('[data-elapsed="draft"]');
        if (chip && note) chip.textContent = note;
      });
      const provider = providerForTask('draft');
      const draft = addDraft(p, out.text.trim(), {
        providerId: provider.id,
        modelName: provider.modelName,
        ms: Math.round(out.ms),
      });
      p.activeDraftId = draft.id;
      if (!p.draftTitle) p.draftTitle = p.writingPrompt.title[0] || p.title;
      saveNow();
      toast('v' + draft.version + ' 已生成 · ' + fmtNum(draft.wordCount) + ' 字 · 用时 ' + fmtDur(out.ms));
      return draft;
    } finally {
      ui.draftText = '';
    }
  });
}

actions.startDraft = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  if (!p.writingPrompt) return toast('先生成写作提示词', 'error');
  startDraftGen(p);
};

actions.regenDraft = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  actions.rejectDraft({ getAttribute: () => p.id });
};

actions.rejectDraft = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  feedbackDialog('这一版哪里不对？', ['太抽象', '语气不对', '结构乱', '没抓住我', '太长', '太短', '太AI味'], (tags, note) => {
    const last = draftsOf(p.id).slice(-1)[0];
    if (last) {
      last.rejected = true;
      last.rejectTags = tags;
      last.rejectNote = note || null;
    }
    addFeedback(p.id, 'draft', tags, note);
    saveNow();
    startDraftGen(p);
  });
};

actions.finalize = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  const last = draftsOf(p.id).slice(-1)[0];
  if (!last) return toast('还没有正文版本', 'error');
  move(p, 'FINAL');
  p.finalDraftId = last.id;
  saveNow();
  toast('已定稿，v' + last.version);
  render();
};

actions.reopenDraft = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  move(p, 'DRAFTING');
  saveNow();
  render();
};

actions.openVersions = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  const list = draftsOf(p.id);
  if (!list.length) return toast('还没有生成过正文', 'error');
  versionOpen = list[list.length - 1].id;
  dialog({
    title: '正文版本（' + list.length + '）',
    cancelText: '关闭',
    confirmText: '用这一版继续',
    width: 720,
    body: '<div class="chips">' + list.map((d) =>
      '<button class="chip" data-ver="' + d.id + '" aria-pressed="' + (d.id === versionOpen) + '">' + icon('history', 'ic-sm') + 'v' + d.version +
      (d.rejected ? ' 已驳回' : '') + '</button>').join('') + '</div>' +
      '<div class="row"><button class="btn btn-text" data-act="diffVersions" data-pid="' + p.id + '">' + icon('content_copy', 'ic-sm') + '与上一版对比</button></div>' +
      '<div class="paper" id="verBody" style="max-height:50vh"></div>',
    onConfirm: () => {
      p.activeDraftId = versionOpen;
      saveNow();
      toast('已切换到该版本');
      render();
    },
  });
  const fill = () => {
    const d = db.drafts.find((x) => x.id === versionOpen);
    document.getElementById('verBody').textContent = d ? d.content : '';
  };
  fill();
  document.querySelectorAll('[data-ver]').forEach((chip) => chip.addEventListener('click', () => {
    versionOpen = chip.getAttribute('data-ver');
    document.querySelectorAll('[data-ver]').forEach((c) => c.setAttribute('aria-pressed', String(c.getAttribute('data-ver') === versionOpen)));
    fill();
  }));
};

actions.diffVersions = function (btn) {
  const p = projectById(btn.getAttribute('data-pid'));
  const list = draftsOf(p.id);
  const idx = list.findIndex((d) => d.id === versionOpen);
  if (idx < 1) return toast('没有更早的版本可以对比', 'error');
  const a = list[idx - 1].content.split(/\n{2,}/);
  const b = list[idx].content.split(/\n{2,}/);
  const marks = lcsDiff(a, b);
  dialog({
    title: 'v' + list[idx - 1].version + ' 对比 v' + list[idx].version,
    cancelText: null,
    confirmText: '关闭',
    width: 760,
    body: '<div class="card-grid">' +
      '<div><p class="label-sm">上一版</p><div class="paper" style="max-height:56vh">' +
      a.map((t, i) => '<p class="' + (marks.del.has(i) ? 'diff-del' : '') + '">' + esc(t) + '</p>').join('') + '</div></div>' +
      '<div><p class="label-sm">当前版</p><div class="paper" style="max-height:56vh">' +
      b.map((t, i) => '<p class="' + (marks.add.has(i) ? 'diff-add' : '') + '">' + esc(t) + '</p>').join('') + '</div></div></div>',
  });
};

/* 段落级 LCS 差异，用于版本并排对比 */
function lcsDiff(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const del = new Set();
  const add = new Set();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { del.add(i); i += 1; }
    else { add.add(j); j += 1; }
  }
  while (i < n) { del.add(i); i += 1; }
  while (j < m) { add.add(j); j += 1; }
  return { del, add };
}

/* ------------------------- 复制与导出 ------------------------- */

function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function safeName(name) {
  return String(name || '文章').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
}

function draftOf(p) {
  const list = draftsOf(p.id);
  return list.find((d) => d.id === p.activeDraftId) || list[list.length - 1] || null;
}

function markdownOf(p, d) {
  const wp = p.writingPrompt || {};
  return ['# ' + (p.draftTitle || wp.title?.[0] || p.title), '', d.content, '',
    '---', '',
    '- 状态：' + STAGE_LABEL[p.state] + ' · v' + d.version + ' · ' + d.wordCount + ' 字',
    '- 模型：' + ((providerById(d.providerId) || {}).label || '已删除') + ' / ' + d.modelName,
    '- 生成时间：' + fmtDate(d.createdAt),
    (p.stylePrompt ? '\n## 文风提示词\n\n' + p.stylePrompt + '\n' : ''),
  ].join('\n');
}

actions.copyDraft = async function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  const d = draftOf(p);
  if (!d) return toast('还没有正文', 'error');
  try {
    await navigator.clipboard.writeText(d.content);
    toast('全文已复制到剪贴板');
  } catch (err) {
    toast('浏览器没有授予剪贴板权限，请手动选中正文复制', 'error');
  }
};

actions.exportMdOne = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  const d = draftOf(p);
  if (!d) return toast('还没有正文', 'error');
  download(safeName(p.draftTitle || p.title) + '_v' + d.version + '.md', markdownOf(p, d), 'text/markdown;charset=utf-8');
};

actions.exportTxtOne = function (btn) {
  const p = projectById(btn.getAttribute('data-id'));
  const d = draftOf(p);
  if (!d) return toast('还没有正文', 'error');
  download(safeName(p.draftTitle || p.title) + '_v' + d.version + '.txt', (p.draftTitle || '') + '\n\n' + d.content);
};

actions.exportJson = function () {
  const copy = JSON.parse(JSON.stringify(db));
  copy.providers.forEach((p) => { p.apiKey = ''; });
  copy.users.forEach((u) => { u.salt = ''; u.passwordHash = ''; });
  download('写作辅助数据_' + fmtDate(Date.now()).replace(/[: ]/g, '-') + '.json', JSON.stringify(copy, null, 2), 'application/json;charset=utf-8');
  toast('已导出全部数据（不含 API Key 与口令）');
};

actions.exportMd = function () {
  const blocks = [];
  for (const p of db.projects) {
    for (const d of draftsOf(p.id)) {
      blocks.push(markdownOf(p, d));
    }
  }
  if (!blocks.length) return toast('还没有任何正文版本', 'error');
  download('全部文章_' + fmtDate(Date.now()).replace(/[: ]/g, '-') + '.md', blocks.join('\n\n\n'), 'text/markdown;charset=utf-8');
  toast('已导出 ' + blocks.length + ' 个版本');
};

actions.importData = function () {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch (err) {
      toast('这个文件不是合法的 JSON', 'error');
      return;
    }
    if (!data || !Array.isArray(data.works) || !Array.isArray(data.projects) || !Array.isArray(data.drafts)) {
      toast('这个文件不是本站导出的 JSON', 'error');
      return;
    }
    confirmDialog('导入备份数据？',
      '会把文件里的作品、会话、正文版本和反馈追加到这台设备，并重新编号，不会覆盖现有数据。API Key 与密码不在备份里，也不会被导入。',
      '追加导入',
      () => {
        const n = mergeBackup(data);
        toast('已导入 ' + n.works + ' 份作品、' + n.projects + ' 个会话、' + n.drafts + ' 个版本、' + n.feedback + ' 条反馈');
        render();
      });
  };
  input.click();
};

function mergeBackup(data) {
  const ids = { works: {}, projects: {}, drafts: {}, feedback: {} };
  const remap = (kind, oldId) => {
    if (!oldId) return null;
    if (!ids[kind][oldId]) ids[kind][oldId] = uid(kind.slice(0, 1));
    return ids[kind][oldId];
  };
  const counts = { works: 0, projects: 0, drafts: 0, feedback: 0 };

  for (const w of data.works) {
    if (!w || !w.id || typeof w.rawText !== 'string') continue;
    db.works.unshift({ ...w, id: remap('works', w.id) });
    counts.works += 1;
  }
  for (const p of data.projects) {
    if (!p || !p.id) continue;
    const copy = { ...p, id: remap('projects', p.id) };
    copy.workIds = (p.workIds || []).map((id) => remap('works', id)).filter(Boolean);
    copy.styleWorkIds = (p.styleWorkIds || []).map((id) => remap('works', id)).filter(Boolean);
    copy.excludedIdeas = Array.isArray(p.excludedIdeas) ? p.excludedIdeas : [];
    copy.ideaCards = Array.isArray(p.ideaCards) ? p.ideaCards : [];
    copy.genreOptions = Array.isArray(p.genreOptions) ? p.genreOptions : [];
    copy.finalDraftId = null;
    copy.activeDraftId = null;
    db.projects.unshift(copy);
    counts.projects += 1;
  }
  for (const d of data.drafts) {
    if (!d || !d.id || typeof d.content !== 'string') continue;
    const projectId = ids.projects[d.projectId];
    if (!projectById(projectId)) continue;
    db.drafts.push({ ...d, id: remap('drafts', d.id), projectId });
    counts.drafts += 1;
  }
  for (const f of Array.isArray(data.feedback) ? data.feedback : []) {
    if (!f || !f.id) continue;
    const projectId = ids.projects[f.projectId];
    if (!projectById(projectId)) continue;
    db.feedback.push({ ...f, id: remap('feedback', f.id), projectId, tags: Array.isArray(f.tags) ? f.tags : [] });
    counts.feedback += 1;
  }
  for (const p of data.projects) {
    if (!p || !p.id) continue;
    const target = projectById(ids.projects[p.id]);
    if (!target) continue;
    if (p.finalDraftId && ids.drafts[p.finalDraftId]) target.finalDraftId = ids.drafts[p.finalDraftId];
    if (p.activeDraftId && ids.drafts[p.activeDraftId]) target.activeDraftId = ids.drafts[p.activeDraftId];
  }
  saveNow();
  return counts;
}

/* ------------------------- 其余导航动作 ------------------------- */

actions.goLogin = function () { setRoute('login'); };
actions.goSettings = function () { setRoute('settings'); };
actions.goWorks = function () { setRoute('works'); };
actions.goProviders = function () { setRoute('settings', { id: 'providers' }); };
actions.goProjects = function () { setRoute('projects'); };

/* ------------------------- 输入事件与启动 ------------------------- */

document.addEventListener('input', (ev) => {
  const node = ev.target.closest('[data-input]');
  if (!node) return;
  const key = node.getAttribute('data-input');
  if (key === 'workQuery') {
    workQuery = node.value;
    const pos = node.selectionStart;
    render();
    const again = document.querySelector('[data-input="workQuery"]');
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  }
  if (key === 'landingIdea') {
    ui.landingIdea = node.value;
    const start = document.getElementById('landingStart');
    if (start) start.disabled = !node.value.trim() || !db.providers.length;
  }
  if (key === 'ideaSeed') {
    const p = projectById(ui.params.id);
    if (p) { p.ideaSeed = node.value.trim() || null; save(); }
  }
});

async function boot() {
  document.body.classList.add('has-tabbar');
  applyTheme();
  try {
    const me = await api('/api/auth/me');
    db.user = me.user;
    await loadFromServer();
  } catch (err) {
    db.user = null;
    localStorage.removeItem(DB_KEY);
    db = emptyDb();
  }
  const parsed = parseHash();
  const r = resolveRoute(parsed.route, parsed.params);
  ui.route = r.route;
  ui.params = r.params;
  if (r.route !== parsed.route || r.params.id !== parsed.params.id) location.replace(routeHash(r.route, r.params));
  render();
}

boot();




