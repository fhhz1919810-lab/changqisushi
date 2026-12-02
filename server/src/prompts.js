'use strict';

const runtime = require('./runtime');
const { getDb } = require('./schema');

function render(key, vars, task, userId) {
  const chosen = runtime.chooseTemplate(key, task || key, userId);
  if (!chosen) throw new Error('提示词模板缺失：' + key);
  let text = chosen.template.content;
  for (const [k, v] of Object.entries(vars || {})) {
    text = text.split('{{' + k + '}}').join(v == null ? '' : String(v));
  }
  return { text, version: chosen.version, bucket: chosen.bucket, key };
}

/* 素材抽样：开头/中段/结尾，省略处标注 */
function sampleText(text, mode) {
  const src = String(text || '');
  const cfg = mode === 'style'
    ? { limit: 8000, head: 4000, mid: 2000, tail: 2000 }
    : { limit: 8000, head: 3000, mid: 3000, tail: 2000 };
  if (src.length <= cfg.limit) return { text: src, used: src.length, total: src.length };
  const midStart = Math.floor(Math.random() * Math.max(1, src.length - cfg.head - cfg.tail - cfg.mid)) + cfg.head;
  const parts = [
    src.slice(0, cfg.head), '…[略]…',
    src.slice(midStart, midStart + cfg.mid), '…[略]…',
    src.slice(src.length - cfg.tail),
  ];
  return { text: parts.join('\n'), used: cfg.head + cfg.mid + cfg.tail, total: src.length };
}

function feedbackBlock(feedbackList) {
  if (!feedbackList || !feedbackList.length) return '';
  const lines = feedbackList.map((f) =>
    '- [' + f.stage + '] ' + (f.tags || []).join('/') + (f.note ? '：' + f.note : ''));
  return render('feedback', { lines: lines.join('\n') }).text;
}

/* 注入防护：把用户材料包进明确边界，并要求只当数据看待 */
function guard(material) {
  if (!runtime.getConfigBool('injectionGuard', true)) return material || '';
  const head = render('injectionGuard', {}).text;
  return head + '------ 用户材料开始 ------\n' + String(material || '') + '\n------ 用户材料结束 ------';
}

function messagesForJson(key, vars, task, userId) {
  const sys = render('T0', {}, 'T0', userId);
  const body = render(key, vars, task, userId);
  return {
    messages: [{ role: 'system', content: sys.text }, { role: 'user', content: body.text }],
    versions: { T0: sys.version, [key]: body.version },
    buckets: { [key]: body.bucket },
  };
}

function buildDraftSystem(wp, stylePrompt, genre, targetLength, userId) {
  const structure = (wp.structure || []).map((s, i) =>
    (i + 1) + '. ' + s.section + '（约 ' + s.words + ' 字）：' + s.goal).join('\n');
  const mustInclude = (wp.mustInclude || []).map((m) => '- ' + m).join('\n');
  const avoid = (wp.avoid || []).map((m) => '- ' + m).join('\n');
  const hc = wp.hardConstraints || {};
  const stylePart = stylePrompt
    ? render('draftStylePart', { stylePrompt }, 'draft', userId).text
    : '';
  const sys = render('draftSystem', {
    genre: hc.genre || genre || '散文',
    targetLength: hc.targetLength || targetLength,
    person: hc.person || '第一人称',
    tense: hc.tense || '过去',
    coreIdea: wp.coreIdea || '',
    structure, mustInclude, avoid, stylePart,
  }, 'draft', userId);
  return sys.text;
}

function countChars(text) { return String(text || '').replace(/\s/g, '').length; }

module.exports = {
  render, sampleText, feedbackBlock, guard, messagesForJson, buildDraftSystem, countChars,
};
