'use strict';

const store = require('../store');
const repo = require('../repo');
const state = require('../state');
const ai = require('../ai');
const runtime = require('../runtime');
const prompts = require('../prompts');
const { getDb } = require('../schema');
const { sendJson, fail, requireUser, readJson } = require('../http');

function list(req, res) {
  const user = requireUser(req);
  const limit = req.query.limit ? Math.min(Number(req.query.limit) || 6, 100) : 0;
  const rows = repo.listProjects(user.id, limit).map((p) => ({
    ...p,
    stageLabel: state.STAGE_LABEL[p.state],
    progress: state.progress(p.state),
    versionCount: repo.listDrafts(p.id).length,
  }));
  sendJson(res, 200, { ok: true, projects: rows });
}

function get(req, res, pid) {
  const user = requireUser(req);
  const p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  sendJson(res, 200, {
    ok: true,
    project: { ...p, stageLabel: state.STAGE_LABEL[p.state], progress: state.progress(p.state) },
    drafts: repo.listDrafts(pid),
    feedback: repo.listFeedback(pid),
  });
}

async function create(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const prefs = store.getPrefs(user.id);
  const ideaSeed = body.ideaSeed === undefined || body.ideaSeed === null || body.ideaSeed === ''
    ? null : String(body.ideaSeed);
  const p = repo.createProject(user.id, {
    ideaSeed,
    title: ideaSeed ? ideaSeed.slice(0, 24) : '未命名创作',
    targetLength: body.targetLength || prefs.defaultLength,
  });
  runtime.log('info', 'project_created', { userId: user.id, projectId: p.id });
  sendJson(res, 200, { ok: true, project: p });
}

/* PATCH：保存用户编辑的字段与状态推进，服务端强校验状态机 */
async function patch(req, res, pid) {
  const user = requireUser(req);
  const body = await readJson(req);
  const p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');

  if (body.state && body.state !== p.state) state.assertMove(p, body.state);
  const allowed = ['title', 'ideaSeed', 'workIds', 'currentIdea', 'genre', 'targetLength',
    'writingPrompt', 'stylePrompt', 'styleAnalysis', 'styleWorkIds', 'finalDraftId',
    'activeDraftId', 'draftTitle', 'excludedIdeas', 'analysis', 'ideaCards', 'ideaBatch', 'genreOptions', 'state'];
  const fields = {};
  for (const k of allowed) if (body[k] !== undefined) fields[k] = body[k];
  const updated = repo.updateProject(user.id, pid, fields);
  sendJson(res, 200, { ok: true, project: updated });
}

function remove(req, res, pid) {
  const user = requireUser(req);
  if (!repo.getProject(user.id, pid)) fail(404, '没有这个会话', 'not_found');
  repo.deleteProject(user.id, pid);
  sendJson(res, 200, { ok: true });
}

/* --------------- AI 任务 --------------- */
function ensureProvider(user) {
  if (store.countProviders(user.id) === 0) fail(400, '还没配置模型服务商，先去设置里添加一家', 'no_provider');
}

async function aiAnalyze(req, res, pid) {
  const user = requireUser(req);
  ensureProvider(user);
  let p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  const started = Date.now();
  try {
    const result = await ai.analyze(user.id, p);
    if (result) p = repo.updateProject(user.id, pid, { analysis: result.value });
    runtime.bump('ai_calls', 1);
    runtime.log('info', 'ai_analyze', { userId: user.id, projectId: pid, ms: Date.now() - started, detail: result ? result.versions : null });
    sendJson(res, 200, { ok: true, analysis: result ? result.value : null, ms: Date.now() - started });
  } catch (err) {
    runtime.log('error', 'ai_analyze_failed', { userId: user.id, projectId: pid, detail: { reason: err.reason } });
    sendJson(res, 502, { ok: false, reason: err.reason || err.message });
  }
}

async function aiIdeas(req, res, pid) {
  const user = requireUser(req);
  ensureProvider(user);
  let p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  const started = Date.now();
  try {
    if (p.state === 'DRAFT') {
      state.assertMove(p, 'IDEA_PENDING');
      p = repo.updateProject(user.id, pid, { state: 'IDEA_PENDING' });
    }
    const result = await ai.ideas(user.id, p);
    const existing = p.excludedIdeas || [];
    const fresh = result.value.cards.filter((c) => !existing.some((x) => overlap(x, c.direction)));
    const cards = fresh.length ? fresh : result.value.cards;
    const newExcluded = existing.concat(cards.map((c) => c.title + '：' + c.direction)).slice(-40);
    p = repo.updateProject(user.id, pid, {
      ideaCards: cards, excludedIdeas: newExcluded,
      ideaBatch: { before: result.value.cards.length, kept: cards.length },
    });
    runtime.bump('ai_calls', 1);
    runtime.log('info', 'ai_ideas', { userId: user.id, projectId: pid, ms: Date.now() - started });
    sendJson(res, 200, { ok: true, cards, excluded: newExcluded, ms: Date.now() - started });
  } catch (err) {
    sendJson(res, 502, { ok: false, reason: err.reason || err.message });
  }
}

