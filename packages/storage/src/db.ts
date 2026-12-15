import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import path from 'node:path';
import { openNodeSqliteCompat } from './node-sqlite-compat.js';
import { resolveDataDir } from './paths.js';
import * as schema from './schema.js';

const MIGRATION_0001 = `
CREATE TABLE IF NOT EXISTS _weagent_migrations (
  id TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  is_git_repo INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider_type TEXT NOT NULL,
  model_id TEXT NOT NULL,
  system_prompt TEXT NOT NULL DEFAULT '',
  permission_tier TEXT NOT NULL,
  handoff_requires_approval INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  permission_ceiling TEXT NOT NULL DEFAULT 'full_auto',
  orchestrator_agent_id TEXT,
  max_hops INTEGER NOT NULL DEFAULT 5,
  concurrency_mode TEXT NOT NULL DEFAULT 'serial_lock',
  pinned INTEGER NOT NULL DEFAULT 0,
  unread_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_members (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  agent_profile_id TEXT NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  external_session_id TEXT,
  last_seen_message_id TEXT,
  worktree_path TEXT,
  plugin_overrides_json TEXT NOT NULL DEFAULT '{}',
  runtime_overrides_json TEXT NOT NULL DEFAULT '{}',
  joined_at INTEGER NOT NULL,
  UNIQUE(chat_id, agent_profile_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_type TEXT NOT NULL,
  sender_agent_id TEXT REFERENCES agent_profiles(id) ON DELETE SET NULL,
  reply_to_id TEXT,
  run_id TEXT,
  blocks_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'done',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS messages_chat_created_idx ON messages(chat_id, created_at);

CREATE TABLE IF NOT EXISTS handoffs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  source_chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  target_chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  from_agent_id TEXT NOT NULL,
  to_agent_id TEXT NOT NULL,
  hop_index INTEGER NOT NULL DEFAULT 1,
  summary TEXT NOT NULL,
  prompt TEXT NOT NULL,
  artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending_approval',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  source_chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  creator_agent_id TEXT REFERENCES agent_profiles(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  visibility TEXT NOT NULL DEFAULT 'project',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS artifacts_project_created_idx ON artifacts(project_id, created_at);

CREATE TABLE IF NOT EXISTS plugins (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '1.0.0',
  scope TEXT NOT NULL DEFAULT 'agent_capability',
  kind TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_uri TEXT NOT NULL DEFAULT '',
  manifest_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  secret_refs_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_plugin_bindings (
  agent_profile_id TEXT NOT NULL REFERENCES agent_profiles(id) ON DELETE CASCADE,
  plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  trust_policy TEXT NOT NULL DEFAULT 'inherit',
  config_override_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (agent_profile_id, plugin_id)
);
`;

export interface WeAgentDbHandle {
  dataDir: string;
  dbPath: string;
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
  close: () => void;
}

export function openDatabase(overrideDataDir?: string): WeAgentDbHandle {
  const dataDir = resolveDataDir(overrideDataDir);
  const dbPath = path.join(dataDir, 'weagent.db');
  const sqlite = openNodeSqliteCompat(dbPath) ?? new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  sqlite.exec(MIGRATION_0001);

  const existing = sqlite
    .prepare('SELECT id FROM _weagent_migrations WHERE id = ?')
    .get('0001_init') as { id: string } | undefined;
  if (!existing) {
    sqlite
      .prepare('INSERT INTO _weagent_migrations (id, applied_at) VALUES (?, ?)')
      .run('0001_init', Date.now());
  }

  const m2 = sqlite
    .prepare('SELECT id FROM _weagent_migrations WHERE id = ?')
    .get('0002_member_runtime_overrides') as { id: string } | undefined;
  if (!m2) {
    const cols = sqlite
      .prepare('PRAGMA table_info(chat_members)')
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'runtime_overrides_json')) {
      sqlite.exec(
        "ALTER TABLE chat_members ADD COLUMN runtime_overrides_json TEXT NOT NULL DEFAULT '{}'",
      );
    }
    sqlite
      .prepare('INSERT INTO _weagent_migrations (id, applied_at) VALUES (?, ?)')
      .run('0002_member_runtime_overrides', Date.now());
  }

  const db = drizzle(sqlite, { schema });

  return {
    dataDir,
    dbPath,
    sqlite,
    db,
    close: () => {
      sqlite.close();
    },
  };
}
