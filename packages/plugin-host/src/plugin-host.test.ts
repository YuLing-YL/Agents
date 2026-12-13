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
import { importAllLocalPlugins, importLocalAgyPlugins } from './importer.js';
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

  it('scans Antigravity, Claude, Codex TOML, WorkBuddy, and .agents/skills read-only', () => {
    const dataDir = makeTempDir('weagent-plugin-multi-data-');
    const homeDir = makeTempDir('weagent-plugin-multi-home-');

    // Antigravity
    fs.mkdirSync(path.join(homeDir, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: { agy_http: { url: 'https://agy.example/mcp' } },
      }),
    );

    // Claude Code
    fs.writeFileSync(
      path.join(homeDir, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          claude_fs: { command: 'npx', args: ['-y', '@mcp/claude-fs'] },
        },
      }),
    );
    fs.mkdirSync(path.join(homeDir, '.claude', 'skills', 'claude-review'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(homeDir, '.claude', 'skills', 'claude-review', 'SKILL.md'),
      `---\nname: claude-review\ndescription: Claude code review\n---\nCheck security.`,
    );

    // Codex config.toml + skill
    fs.mkdirSync(path.join(homeDir, '.codex', 'skills', 'codex-lint'), {
      recursive: true,
    });
    const codexTomlPath = path.join(homeDir, '.codex', 'config.toml');
    fs.writeFileSync(
      codexTomlPath,
      `
model = "gpt-5"

[mcp_servers.codex_context7]
url = "https://mcp.context7.com/mcp"

[mcp_servers.codex_context7.http_headers]
Authorization = "Bearer test-token"

[mcp_servers.codex_stdio]
command = "npx"
args = [
  "-y",
  "@codex/mcp"
]

[mcp_servers.codex_stdio.env]
NODE_ENV = "production"
`,
    );
    fs.writeFileSync(
      path.join(homeDir, '.codex', 'skills', 'codex-lint', 'SKILL.md'),
      `---\nname: codex-lint\ndescription: Codex linter\n---\nRun lint.`,
    );

    // WorkBuddy
    fs.mkdirSync(path.join(homeDir, '.workbuddy'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.workbuddy', 'mcp.json'),
      JSON.stringify({
        mcpServers: { wb_search: { url: 'https://wb.example/mcp' } },
      }),
    );

    // Shared .agents/skills
    fs.mkdirSync(path.join(homeDir, '.agents', 'skills', 'shared-rea'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(homeDir, '.agents', 'skills', 'shared-rea', 'SKILL.md'),
      `---\nname: shared-rea\ndescription: Shared REA skill\n---\nAnalyze carefully.`,
    );

    const beforeTomlHash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(codexTomlPath))
      .digest('hex');

    const handle = openDatabase(dataDir);
    const secrets = createSecretStore(dataDir);
    const repos = createRepositories(handle, secrets);

    const res = importAllLocalPlugins(repos.plugins, { homeDir });
    expect(res.imported).toBe(8);
    expect(res.warnings).toEqual([]);
    expect(res.bySource?.antigravity?.imported).toBe(1);
    expect(res.bySource?.claude?.imported).toBe(2);
    expect(res.bySource?.codex?.imported).toBe(3);
    expect(res.bySource?.workbuddy?.imported).toBe(1);
    expect(res.bySource?.agents_skills?.imported).toBe(1);

    const codexHttp = repos.plugins.findByNameAndKind(
      'codex_context7',
      'mcp_server',
    );
    expect(codexHttp?.manifest.mcp).toMatchObject({
      transport: 'http',
      url: 'https://mcp.context7.com/mcp',
      headers: { Authorization: 'Bearer test-token' },
    });

    const codexStdio = repos.plugins.findByNameAndKind(
      'codex_stdio',
      'mcp_server',
    );
    expect(codexStdio?.manifest.mcp).toMatchObject({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@codex/mcp'],
      env: { NODE_ENV: 'production' },
    });

    const afterTomlHash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(codexTomlPath))
      .digest('hex');
    expect(afterTomlHash).toBe(beforeTomlHash);

    handle.close();
  });
});
