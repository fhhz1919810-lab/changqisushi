'use strict';

const store = require('../store');
const repo = require('../repo');
const { getDb } = require('../schema');
const { sendJson, fail, requireUser, readJson } = require('../http');
const cryptoUtil = require('../crypto');
const runtime = require('../runtime');

function read(req, res) {
  const user = requireUser(req);
  sendJson(res, 200, {
    ok: true,
    state: {
      user: { id: user.id, email: user.email, createdAt: user.created_at },
      providers: store.listProviders(user.id).map((p) => ({ ...p, apiKey: '' })),
      routing: store.getRouting(user.id),
      prefs: store.getPrefs(user.id),
      works: repo.listWorks(user.id),
      projects: repo.listProjects(user.id),
      drafts: repo.allDraftsOfUser(user.id),
      feedback: feedbackOf(user.id),
    },
  });
}

function feedbackOf(uid) {
  const rows = getDb().prepare(`SELECT f.* FROM feedback f JOIN projects p ON p.id=f.project_id
    WHERE p.user_id=? ORDER BY f.created_at ASC`).all(uid);
  return rows.map((r) => ({
    id: r.id, projectId: r.project_id, stage: r.stage,
    tags: store.json(r.tags, []), note: r.note, createdAt: r.created_at,
  }));
}

