import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  MemberPluginOverrides,
  PluginTrustPolicy,
  ResolvedAgentPlugins,
  ResolvedMcpServer,
  ResolvedSkill,
} from '@weagent/shared';
import {
  resolveRuntimeDir,
  type PluginsRepository,
  type SecretStore,
} from '@weagent/storage';
import { parseSkillMarkdown } from './manifest.js';

export interface ResolveSessionPluginsInput {
  agentProfileId: string;
  chatId: string;
  pluginsRepo: PluginsRepository;
  chatMemberOverrides?: MemberPluginOverrides;
  secretStore: SecretStore;
  dataDir: string;
}

export function resolveAgentPluginsForSession(
  input: ResolveSessionPluginsInput,
): ResolvedAgentPlugins {
  const {
    agentProfileId,
    chatId,
    pluginsRepo,
    chatMemberOverrides,
    secretStore,
    dataDir,
  } = input;

  const baseBindings = pluginsRepo.listBindingsForAgent(agentProfileId);
  const effectiveMap = new Map<
    string,
    { pluginId: string; trustPolicy: PluginTrustPolicy }
  >();

  for (const b of baseBindings) {
    if (b.enabled && b.plugin?.enabled) {
      effectiveMap.set(b.pluginId, {
        pluginId: b.pluginId,
        trustPolicy: b.trustPolicy,
      });
    }
  }

  // Apply chat-level temporary overrides without modifying base agent bindings or ~/.gemini
  for (const disabledId of chatMemberOverrides?.disabledPluginIds || []) {
    effectiveMap.delete(disabledId);
  }
  for (const enabledId of chatMemberOverrides?.enabledPluginIds || []) {
    if (!effectiveMap.has(enabledId)) {
      const p = pluginsRepo.getById(enabledId);
      if (p && p.enabled) {
        effectiveMap.set(enabledId, {
          pluginId: enabledId,
          trustPolicy: 'inherit',
        });
      }
    }
  }

  const mcpServers: ResolvedMcpServer[] = [];
  const skills: ResolvedSkill[] = [];

  for (const entry of effectiveMap.values()) {
    const plugin = pluginsRepo.getById(entry.pluginId);
    if (!plugin || !plugin.enabled) continue;

    if (plugin.kind === 'mcp_server' && plugin.manifest.mcp) {
      const mcp = plugin.manifest.mcp;
      const resolvedSecrets: Record<string, string> = {};
      for (const [k, ref] of Object.entries(plugin.secretRefs || {})) {
        const val = secretStore.get(ref);
        if (val !== null) resolvedSecrets[k] = val;
      }

      if (mcp.transport === 'stdio') {
        mcpServers.push({
          pluginId: plugin.id,
          name: plugin.name,
          trustPolicy: entry.trustPolicy,
          transport: 'stdio',
          command: mcp.command,
          args: mcp.args || [],
          env: {
            ...(mcp.env || {}),
            ...resolvedSecrets,
          },
        });
      } else {
        mcpServers.push({
          pluginId: plugin.id,
          name: plugin.name,
          trustPolicy: entry.trustPolicy,
          transport: 'http',
          url: mcp.url,
          headers: {
            ...(mcp.headers || {}),
            ...resolvedSecrets,
          },
        });
      }
    } else if (plugin.kind === 'skill' && plugin.manifest.skill) {
      const skillMeta = plugin.manifest.skill;
      let content = skillMeta.inlineContent || '';
      if (!content && skillMeta.entryFilePath && fs.existsSync(skillMeta.entryFilePath)) {
        try {
          const raw = fs.readFileSync(skillMeta.entryFilePath, 'utf8');
          content = parseSkillMarkdown(raw, skillMeta.entryFilePath).body;
        } catch {
          content = '';
        }
      }
      if (content) {
        skills.push({
          pluginId: plugin.id,
          name: skillMeta.skillName || plugin.name,
          description: skillMeta.description || plugin.manifest.description,
          content,
          sourceUri: plugin.sourceUri,
        });
      }
    }
  }

  const skillsPromptAppend =
    skills.length > 0
      ? [
          '<weagent_skills>',
          '以下技能仅在当前对话的该角色实例中按需启用，请在匹配场景下严格遵循：',
          ...skills.map(
            (s) =>
              `### Skill: ${s.name}\n${s.description ? `> ${s.description}\n` : ''}\n${s.content}`,
          ),
          '</weagent_skills>',
        ].join('\n\n')
      : '';

  const fingerprintPayload = JSON.stringify({
    mcp: mcpServers.map((m) => ({
      id: m.pluginId,
      name: m.name,
      transport: m.transport,
      command: m.command,
      args: m.args,
      url: m.url,
    })),
    skills: skills.map((s) => ({
      id: s.pluginId,
      name: s.name,
      len: s.content.length,
    })),
  });
  const fingerprint = crypto
    .createHash('sha256')
    .update(fingerprintPayload)
    .digest('hex')
    .slice(0, 16);

  // Write isolated runtime snapshot under ~/.weagent/runtime/sessions/ (never touching ~/.gemini)
  const runtimeDir = resolveRuntimeDir(dataDir);
  const sessionDir = path.join(
    runtimeDir,
    'sessions',
    `${chatId}_${agentProfileId}`,
  );
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const snapshotPath = path.join(sessionDir, 'effective-plugins.json');
  fs.writeFileSync(
    snapshotPath,
    JSON.stringify(
      {
        chatId,
        agentProfileId,
        fingerprint,
        mcpServers: mcpServers.map((m) => ({
          pluginId: m.pluginId,
          name: m.name,
          transport: m.transport,
          command: m.command,
          url: m.url,
        })),
        skills: skills.map((s) => ({
          pluginId: s.pluginId,
          name: s.name,
        })),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  return {
    agentProfileId,
    chatId,
    mcpServers,
    skills,
    skillsPromptAppend,
    fingerprint,
    snapshotPath,
  };
}

export function cleanupSessionRuntimeDir(
  chatId: string,
  agentProfileId: string,
  dataDir: string,
): void {
  const sessionDir = path.join(
    resolveRuntimeDir(dataDir),
    'sessions',
    `${chatId}_${agentProfileId}`,
  );
  if (fs.existsSync(sessionDir)) {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
}
