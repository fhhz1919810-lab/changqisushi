'use strict';

const store = require('./store');
const repo = require('./repo');
const lines = require('./lines');
const llm = require('./llm');
const prompts = require('./prompts');
const V = require('./validators');
const runtime = require('./runtime');

/* 带降级的调用：主线路失败且可恢复时，按候选线路顺序逐个尝试 */
async function withFallback(uid, task, callFn) {
  const routing = store.getRouting(uid);
  const candidates = buildCandidates(uid, task, routing);
  if (!candidates.length) {
    throw new llm.LlmError('没有可用的服务商', '请先在设置里添加一家模型服务商', 0);
  }
  let lastErr = null;
  const tried = [];
  for (const provider of candidates) {
    tried.push(provider.label);
    try {
      const result = await callFn(provider);
      lines.markSuccess(provider.id);
      return { ...result, providerId: provider.id, modelName: provider.modelName, providerLabel: provider.label };
    } catch (err) {
      lastErr = err;
      if (err.status) lines.markFailure(provider.id, err.reason || err.message);
      if (!(err instanceof llm.LlmError)) break;
      if (!err.status && err.reason && /格式|JSON/.test(err.reason)) {
        lines.markFailure(provider.id, err.reason);
      }
    }
  }
  runtime.alert('error', 'all_lines_failed',
    '任务 ' + task + ' 的全部线路都失败了（已尝试：' + tried.join('、') + '）：' + (lastErr ? lastErr.reason : '未知原因'),
    { detail: { task, tried } });
  throw lastErr || new llm.LlmError('全部线路失败', '所有服务商都不可用，稍后再试');
}

function buildCandidates(uid, task, routing) {
  const db = require('./schema').getDb();
  const all = db.prepare('SELECT * FROM providers WHERE user_id=? ORDER BY is_default DESC, created_at ASC').all(uid);
  const order = [];
  const chosenId = routing[task];
  if (chosenId) {
    const p = all.find((x) => x.id === chosenId);
    if (p) order.push(p);
  }
  for (const p of all) if (!order.some((x) => x.id === p.id)) order.push(p);
  return order.map((r) => {
    let apiKey;
    try { apiKey = require('./crypto').decryptSecret(r.api_key_cipher); } catch (err) { apiKey = ''; }
    return { id: r.id, label: r.label, baseUrl: r.base_url, modelName: r.model_name, apiKey };
  }).filter((p) => p.apiKey && lines.isProviderUsable(p.id));
}

function feedbackFor(pid) { return prompts.feedbackBlock(repo.listFeedback(pid)); }

/* T1 素材分析 */
async function analyze(uid, project) {
  const works = (project.workIds || []).map((wid) => repo.getWork(uid, wid)).filter(Boolean);
  if (!works.length) return null;
  const joined = works.map((w, i) => {
    const s = prompts.sampleText(w.rawText, 'material');
    return '【素材 ' + (i + 1) + '：' + w.title + '，共 ' + s.total + ' 字，已抽取 ' + s.used + ' 字】\n' + s.text;
  }).join('\n\n');
  return withFallback(uid, 'ideas', async (provider) => {
    const m = prompts.messagesForJson('analyze', {
      ideaSeed: prompts.guard(project.ideaSeed || '（还没想好）'),
      joined: prompts.guard(joined),
    }, 'analyze', uid);
    const r = await llm.chatJson(provider, m.messages, V.validateAnalysis, { maxTokens: 1200 });
    return { value: r.value, ms: r.ms, versions: m.versions };
  });
}