/* 全量写入用户业务数据；服务商 Key 只在这里加密，响应和后续读取都不返回明文 */
async function write(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const s = body.state || body;
  for (const k of ['providers', 'routing', 'prefs', 'works', 'projects', 'drafts', 'feedback']) {
    if (s[k] === undefined) fail(400, '缺少字段 ' + k, 'bad_state');
  }
  if (!Array.isArray(s.providers) || !Array.isArray(s.works) || !Array.isArray(s.projects)
    || !Array.isArray(s.drafts) || !Array.isArray(s.feedback) || typeof s.routing !== 'object'
    || typeof s.prefs !== 'object') fail(400, '数据结构不对', 'bad_state');

  const d = getDb();
  const existing = d.prepare('SELECT id,api_key_cipher,key_hint FROM providers WHERE user_id=?').all(user.id);
  const oldKeys = new Map(existing.map((p) => [p.id, p]));

  d.exec('BEGIN');
  try {
    d.prepare('DELETE FROM feedback WHERE project_id IN (SELECT id FROM projects WHERE user_id=?)').run(user.id);
    d.prepare('DELETE FROM drafts WHERE project_id IN (SELECT id FROM projects WHERE user_id=?)').run(user.id);
    d.prepare('DELETE FROM projects WHERE user_id=?').run(user.id);
    d.prepare('DELETE FROM works WHERE user_id=?').run(user.id);
    d.prepare(`DELETE FROM provider_health WHERE provider_id IN (SELECT id FROM providers WHERE user_id=?)`).run(user.id);
    d.prepare('DELETE FROM providers WHERE user_id=?').run(user.id);
    d.prepare('DELETE FROM routing WHERE user_id=?').run(user.id);

    for (const p of s.providers) {
      if (!p || !p.id) continue;
      const key = String(p.apiKey || '');
      const old = oldKeys.get(p.id);
      const cipher = key ? cryptoUtil.encryptSecret(key) : (old ? old.api_key_cipher : '');
      if (!cipher) continue;
      const hint = key ? cryptoUtil.keyHint(key) : (old ? old.key_hint : '');
      d.prepare(`INSERT INTO providers(id,user_id,label,base_url,model_name,api_key_cipher,key_hint,is_default,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(p.id, user.id, String(p.label || '未命名'), String(p.baseUrl || ''),
        String(p.modelName || ''), cipher, hint, p.isDefault ? 1 : 0, p.createdAt || Date.now());
      d.prepare('INSERT OR IGNORE INTO provider_health(provider_id) VALUES(?)').run(p.id);
    }
    if (s.providers.length && !s.providers.some((p) => p.isDefault)) {
      d.prepare('UPDATE providers SET is_default=1 WHERE id=?').run(s.providers[0].id);
    }

    d.prepare(`INSERT OR REPLACE INTO routing(user_id,ideas,genre,writing_prompt,style,draft)
      VALUES(?,?,?,?,?,?)`).run(user.id, s.routing.ideas || '', s.routing.genre || '',
      s.routing.writingPrompt || '', s.routing.style || '', s.routing.draft || '');

    const pref = { ...store.getPrefs(user.id), ...s.prefs };
    d.prepare(`UPDATE preferences SET default_genre=?,default_length=?,default_person=?,idea_count=?,
      ask_style_sample=?,temperature=?,theme=?,updated_at=? WHERE user_id=?`).run(
      pref.defaultGenre, pref.defaultLength, pref.defaultPerson, pref.ideaCount,
      pref.askStyleSample ? 1 : 0, pref.temperature, pref.theme, Date.now(), user.id);

    const now = Date.now();
    for (const w of s.works) {
      if (!w || !w.id || typeof w.rawText !== 'string') continue;
      d.prepare(`INSERT INTO works(id,user_id,title,purpose,source,raw_text,char_count,features,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(w.id, user.id, String(w.title || '未命名素材'),
        w.purpose || 'inspiration', w.source || 'paste', w.rawText,
        w.charCount == null ? w.rawText.replace(/\s/g, '').length : w.charCount,
        store.pack(w.features || null), w.createdAt || now);
    }
    for (const p of s.projects) {
      if (!p || !p.id) continue;
      d.prepare(`INSERT INTO projects(id,user_id,title,state,idea_seed,work_ids,analysis,current_idea,
        excluded_ideas,genre,target_length,writing_prompt,style_prompt,style_analysis,style_work_ids,
        final_draft_id,active_draft_id,draft_title,idea_cards,idea_batch,genre_options,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        p.id, user.id, String(p.title || '未命名创作'), p.state || 'DRAFT', p.ideaSeed || null,
        store.pack(p.workIds || []), store.pack(p.analysis || null), store.pack(p.currentIdea || null),
        store.pack(p.excludedIdeas || []), p.genre || null, p.targetLength || 1200,
        store.pack(p.writingPrompt || null), p.stylePrompt || null, store.pack(p.styleAnalysis || null),
        store.pack(p.styleWorkIds || []), p.finalDraftId || null, p.activeDraftId || null,
        p.draftTitle || null, store.pack(p.ideaCards || null), store.pack(p.ideaBatch || null),
        store.pack(p.genreOptions || null), p.createdAt || now, p.updatedAt || now);
    }
    for (const x of s.drafts) {
      if (!x || !x.id || !x.projectId) continue;
      d.prepare(`INSERT INTO drafts(id,project_id,version,content,word_count,prompt_snapshot,provider_id,
        model_name,ms,rejected,reject_tags,reject_note,title,edited_at,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(x.id, x.projectId, x.version || 1,
        String(x.content || ''), x.wordCount || 0, store.pack(x.promptSnapshot || {}),
        x.providerId || null, x.modelName || '', x.ms || 0, x.rejected ? 1 : 0,
        store.pack(x.rejectTags || []), x.rejectNote || null, x.title || null,
        x.editedAt || null, x.createdAt || now);
    }
    for (const f of s.feedback) {
      if (!f || !f.id || !f.projectId) continue;
      d.prepare(`INSERT INTO feedback(id,project_id,stage,tags,note,created_at) VALUES(?,?,?,?,?,?)`)
        .run(f.id, f.projectId, f.stage || 'draft', store.pack(f.tags || []), f.note || null, f.createdAt || now);
    }
    d.exec('COMMIT');
    runtime.log('info', 'state_synced', { userId: user.id });
    sendJson(res, 200, { ok: true, syncedAt: Date.now() });
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { read, write };
