'use strict';

const repo = require('../repo');
const state = require('../state');
const store = require('../store');
const { sendJson, fail, requireUser, readJson } = require('../http');
const runtime = require('../runtime');

function list(req, res, pid) {
  const user = requireUser(req);
  if (!repo.getProject(user.id, pid)) fail(404, '没有这个会话', 'not_found');
  sendJson(res, 200, { ok: true, drafts: repo.listDrafts(pid) });
}

function get(req, res, pid, did) {
  const user = requireUser(req);
  if (!repo.getProject(user.id, pid)) fail(404, '没有这个会话', 'not_found');
  const d = repo.getDraft(pid, did);
  if (!d) fail(404, '没有这个版本', 'not_found');
  sendJson(res, 200, { ok: true, draft: d });
}

/* 编辑正文、标题、字数；保存为对当前版本的更新（editedAt 留痕） */
async function update(req, res, pid, did) {
  const user = requireUser(req);
  if (!repo.getProject(user.id, pid)) fail(404, '没有这个会话', 'not_found');
  const body = await readJson(req);
  const patch = {};
  if (body.content !== undefined) {
    patch.content = String(body.content);
    patch.wordCount = String(body.content).replace(/\s/g, '').length;
    patch.editedAt = Date.now();
  }
  if (body.title !== undefined) patch.title = String(body.title).slice(0, 120);
  const d = repo.updateDraft(pid, did, patch);
  if (!d) fail(404, '没有这个版本', 'not_found');
  if (body.title !== undefined) await repo.updateProject(user.id, pid, { draftTitle: patch.title });
  sendJson(res, 200, { ok: true, draft: d });
}

/* 切换当前版本指针（版本本身永不覆盖） */
async function activate(req, res, pid) {
  const user = requireUser(req);
  const body = await readJson(req);
  const p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  if (!repo.getDraft(pid, body.draftId)) fail(404, '没有这个版本', 'not_found');
  await repo.updateProject(user.id, pid, { activeDraftId: body.draftId });
  sendJson(res, 200, { ok: true, activeDraftId: body.draftId });
}

/* 定稿：状态机 DRAFTING → FINAL，指向指定版本 */
async function finalize(req, res, pid) {
  const user = requireUser(req);
  const body = await readJson(req);
  let p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  const did = body.draftId || p.activeDraftId;
  if (!did || !repo.getDraft(pid, did)) fail(400, '没有可定稿的正文版本', 'no_draft');
  if (p.state !== 'FINAL') {
    state.assertMove(p, 'FINAL');
  }
  p = repo.updateProject(user.id, pid, { state: 'FINAL', finalDraftId: did, activeDraftId: did });
  runtime.log('info', 'draft_finalized', { userId: user.id, projectId: pid });
  sendJson(res, 200, { ok: true, project: p });
}

/* 重新打开定稿继续修改：FINAL → DRAFTING */
function reopen(req, res, pid) {
  const user = requireUser(req);
  const p = repo.getProject(user.id, pid);
  if (!p) fail(404, '没有这个会话', 'not_found');
  state.assertMove(p, 'DRAFTING');
  const updated = repo.updateProject(user.id, pid, { state: 'DRAFTING' });
  sendJson(res, 200, { ok: true, project: updated });
}

module.exports = { list, get, update, activate, finalize, reopen };