/* T2 灵感方向 */
async function ideas(uid, project) {
  const want = store.getPrefs(uid).ideaCount || 4;
  const a = project.analysis;
  const analysisPart = a
    ? '本次素材分析结果：主题 ' + (a.themes || []).join('、') + '；角度 ' + (a.angles || []).join('；') +
      '；情绪基调：' + a.emotion + '；可复用细节：' + (a.materials || []).join('；') +
      '；俗套风险：' + (a.risks || []).join('；') + '\n'
    : '用户没有上传素材，不要假装引用任何素材内容。\n';
  const excluded = project.excludedIdeas || [];
  const excludedPart = excluded.length
    ? '已经展示过并且用户没选的方向，新卡片不得与它们实质重复：\n' + excluded.map((x, i) => (i + 1) + '. ' + x).join('\n') + '\n'
    : '';
  return withFallback(uid, 'ideas', async (provider) => {
    const m = prompts.messagesForJson('ideas', {
      want,
      ideaSeed: prompts.guard(project.ideaSeed || '（用户没有想法，请给出风格差异明显、互不相似的方向）'),
      analysisPart: prompts.guard(analysisPart),
      excludedPart: prompts.guard(excludedPart),
      feedbackPart: feedbackFor(project.id),
    }, 'ideas', uid);
    const r = await llm.chatJson(provider, m.messages, (o) => V.validateCards(o, want), { maxTokens: 1600 });
    return { value: r.value, ms: r.ms, versions: m.versions };
  });
}

/* T3 文体推荐 */
async function genre(uid, project) {
  const c = project.currentIdea || {};
  const emotionPart = project.analysis ? '\n素材情绪：' + project.analysis.emotion : '';
  return withFallback(uid, 'genre', async (provider) => {
    const m = prompts.messagesForJson('genre', {
      title: c.title || '', direction: prompts.guard(c.direction || ''),
      angle: prompts.guard(c.angle || '—'), emotionPart: prompts.guard(emotionPart),
    }, 'genre', uid);
    const r = await llm.chatJson(provider, m.messages, V.validateGenres, { maxTokens: 700 });
    return { value: r.value, ms: r.ms, versions: m.versions };
  });
}

/* T4 写作提示词 */
async function writingPrompt(uid, project) {
  const c = project.currentIdea || {};
  const prefs = store.getPrefs(uid);
  const target = project.targetLength || prefs.defaultLength;
  const analysisPart = project.analysis
    ? '素材分析：主题 ' + (project.analysis.themes || []).join('、') + '；可复用细节 ' + (project.analysis.materials || []).join('；')
    : '（本次没有素材，凭方向本身写）';
  return withFallback(uid, 'writingPrompt', async (provider) => {
    const m = prompts.messagesForJson('writingPrompt', {
      title: c.title || '', direction: prompts.guard(c.direction || ''),
      angle: prompts.guard(c.angle || '—'),
      hookPart: c.hook ? '\n开场钩子：' + prompts.guard(c.hook) : '',
      analysisPart: prompts.guard(analysisPart),
      genre: project.genre || '散文', target, person: prefs.defaultPerson,
      feedbackPart: feedbackFor(project.id),
    }, 'writingPrompt', uid);
    const r = await llm.chatJson(provider, m.messages, (o) => V.validateWritingPrompt(o, target), { maxTokens: 1800 });
    const value = r.value;
    const hc = value.hardConstraints;
    hc.genre = project.genre || '散文';
    hc.person = prefs.defaultPerson;
    hc.targetLength = target;
    return { value, ms: r.ms, versions: m.versions };
  });
}

/* T5 文风提示词 */
async function stylePrompt(uid, project) {
  const works = (project.styleWorkIds || []).map((wid) => repo.getWork(uid, wid)).filter(Boolean);
  const joined = works.map((w) => {
    const s = prompts.sampleText(w.rawText, 'style');
    return '【' + w.title + '，共 ' + s.total + ' 字，已抽取 ' + s.used + ' 字】\n' + s.text;
  }).join('\n\n');
  return withFallback(uid, 'style', async (provider) => {
    const m = prompts.messagesForJson('style', {
      joined: prompts.guard(joined), feedbackPart: feedbackFor(project.id),
    }, 'style', uid);
    const r = await llm.chatJson(provider, m.messages, V.validateStyle, { maxTokens: 1600 });
    return { value: r.value, ms: r.ms, versions: m.versions };
  });
}