function overlap(a, b) {
  const words = (t) => new Set(String(t || '').toLowerCase().match(/[a-z0-9]+|[一-龥]{2,4}/g) || []);
  const ka = words(a); const kb = words(b);
  if (!ka.size || !kb.size) return false;
  let hit = 0;
  for (const k of ka) if (kb.has(k)) hit += 1;
  return hit / Math.min(ka.size, kb.size) > 0.7;
}

async function aiGenre(req, res, pid) {
  const user = requireUser(req);
  ensureProvider(user);
  const p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  try {
    const result = await ai.genre(user.id, p);
    await repo.updateProject(user.id, pid, { genreOptions: result.value.options });
    runtime.bump('ai_calls', 1);
    sendJson(res, 200, { ok: true, options: result.value.options, ms: result.ms });
  } catch (err) {
    sendJson(res, 502, { ok: false, reason: err.reason || err.message });
  }
}

async function aiWritingPrompt(req, res, pid) {
  const user = requireUser(req);
  ensureProvider(user);
  let p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  if (p.state === 'GENRE_SET') {
    state.assertMove(p, 'PROMPT_REVIEW');
    p = repo.updateProject(user.id, pid, { state: 'PROMPT_REVIEW' });
  }
  try {
    const result = await ai.writingPrompt(user.id, p);
    await repo.updateProject(user.id, pid, { writingPrompt: result.value });
    runtime.bump('ai_calls', 1);
    sendJson(res, 200, { ok: true, writingPrompt: result.value, ms: result.ms, versions: result.versions });
  } catch (err) {
    sendJson(res, 502, { ok: false, reason: err.reason || err.message });
  }
}

async function aiStyle(req, res, pid) {
  const user = requireUser(req);
  ensureProvider(user);
  let p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  if (p.state === 'PROMPT_REVIEW') {
    state.assertMove(p, 'STYLE_PENDING');
    p = repo.updateProject(user.id, pid, { state: 'STYLE_PENDING' });
  } else if (!['STYLE_PENDING', 'STYLE_READY', 'DRAFTING', 'FINAL'].includes(p.state)) {
    state.assertMove(p, 'STYLE_PENDING');
  }
  try {
    const result = await ai.stylePrompt(user.id, p);
    await repo.updateProject(user.id, pid, { styleAnalysis: result.value.analysis, stylePrompt: result.value.stylePrompt });
    runtime.bump('ai_calls', 1);
    sendJson(res, 200, { ok: true, analysis: result.value.analysis, stylePrompt: result.value.stylePrompt, ms: result.ms });
  } catch (err) {
    sendJson(res, 502, { ok: false, reason: err.reason || err.message });
  }
}

/* 正文生成：SSE 流式，先写完整再存新版本 */
async function aiDraft(req, res, pid) {
  const user = requireUser(req);
  ensureProvider(user);
  let p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  if (p.state !== 'DRAFTING') {
    state.assertMove(p, 'DRAFTING');
    p = repo.updateProject(user.id, pid, { state: 'DRAFTING' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const push = (event, data) => {
    res.write('event: ' + event + '\n');
    res.write('data: ' + JSON.stringify(data) + '\n\n');
  };

  try {
    const result = await ai.draft(user.id, p,
      (delta, full) => push('delta', { text: delta }),
      (meta) => push('meta', meta));
    const snapshot = { writingPrompt: p.writingPrompt, stylePrompt: p.stylePrompt };
    const draft = repo.addDraft(pid, {
      content: result.content,
      wordCount: prompts.countChars(result.content),
      promptSnapshot: snapshot,
      providerId: result.providerId,
      modelName: result.modelName || '',
      ms: result.ms,
    });
    await repo.updateProject(user.id, pid, { activeDraftId: draft.id });
    runtime.bump('ai_calls', 1);
    runtime.log('info', 'draft_generated', { userId: user.id, projectId: pid, ms: result.ms });
    push('done', { ok: true, draft, ms: result.ms });
  } catch (err) {
    runtime.log('error', 'draft_failed', { userId: user.id, projectId: pid, detail: { reason: err.reason } });
    push('error', { ok: false, reason: err.reason || err.message });
  } finally {
    res.end();
  }
}

module.exports = {
  list, get, create, patch, remove,
  aiAnalyze, aiIdeas, aiGenre, aiWritingPrompt, aiStyle, aiDraft,
};
