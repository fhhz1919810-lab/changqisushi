'use strict';

const repo = require('../repo');
const store = require('../store');
const { getDb } = require('../schema');
const { sendJson, fail, requireUser, readJson } = require('../http');
const { id: newId } = require('../crypto');

function markdownOf(p, d) {
  const wp = p.writingPrompt || {};
  const label = (getDb().prepare('SELECT label FROM providers WHERE id=?').get(d.providerId) || {}).label || '已删除';
  const time = new Date(d.createdAt).toISOString().slice(0, 16).replace('T', ' ');
  return ['# ' + (p.draftTitle || (wp.title && wp.title[0]) || p.title), '', d.content, '',
    '---', '',
    '- 状态：' + (require('../state').STAGE_LABEL[p.state] || p.state) + ' · v' + d.version + ' · ' + d.wordCount + ' 字',
    '- 模型：' + label + ' / ' + d.modelName,
    '- 生成时间：' + time,
    p.stylePrompt ? '\n## 文风提示词\n\n' + p.stylePrompt + '\n' : '',
  ].join('\n');
}

function download(res, filename, content, mime) {
  const body = Buffer.from('\ufeff' + content, 'utf8');
  res.writeHead(200, {
    'Content-Type': mime + '; charset=utf-8',
    'Content-Disposition': 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(filename),
    'Content-Length': body.length,
  });
  res.end(body);
}

function exportData(req, res) {
  const user = requireUser(req);
  const copy = {
    format: 'writing-site-backup', version: 1,
    users: [{ id: user.id, email: user.email }],
    works: repo.listWorks(user.id),
    projects: repo.listProjects(user.id),
    drafts: repo.allDraftsOfUser(user.id),
    feedback: [], prefs: store.getPrefs(user.id),
  };
  const projects = repo.listProjects(user.id);
  for (const p of projects) copy.feedback.push(...repo.listFeedback(p.id));
  sendJson(res, 200, { ok: true, data: copy });
}

function exportFile(req, res) {
  const user = requireUser(req);
  const format = req.query.format === 'md' ? 'md' : 'json';
  if (format === 'json') {
    const copy = {
      format: 'writing-site-backup', version: 1,
      works: repo.listWorks(user.id), projects: repo.listProjects(user.id),
      drafts: repo.allDraftsOfUser(user.id), feedback: [],
    };
    for (const p of copy.projects) copy.feedback.push(...repo.listFeedback(p.id));
    const body = JSON.stringify(copy, null, 2);
    download(res, 'writing-backup.json', body, 'application/json');
    return;
  }
  const blocks = [];
  for (const p of repo.listProjects(user.id)) {
    for (const d of repo.listDrafts(p.id)) blocks.push(markdownOf(p, d));
  }
  download(res, 'all-articles.md', blocks.join('\n\n\n') || '（还没有正文）', 'text/markdown');
}

/* 追加导入备份：重新编号，重映射关联，不覆盖已有数据 */
async function importData(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const data = body.data || body;
  if (!data || !Array.isArray(data.works) || !Array.isArray(data.projects)
    || !Array.isArray(data.drafts)) fail(400, '不是本站导出的备份文件', 'bad_backup');

  const db = getDb();
  const map = { works: {}, projects: {}, drafts: {}, feedback: {} };
  const remap = (kind, oldId) => {
    if (!oldId) return null;
    if (!map[kind][oldId]) map[kind][oldId] = newId(kind[0]);
    return map[kind][oldId];
  };
  const counts = { works: 0, projects: 0, drafts: 0, feedback: 0 };
  const now = Date.now();

  for (const w of data.works) {
    if (!w || typeof w.rawText !== 'string') continue;
    db.prepare(`INSERT INTO works(id,user_id,title,purpose,source,raw_text,char_count,created_at) VALUES(?,?,?,?,?,?,?,?)`)
      .run(remap('works', w.id), user.id, w.title || '导入素材', w.purpose || 'inspiration',
        w.source || 'paste', w.rawText, w.charCount || w.rawText.length, now);
    counts.works += 1;
  }
  for (const p of data.projects) {
    if (!p || !p.id) continue;
    db.prepare(`INSERT INTO projects(id,user_id,title,state,idea_seed,work_ids,analysis,current_idea,excluded_ideas,
      genre,target_length,writing_prompt,style_prompt,style_analysis,style_work_ids,draft_title,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      remap('projects', p.id), user.id, p.title || '导入会话', 'DRAFT',
      p.ideaSeed || null, JSON.stringify((p.workIds || []).map((x) => remap('works', x)).filter(Boolean)),
      p.analysis ? JSON.stringify(p.analysis) : null,
      p.currentIdea ? JSON.stringify(p.currentIdea) : null,
      JSON.stringify(p.excludedIdeas || []), p.genre || null, p.targetLength || 1200,
      p.writingPrompt ? JSON.stringify(p.writingPrompt) : null, p.stylePrompt || null,
      p.styleAnalysis ? JSON.stringify(p.styleAnalysis) : null,
      JSON.stringify((p.styleWorkIds || []).map((x) => remap('works', x)).filter(Boolean)),
      p.draftTitle || null, now, now);
    counts.projects += 1;
  }
  for (const d of data.drafts) {
    if (!d || typeof d.content !== 'string') continue;
    const projectId = map.projects[d.projectId];
    if (!projectId) continue;
    db.prepare(`INSERT INTO drafts(id,project_id,version,content,word_count,prompt_snapshot,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(remap('drafts', d.id), projectId,
      nextVer(projectId), d.content, d.wordCount || d.content.length,
      JSON.stringify(d.promptSnapshot || {}), now);
    counts.drafts += 1;
  }
  for (const f of (data.feedback || [])) {
    if (!f || !f.id) continue;
    const projectId = map.projects[f.projectId];
    if (!projectId) continue;
    db.prepare('INSERT INTO feedback(id,project_id,stage,tags,note,created_at) VALUES(?,?,?,?,?,?)')
      .run(remap('feedback', f.id), projectId, f.stage || 'draft',
        JSON.stringify(f.tags || []), f.note || null, now);
    counts.feedback += 1;
  }
  sendJson(res, 200, { ok: true, imported: counts });
}

function nextVer(pid) {
  return getDb().prepare('SELECT COALESCE(MAX(version),0)+1 AS v FROM drafts WHERE project_id=?').get(pid).v;
}

module.exports = { exportData, exportFile, importData };
