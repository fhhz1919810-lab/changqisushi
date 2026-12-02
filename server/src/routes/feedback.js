'use strict';

const repo = require('../repo');
const state = require('../state');
const { getDb } = require('../schema');
const { sendJson, fail, requireUser, readJson } = require('../http');

/* 记录不满意反馈；stage 来自 UI 快速标签 */
async function add(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const pid = String(body.projectId || '');
  const stage = String(body.stage || '');
  if (!['writingPrompt', 'stylePrompt', 'draft'].includes(stage)) fail(400, '反馈阶段不合法', 'bad_stage');
  const p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  const tags = Array.isArray(body.tags) ? body.tags.map(String).slice(0, 10) : [];
  const note = body.note ? String(body.note).slice(0, 2000) : null;
  const item = repo.addFeedback(pid, stage, tags, note);

  if (stage === 'draft' && body.draftId) {
    repo.updateDraft(pid, body.draftId, { rejected: true, rejectTags: tags, rejectNote: note });
  }
  sendJson(res, 200, { ok: true, feedback: item });
}

function list(req, res, pid) {
  const user = requireUser(req);
  if (!repo.getProject(user.id, pid)) fail(404, '没有这个会话', 'not_found');
  sendJson(res, 200, { ok: true, feedback: repo.listFeedback(pid) });
}

module.exports = { add, list };
