'use strict';

const { getDb } = require('./schema');
const { id: newId } = require('./crypto');
const { json, pack } = require('./store');

/* ------------------------------ 素材 ------------------------------ */
function workRow(r) {
  if (!r) return null;
  return {
    id: r.id, title: r.title, purpose: r.purpose, source: r.source,
    rawText: r.raw_text, charCount: r.char_count, features: json(r.features, null),
    createdAt: r.created_at,
  };
}
function addWork(uid, data) {
  const wid = newId('w');
  getDb().prepare(`INSERT INTO works(id,user_id,title,purpose,source,raw_text,char_count,features,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(wid, uid, data.title, data.purpose, data.source, data.rawText,
    data.charCount, pack(data.features || null), Date.now());
  return workRow(getDb().prepare('SELECT * FROM works WHERE id=?').get(wid));
}
function listWorks(uid, purpose) {
  const rows = purpose
    ? getDb().prepare('SELECT * FROM works WHERE user_id=? AND purpose=? ORDER BY created_at DESC').all(uid, purpose)
    : getDb().prepare('SELECT * FROM works WHERE user_id=? ORDER BY created_at DESC').all(uid);
  return rows.map(workRow);
}
function getWork(uid, wid) {
  return workRow(getDb().prepare('SELECT * FROM works WHERE id=? AND user_id=?').get(wid, uid));
}
function deleteWork(uid, wid) { getDb().prepare('DELETE FROM works WHERE id=? AND user_id=?').run(wid, uid); }

/* ------------------------------ 会话 ------------------------------ */
function projectRow(r) {
  if (!r) return null;
  return {
    id: r.id, title: r.title, state: r.state, ideaSeed: r.idea_seed,
    workIds: json(r.work_ids, []), analysis: json(r.analysis, null), currentIdea: json(r.current_idea, null),
    excludedIdeas: json(r.excluded_ideas, []), genre: r.genre, targetLength: r.target_length,
    writingPrompt: json(r.writing_prompt, null), stylePrompt: r.style_prompt,
    styleAnalysis: json(r.style_analysis, null), styleWorkIds: json(r.style_work_ids, []),
    finalDraftId: r.final_draft_id, activeDraftId: r.active_draft_id, draftTitle: r.draft_title,
    ideaCards: json(r.idea_cards, null), ideaBatch: json(r.idea_batch, null), genreOptions: json(r.genre_options, null),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function createProject(uid, data) {
  const pid = newId('p');
  const now = Date.now();
  getDb().prepare(`INSERT INTO projects(id,user_id,title,state,idea_seed,target_length,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(pid, uid, data.title || '未命名创作', data.state || 'DRAFT',
    data.ideaSeed == null ? null : data.ideaSeed, data.targetLength || 1200, now, now);
  return projectRow(getDb().prepare('SELECT * FROM projects WHERE id=?').get(pid));
}
function getProject(uid, pid) {
  return projectRow(getDb().prepare('SELECT * FROM projects WHERE id=? AND user_id=?').get(pid, uid));
}
function getProjectAny(pid) { return projectRow(getDb().prepare('SELECT * FROM projects WHERE id=?').get(pid)); }
function listProjects(uid, limit) {
  const sql = 'SELECT * FROM projects WHERE user_id=? ORDER BY updated_at DESC' + (limit ? ' LIMIT ?' : '');
  const rows = limit
    ? getDb().prepare(sql).all(uid, limit)
    : getDb().prepare(sql).all(uid);
  return rows.map(projectRow);
}
function updateProject(uid, pid, patch) {
  const colMap = {
    title: 'title', state: 'state', ideaSeed: 'idea_seed', genre: 'genre', targetLength: 'target_length',
    stylePrompt: 'style_prompt', finalDraftId: 'final_draft_id', activeDraftId: 'active_draft_id', draftTitle: 'draft_title',
  };
  const jsonMap = {
    workIds: 'work_ids', analysis: 'analysis', currentIdea: 'current_idea', excludedIdeas: 'excluded_ideas',
    writingPrompt: 'writing_prompt', styleAnalysis: 'style_analysis', styleWorkIds: 'style_work_ids',
    ideaCards: 'idea_cards', ideaBatch: 'idea_batch', genreOptions: 'genre_options',
  };
  const sets = [];
  const args = [];
  for (const [k, col] of Object.entries(colMap)) {
    if (patch[k] !== undefined) { sets.push(col + '=?'); args.push(patch[k]); }
  }
  for (const [k, col] of Object.entries(jsonMap)) {
    if (patch[k] !== undefined) { sets.push(col + '=?'); args.push(pack(patch[k])); }
  }
  if (sets.length) {
    sets.push('updated_at=?');
    args.push(Date.now(), pid, uid);
    getDb().prepare(`UPDATE projects SET ${sets.join(',')} WHERE id=? AND user_id=?`).run(...args);
  }
  return getProject(uid, pid);
}
function deleteProject(uid, pid) { getDb().prepare('DELETE FROM projects WHERE id=? AND user_id=?').run(pid, uid); }
function countProjects(uid) { return getDb().prepare('SELECT COUNT(*) AS n FROM projects WHERE user_id=?').get(uid).n; }

/* ------------------------------ 正文版本 ------------------------------ */
function draftRow(r) {
  if (!r) return null;
  return {
    id: r.id, projectId: r.project_id, version: r.version, content: r.content, wordCount: r.word_count,
    promptSnapshot: json(r.prompt_snapshot, {}), providerId: r.provider_id, modelName: r.model_name,
    ms: r.ms, rejected: !!r.rejected, rejectTags: json(r.reject_tags, []), rejectNote: r.reject_note,
    title: r.title, editedAt: r.edited_at, createdAt: r.created_at,
  };
}
function nextVersion(pid) {
  const r = getDb().prepare('SELECT COALESCE(MAX(version),0)+1 AS v FROM drafts WHERE project_id=?').get(pid);
  return r.v;
}
function addDraft(pid, data) {
  const did = newId('d');
  const version = nextVersion(pid);
  getDb().prepare(`INSERT INTO drafts(id,project_id,version,content,word_count,prompt_snapshot,provider_id,model_name,ms,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(did, pid, version, data.content, data.wordCount,
    pack(data.promptSnapshot || {}), data.providerId || null, data.modelName || '', data.ms || 0, Date.now());
  return draftRow(getDb().prepare('SELECT * FROM drafts WHERE id=?').get(did));
}
function listDrafts(pid) {
  return getDb().prepare('SELECT * FROM drafts WHERE project_id=? ORDER BY version ASC').all(pid).map(draftRow);
}
function getDraft(pid, did) {
  return draftRow(getDb().prepare('SELECT * FROM drafts WHERE id=? AND project_id=?').get(did, pid));
}
function updateDraft(pid, did, patch) {
  const colMap = { content: 'content', wordCount: 'word_count', title: 'title', editedAt: 'edited_at',
    rejected: 'rejected', rejectNote: 'reject_note', ms: 'ms' };
  const jsonMap = { rejectTags: 'reject_tags', promptSnapshot: 'prompt_snapshot' };
  const sets = [];
  const args = [];
  for (const [k, col] of Object.entries(colMap)) {
    if (patch[k] !== undefined) {
      let v = patch[k];
      if (col === 'rejected') v = v ? 1 : 0;
      sets.push(col + '=?'); args.push(v);
    }
  }
  for (const [k, col] of Object.entries(jsonMap)) {
    if (patch[k] !== undefined) { sets.push(col + '=?'); args.push(pack(patch[k])); }
  }
  if (!sets.length) return getDraft(pid, did);
  args.push(did, pid);
  getDb().prepare(`UPDATE drafts SET ${sets.join(',')} WHERE id=? AND project_id=?`).run(...args);
  return getDraft(pid, did);
}
function countDraftsOfUser(uid) {
  return getDb().prepare(`SELECT COUNT(*) AS n FROM drafts d JOIN projects p ON p.id=d.project_id WHERE p.user_id=?`).get(uid).n;
}
function allDraftsOfUser(uid) {
  return getDb().prepare(`SELECT d.* FROM drafts d JOIN projects p ON p.id=d.project_id WHERE p.user_id=? ORDER BY d.created_at ASC`).all(uid).map(draftRow);
}

/* ------------------------------ 反馈 ------------------------------ */
function addFeedback(pid, stage, tags, note) {
  const fid = newId('f');
  getDb().prepare('INSERT INTO feedback(id,project_id,stage,tags,note,created_at) VALUES(?,?,?,?,?,?)')
    .run(fid, pid, stage, pack(tags || []), note || null, Date.now());
  return { id: fid, projectId: pid, stage, tags: tags || [], note: note || null };
}
function listFeedback(pid) {
  return getDb().prepare('SELECT * FROM feedback WHERE project_id=? ORDER BY created_at ASC').all(pid).map((r) => ({
    id: r.id, projectId: r.project_id, stage: r.stage, tags: json(r.tags, []),
    note: r.note, createdAt: r.created_at,
  }));
}

module.exports = {
  addWork, listWorks, getWork, deleteWork,
  createProject, getProject, getProjectAny, listProjects, updateProject, deleteProject, countProjects,
  addDraft, listDrafts, getDraft, updateDraft, countDraftsOfUser, allDraftsOfUser,
  addFeedback, listFeedback,
};
