import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from './db.js';
import { createRepositories } from './repositories/index.js';
import { createSecretStore } from './secrets.js';
import { seedInitialDataIfEmpty } from './seed.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weagent-storage-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.WEAGENT_DATA_DIR;
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@weagent/storage', () => {
  it('initializes all 9 tables in WAL mode and seeds starter profiles', () => {
    const dir = makeTempDir();
    process.env.WEAGENT_DATA_DIR = dir;
    const handle = openDatabase(dir);
    const secrets = createSecretStore(dir);
    const repos = createRepositories(handle, secrets);

    const tables = handle.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tables.map((t) => t.name));

    for (const expected of [
      'projects',
      'agent_profiles',
      'chats',
      'chat_members',
      'messages',
      'handoffs',
      'artifacts',
      'plugins',
      'agent_plugin_bindings',
    ]) {
      expect(tableNames.has(expected)).toBe(true);
    }

    const mode = handle.sqlite.pragma('journal_mode', { simple: true });
    expect(mode).toBe('wal');

    seedInitialDataIfEmpty(repos);
    expect(repos.agents.list()).toHaveLength(4);
    expect(repos.chats.listSummaries()).toHaveLength(1);

    handle.close();
  });

  it('stores API keys outside SQLite using SecretStore and enforces unique chat members', () => {
    const dir = makeTempDir();
    process.env.WEAGENT_DATA_DIR = dir;
    const handle = openDatabase(dir);
    const secrets = createSecretStore(dir);
    const repos = createRepositories(handle, secrets);

    const agent = repos.agents.create({
      name: 'Gemini-测试',
      providerType: 'gemini',
      modelId: 'gemini-2.5-flash',
      permissionTier: 'read_only',
      config: { apiKey: 'super-secret-gemini-key-123' },
    });

    expect(agent.config.hasApiKey).toBe(true);
    expect(repos.agents.getApiKey(agent.id)).toBe('super-secret-gemini-key-123');

    const rawRow = handle.sqlite
      .prepare('SELECT config_json FROM agent_profiles WHERE id = ?')
      .get(agent.id) as { config_json: string };
    expect(rawRow.config_json).not.toContain('super-secret-gemini-key-123');

    const chat = repos.chats.create({
      type: 'direct',
      memberAgentIds: [agent.id],
    });

    expect(() =>
      handle.sqlite
        .prepare(
          'INSERT INTO chat_members (chat_id, agent_profile_id, joined_at) VALUES (?, ?, ?)',
        )
        .run(chat.id, agent.id, Date.now()),
    ).toThrow();

    handle.close();
  });

  it('handles high-frequency prepared statements, WAL pragma, and transaction commit/rollback cleanly', () => {
    const dir = makeTempDir();
    process.env.WEAGENT_DATA_DIR = dir;
    const handle = openDatabase(dir);
    const secrets = createSecretStore(dir);
    const repos = createRepositories(handle, secrets);

    expect(handle.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');

    const agent = repos.agents.create({
      name: '高频测试',
      providerType: 'antigravity',
      modelId: 'gemini-4-neon',
      permissionTier: 'read_only',
    });
    const chat = repos.chats.create({
      type: 'direct',
      memberAgentIds: [agent.id],
    });

    for (let i = 0; i < 300; i++) {
      const m = repos.messages.create({
        chatId: chat.id,
        senderType: 'user',
        blocks: [{ type: 'text', text: `msg_${i}` }],
        status: 'done',
      });
      expect(m.id).toBeTruthy();
    }
    expect(repos.messages.listByChat(chat.id)).toHaveLength(300);

    const txCommit = handle.sqlite.transaction(() => {
      repos.projects.createOrGet({
        name: 'tx-proj',
        rootPath: path.join(dir, 'proj-ok'),
      });
    });
    txCommit();
    expect(repos.projects.list().some((p) => p.name === 'tx-proj')).toBe(true);

    const txRollback = handle.sqlite.transaction(() => {
      repos.projects.createOrGet({
        name: 'tx-rollback-proj',
        rootPath: path.join(dir, 'proj-bad'),
      });
      throw new Error('force rollback');
    });
    expect(() => txRollback()).toThrow('force rollback');
    expect(
      repos.projects.list().some((p) => p.name === 'tx-rollback-proj'),
    ).toBe(false);

    handle.close();
  });
});
