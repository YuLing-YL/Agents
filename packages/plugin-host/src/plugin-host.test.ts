import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRepositories,
  createSecretStore,
  openDatabase,
} from '@weagent/storage';
import { importLocalAgyPlugins } from './importer.js';
import { resolveAgentPluginsForSession } from './injector.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.WEAGENT_DATA_DIR;
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('@weagent/plugin-host', () => {
  it('imports agy MCP & Skills read-only and isolates per-profile and per-chat plugins', () => {
    const dataDir = makeTempDir('weagent-plugin-data-');
    const fakeGeminiDir = makeTempDir('weagent-fake-gemini-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const mcpPath = path.join(fakeGeminiDir, 'mcp_config.json');
    const mcpContent = JSON.stringify({
      mcpServers: {
        cloudbase: { url: 'https://tcb-api.cloud.tencent.com/mcp/v1' },
        fs_tools: { command: 'npx', args: ['-y', '@mcp/fs'] },
      },
    });
    fs.writeFileSync(mcpPath, mcpContent);

    const skillDir = path.join(fakeGeminiDir, 'skills', 'demo-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: demo-skill\ndescription: Demo coding skill\nversion: 1.2.0\n---\nAlways write tests first.`,
    );

    const beforeHash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(mcpPath))
      .digest('hex');

    const handle = openDatabase(dataDir);
    const secrets = createSecretStore(dataDir);
    const repos = createRepositories(handle, secrets);

    const importRes = importLocalAgyPlugins(repos.plugins, {
      geminiConfigDir: fakeGeminiDir,
    });
    expect(importRes.imported).toBe(3);

    const afterHash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(mcpPath))
      .digest('hex');
    expect(afterHash).toBe(beforeHash);

    const a1 = repos.agents.create({
      name: 'AG-1',
      providerType: 'antigravity',
      modelId: 'gemini-4-neon-high',
      permissionTier: 'full_auto',
    });
    const a2 = repos.agents.create({
      name: 'AG-2',
      providerType: 'antigravity',
      modelId: 'gemini-4-neon-high',
      permissionTier: 'full_auto',
    });

    const cloudbase = repos.plugins.findByNameAndKind('cloudbase', 'mcp_server')!;
    const skill = repos.plugins.findByNameAndKind('demo-skill', 'skill')!;

    repos.plugins.setBindingsForAgent(a1.id, [
      { pluginId: cloudbase.id, enabled: true },
    ]);
    repos.plugins.setBindingsForAgent(a2.id, [
      { pluginId: skill.id, enabled: true },
    ]);

    const r1 = resolveAgentPluginsForSession({
      agentProfileId: a1.id,
      chatId: 'chat_1',
      pluginsRepo: repos.plugins,
      secretStore: secrets,
      dataDir,
    });
    const r2 = resolveAgentPluginsForSession({
      agentProfileId: a2.id,
      chatId: 'chat_1',
      pluginsRepo: repos.plugins,
      secretStore: secrets,
      dataDir,
    });

    expect(r1.mcpServers.map((m) => m.name)).toEqual(['cloudbase']);
    expect(r1.skills).toHaveLength(0);

    expect(r2.mcpServers).toHaveLength(0);
    expect(r2.skills.map((s) => s.name)).toEqual(['demo-skill']);
    expect(r2.skillsPromptAppend).toContain('Always write tests first.');

    // Chat-level override temporarily enables skill for a1 in chat_2 only
    const r1Chat2 = resolveAgentPluginsForSession({
      agentProfileId: a1.id,
      chatId: 'chat_2',
      pluginsRepo: repos.plugins,
      chatMemberOverrides: { enabledPluginIds: [skill.id] },
      secretStore: secrets,
      dataDir,
    });
    expect(r1Chat2.mcpServers.map((m) => m.name)).toEqual(['cloudbase']);
    expect(r1Chat2.skills.map((s) => s.name)).toEqual(['demo-skill']);
    expect(r1Chat2.fingerprint).not.toBe(r1.fingerprint);

    handle.close();
  });
});
