'use strict';

const { DatabaseSync } = require('node:sqlite');
const { CONFIG } = require('./config');
const { seed } = require('./seed');

let db = null;

function getDb() {
  if (db) return db;
  db = new DatabaseSync(CONFIG.dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  migrate(db);
  return db;
}

function migrate(d) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      failed_logins INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      default_genre TEXT NOT NULL DEFAULT '散文',
      default_length INTEGER NOT NULL DEFAULT 1200,
      default_person TEXT NOT NULL DEFAULT '第一人称',
      idea_count INTEGER NOT NULL DEFAULT 4,
      ask_style_sample INTEGER NOT NULL DEFAULT 1,
      temperature REAL NOT NULL DEFAULT 0.7,
      theme TEXT NOT NULL DEFAULT 'system',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      base_url TEXT NOT NULL,
      model_name TEXT NOT NULL,
      api_key_cipher TEXT NOT NULL,
      key_hint TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_providers_user ON providers(user_id);

    CREATE TABLE IF NOT EXISTS routing (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      ideas TEXT NOT NULL DEFAULT '',
      genre TEXT NOT NULL DEFAULT '',
      writing_prompt TEXT NOT NULL DEFAULT '',
      style TEXT NOT NULL DEFAULT '',
      draft TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS works (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      purpose TEXT NOT NULL,
      source TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      char_count INTEGER NOT NULL,
      features TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_works_user ON works(user_id);

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'DRAFT',
      idea_seed TEXT,
      work_ids TEXT NOT NULL DEFAULT '[]',
      analysis TEXT,
      current_idea TEXT,
      excluded_ideas TEXT NOT NULL DEFAULT '[]',
      genre TEXT,
      target_length INTEGER NOT NULL DEFAULT 1200,
      writing_prompt TEXT,
      style_prompt TEXT,
      style_analysis TEXT,
      style_work_ids TEXT NOT NULL DEFAULT '[]',
      final_draft_id TEXT,
      active_draft_id TEXT,
      draft_title TEXT,
      idea_cards TEXT,
      idea_batch TEXT,
      genre_options TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);
    CREATE INDEX IF NOT EXISTS idx_projects_state ON projects(state);

    CREATE TABLE IF NOT EXISTS drafts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      content TEXT NOT NULL,
      word_count INTEGER NOT NULL,
      prompt_snapshot TEXT NOT NULL,
      provider_id TEXT,
      model_name TEXT NOT NULL DEFAULT '',
      ms INTEGER NOT NULL DEFAULT 0,
      rejected INTEGER NOT NULL DEFAULT 0,
      reject_tags TEXT NOT NULL DEFAULT '[]',
      reject_note TEXT,
      title TEXT,
      edited_at INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE(project_id, version)
    );
    CREATE INDEX IF NOT EXISTS idx_drafts_project ON drafts(project_id);

    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      stage TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      note TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_feedback_project ON feedback(project_id);

    CREATE TABLE IF NOT EXISTS prompt_templates (
      key TEXT NOT NULL,
      version INTEGER NOT NULL,
      content TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (key, version)
    );

    CREATE TABLE IF NOT EXISTS provider_health (
      provider_id TEXT PRIMARY KEY,
      fail_count INTEGER NOT NULL DEFAULT 0,
      cooldown_until INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'active',
      last_fail_at INTEGER,
      last_fail_reason TEXT,
      last_success_at INTEGER,
      probe_inflight INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      level TEXT NOT NULL,
      event TEXT NOT NULL,
      message TEXT NOT NULL,
      detail TEXT,
      provider_id TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at);

    CREATE TABLE IF NOT EXISTS operation_logs (
      id TEXT PRIMARY KEY,
      level TEXT NOT NULL,
      event TEXT NOT NULL,
      user_id TEXT,
      project_id TEXT,
      detail TEXT,
      ms INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_logs_created ON operation_logs(created_at);

    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ab_rules (
      task TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      version_a INTEGER NOT NULL DEFAULT 1,
      version_b INTEGER NOT NULL DEFAULT 2,
      percent_b INTEGER NOT NULL DEFAULT 50,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS counters (
      key TEXT PRIMARY KEY,
      value INTEGER NOT NULL DEFAULT 0
    );
  `);
  seed(d);
}

module.exports = { getDb };