/* T6 正文生成：流式。onDelta(delta, full) 逐段吐出增量，返回最终稿件 */
async function draft(uid, project, onDelta, onMeta) {
  const wp = project.writingPrompt || {};
  const target = (wp.hardConstraints || {}).targetLength || project.targetLength || 1200;
  const systemText = prompts.buildDraftSystem(wp, project.stylePrompt, project.genre, target, uid);
  const prefs = store.getPrefs(uid);
  const fb = feedbackFor(project.id);
  const segs = wp.structure || [];
  const useSegments = target > 1500 && segs.length >= 2;
  const emit = typeof onDelta === 'function' ? onDelta : () => {};

  const call = async (messages, maxTokens) => {
    return withFallback(uid, 'draft', async (provider) => {
      if (onMeta) onMeta({ type: 'provider', providerId: provider.id, label: provider.label, modelName: provider.modelName });
      const r = await llm.chatStream(provider, [
        { role: 'system', content: systemText },
        ...messages,
      ], { maxTokens, temperature: prefs.temperature, onDelta: emit });
      return { content: r.content, ms: r.ms };
    });
  };

  let outText = '';
  let totalMs = 0;
  let meta = null;

  if (!useSegments) {
    const userMsg = prompts.render('draftFull', { feedbackPart: fb }, 'draft', uid).text;
    const r = await call([{ role: 'user', content: prompts.guard(userMsg) }], Math.ceil(target * 2.2));
    totalMs += r.ms;
    meta = { providerId: r.providerId, modelName: r.modelName, providerLabel: r.providerLabel };
  } else {
    const skeleton = segs.map((s, i) => (i + 1) + '. ' + s.section + '（约 ' + s.words + ' 字）').join('\n');
    let written = '';
    for (let i = 0; i < segs.length; i += 1) {
      const s = segs[i];
      const writtenPart = written
        ? prompts.render('draftSegmentTail', { tail: written.slice(-300) }, 'draft', uid).text
        : prompts.render('draftSegmentHead', {}, 'draft', uid).text;
      const userMsg = prompts.render('draftSegment', {
        skeleton, writtenPart, index: i + 1, section: s.section, words: s.words, feedbackPart: fb,
      }, 'draft', uid).text;
      let segDelta = '';
      const r = await call([{ role: 'user', content: prompts.guard(userMsg) }], Math.ceil(s.words * 2.6));
      const segText = r.content.trim();
      written += (written ? '\n\n' : '') + segText;
      outText = written;
      totalMs += r.ms;
      meta = { providerId: r.providerId, modelName: r.modelName, providerLabel: r.providerLabel };
    }
  }

  const actual = prompts.countChars(outText);
  let finalText = outText;
  if (target && Math.abs(actual - target) / target > 0.15) {
    const tooLong = actual > target;
    const action = prompts.render(tooLong ? 'draftAdjustShort' : 'draftAdjustLong', {}, 'draft', uid).text;
    const adjustMsg = prompts.render('draftAdjust', {
      actual, target, action, content: prompts.guard(finalText),
    }, 'draft', uid).text;
    const routing = store.getRouting(uid);
    const candidates = buildCandidates(uid, 'draft', routing);
    if (candidates.length) {
      try {
        const r = await llm.chatOnce(candidates[0], [
          { role: 'system', content: systemText },
          { role: 'user', content: adjustMsg },
        ], { maxTokens: Math.ceil(target * 2.4), retryPerRequest: 1 });
        finalText = r.content.trim() || finalText;
        totalMs += r.ms;
      } catch (err) {
        runtime.log('warn', 'draft_adjust_failed', { detail: { reason: err.reason } });
      }
    }
  }
  return { content: finalText, ms: totalMs, ...meta };
}

module.exports = { analyze, ideas, genre, writingPrompt, stylePrompt, draft, withFallback };
