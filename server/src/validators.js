'use strict';

/* 从前端定稿复刻的 JSON 校验器；返回 {ok, value, errors} */

function asArray(v, min, max, label) {
  if (!Array.isArray(v)) return { ok: false, error: label + ' 必须是数组' };
  if (min && v.length < min) return { ok: false, error: label + ' 至少需要 ' + min + ' 条' };
  if (max && v.length > max) return { ok: false, error: label + ' 最多 ' + max + ' 条' };
  return { ok: true, value: v };
}
function asString(v, label) {
  if (typeof v !== 'string' || !v.trim()) return { ok: false, error: label + ' 不能为空' };
  return { ok: true, value: v.trim() };
}
function collect() {
  const errors = [];
  return {
    add(r, name) { if (!r.ok) errors.push(name + '：' + r.error); return r.ok ? r.value : undefined; },
    errors,
  };
}

function validateAnalysis(o) {
  const c = collect();
  const themes = c.add(asArray(o.themes, 3, 6, 'themes'), '主题');
  const angles = c.add(asArray(o.angles, 3, 5, 'angles'), '角度');
  const emotion = c.add(asString(o.emotion, 'emotion'), '情绪');
  const materials = c.add(asArray(o.materials, 3, 6, 'materials'), '素材细节');
  const risks = c.add(asArray(o.risks, 1, 3, 'risks'), '俗套风险');
  return c.errors.length ? { ok: false, errors: c.errors } : {
    ok: true, value: { themes, angles, emotion, materials, risks },
  };
}

function validateCards(o, want) {
  const c = collect();
  const cards = c.add(asArray(o.cards, 3, want || 6, 'cards'), '方向卡片');
  if (!Array.isArray(o.cards)) return { ok: false, errors: c.errors };
  const cleaned = [];
  for (const card of o.cards) {
    const cc = collect();
    const title = cc.add(asString(card.title, 'title'), '方向名');
    const direction = cc.add(asString(card.direction, 'direction'), '方向说明');
    const angle = cc.add(asString(card.angle, 'angle'), '切入角度');
    const hook = cc.add(asString(card.hook, 'hook'), '开篇钩子');
    const genre = cc.add(asString(card.suggestedGenre, 'suggestedGenre'), '建议文体');
    const risk = cc.add(asString(card.risk, 'risk'), '风险');
    if (cc.errors.length) { c.errors.push(...cc.errors); continue; }
    cleaned.push({ title: title.slice(0, 24), direction, angle, hook, suggestedGenre: genre, risk, selected: false });
  }
  if (c.errors.length) return { ok: false, errors: c.errors };
  return { ok: true, value: { cards: cleaned.slice(0, want || cleaned.length) } };
}

function validateGenres(o) {
  const c = collect();
  const options = c.add(asArray(o.options, 2, 3, 'options'), '文体选项');
  if (!Array.isArray(o.options)) return { ok: false, errors: c.errors };
  const cleaned = [];
  for (const it of o.options) {
    const cc = collect();
    const genre = cc.add(asString(it.genre, 'genre'), '文体');
    const why = cc.add(asString(it.why, 'why'), '理由');
    const length = Number(it.length);
    if (!Number.isFinite(length) || length < 200) cc.errors.push('篇幅：必须是不少于 200 的数字');
    if (cc.errors.length) { c.errors.push(...cc.errors); continue; }
    cleaned.push({ genre, length: Math.round(length), why });
  }
  if (c.errors.length) return { ok: false, errors: c.errors };
  return { ok: true, value: { options: cleaned } };
}

function validateWritingPrompt(o, targetLength) {
  const c = collect();
  const title = c.add(asArray(o.title, 1, 3, 'title'), '候选标题');
  const coreIdea = c.add(asString(o.coreIdea, 'coreIdea'), '核心表达');
  const structure = c.add(asArray(o.structure, 2, 20, 'structure'), '结构骨架');
  const mustInclude = c.add(asArray(o.mustInclude, 3, 6, 'mustInclude'), '必须包含');
  const avoid = c.add(asArray(o.avoid, 3, 5, 'avoid'), '必须避免');
  const hc = o.hardConstraints;
  if (!hc || typeof hc !== 'object') c.errors.push('硬约束：缺失');
  if (!Array.isArray(o.structure) || !hc) return { ok: false, errors: c.errors };
  let total = 0;
  const segs = [];
  for (const s of o.structure) {
    const cc = collect();
    const section = cc.add(asString(s.section, 'section'), '段落名');
    const goal = cc.add(asString(s.goal, 'goal'), '段落目标');
    const words = Number(s.words);
    if (!Number.isFinite(words) || words <= 0) cc.errors.push('字数：必须为正数');
    if (cc.errors.length) { c.errors.push(...cc.errors); continue; }
    total += words;
    segs.push({ section, goal, words: Math.round(words) });
  }
  if (targetLength && Math.abs(total - targetLength) / targetLength > 0.1) {
    c.errors.push('结构字数总和 ' + total + ' 与目标 ' + targetLength + ' 误差超过 10%');
  }
  if (c.errors.length) return { ok: false, errors: c.errors };
  return {
    ok: true,
    value: {
      title, coreIdea, structure: segs, mustInclude, avoid,
      hardConstraints: {
        genre: hc.genre || '', person: hc.person || '第一人称',
        tense: hc.tense || '过去', targetLength: Number(hc.targetLength) || targetLength,
      },
    },
  };
}

function validateStyle(o) {
  const c = collect();
  const a = o.analysis;
  if (!a || typeof a !== 'object') return { ok: false, errors: ['文风分析：缺失'] };
  const fields = ['sentenceLength', 'rhythm', 'person', 'diction', 'rhetoric', 'punctuation'];
  const analysis = {};
  for (const f of fields) {
    const r = c.add(asString(a[f], f), '分析.' + f);
    if (r !== undefined) analysis[f] = r;
  }
  const taboo = c.add(asArray(a.taboo, 2, 3, 'taboo'), '分析.taboo');
  const stylePrompt = c.add(asString(o.stylePrompt, 'stylePrompt'), '文风指令');
  if (typeof o.stylePrompt === 'string' && o.stylePrompt.trim().length < 80) {
    c.errors.push('文风指令：太短，至少要 80 字');
  }
  if (c.errors.length) return { ok: false, errors: c.errors };
  return { ok: true, value: { analysis: { ...analysis, taboo }, stylePrompt } };
}

module.exports = {
  validateAnalysis, validateCards, validateGenres, validateWritingPrompt, validateStyle,
};
