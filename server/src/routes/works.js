'use strict';

const repo = require('../repo');
const { sendJson, fail, requireUser, readJson } = require('../http');

function list(req, res) {
  const user = requireUser(req);
  const purpose = req.query.purpose;
  if (purpose && !['inspiration', 'style'].includes(purpose)) fail(400, '用途只能是 inspiration 或 style', 'bad_purpose');
  sendJson(res, 200, { ok: true, works: repo.listWorks(user.id, purpose) });
}

/* 新增素材：接收前端已经解析好的纯文本（docx/pdf 由前端 mammoth/pdf.js 解析） */
async function create(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const title = String(body.title || '未命名素材').trim();
  const purpose = body.purpose;
  const source = body.source === 'upload' ? 'upload' : 'paste';
  if (!['inspiration', 'style'].includes(purpose)) fail(400, '用途只能是 inspiration 或 style', 'bad_purpose');
  const rawText = String(body.rawText || '');
  if (!rawText.trim()) fail(400, '素材内容不能为空', 'empty_text');
  if (rawText.length > 100000) fail(400, '素材超过 10 万字，请先节选', 'too_long');
  const work = repo.addWork(user.id, {
    title, purpose, source, rawText,
    charCount: String(rawText).replace(/\s/g, '').length,
  });
  sendJson(res, 200, { ok: true, work });
}

function remove(req, res, wid) {
  const user = requireUser(req);
  if (!repo.getWork(user.id, wid)) fail(404, '没有这份素材', 'not_found');
  repo.deleteWork(user.id, wid);
  sendJson(res, 200, { ok: true });
}

module.exports = { list, create, remove };
