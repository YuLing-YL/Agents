import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ImportPluginsResult,
  PluginManifest,
  PluginRecord,
} from '@weagent/shared';
import type { PluginsRepository } from '@weagent/storage';
import { parseSkillMarkdown, validatePluginManifest } from './manifest.js';

interface RawAgyMcpEntry {
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  disabled?: boolean;
}

interface RawAgyMcpConfig {
  mcpServers?: Record<string, RawAgyMcpEntry>;
}

export interface ImportAgyOptions {
  geminiConfigDir?: string;
}

export function importLocalAgyPlugins(
  pluginsRepo: PluginsRepository,
  options: ImportAgyOptions = {},
): ImportPluginsResult {
  const geminiConfigDir =
    options.geminiConfigDir || path.join(os.homedir(), '.gemini', 'config');

  let imported = 0;
  let updated = 0;
  let skipped = 0;
  const plugins: PluginRecord[] = [];
  const warnings: string[] = [];

  // 1. Read-only import from ~/.gemini/config/mcp_config.json
  const mcpConfigPath = path.join(geminiConfigDir, 'mcp_config.json');
  if (fs.existsSync(mcpConfigPath)) {
    try {
      const raw = fs.readFileSync(mcpConfigPath, 'utf8');
      const parsed = JSON.parse(raw) as RawAgyMcpConfig;
      const servers = parsed.mcpServers || {};
      for (const [name, entry] of Object.entries(servers)) {
        if (!entry || typeof entry !== 'object') {
          skipped++;
          continue;
        }
        let manifest: PluginManifest;
        if (entry.url) {
          manifest = {
            description: `从本机 agy 配置导入的 HTTP MCP (${name})`,
            importedFrom: mcpConfigPath,
            mcp: {
              transport: 'http',
              url: entry.url,
              headers: entry.headers,
            },
          };
        } else if (entry.command) {
          manifest = {
            description: `从本机 agy 配置导入的 Stdio MCP (${name})`,
            importedFrom: mcpConfigPath,
            mcp: {
              transport: 'stdio',
              command: entry.command,
              args: entry.args,
              env: entry.env,
              cwd: entry.cwd,
            },
          };
        } else {
          skipped++;
          warnings.push(`跳过无效 MCP 项: ${name}`);
          continue;
        }

        validatePluginManifest('mcp_server', manifest);
        const res = pluginsRepo.upsertByNameAndKind({
          name,
          version: '1.0.0',
          scope: 'agent_capability',
          kind: 'mcp_server',
          sourceType: 'imported',
          sourceUri: mcpConfigPath,
          manifest,
          enabled: entry.disabled ? false : true,
        });
        plugins.push(res.plugin);
        if (res.action === 'imported') imported++;
        else updated++;
      }
    } catch (err) {
      warnings.push(
        `读取 ${mcpConfigPath} 失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 2. Read-only import from ~/.gemini/config/skills/*/SKILL.md
  const skillsRoot = path.join(geminiConfigDir, 'skills');
  if (fs.existsSync(skillsRoot)) {
    try {
      const entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const skillFile = path.join(skillsRoot, entry.name, 'SKILL.md');
        if (!fs.existsSync(skillFile)) continue;

        try {
          const content = fs.readFileSync(skillFile, 'utf8');
          const parsedSkill = parseSkillMarkdown(content, skillFile);
          const manifest: PluginManifest = {
            description:
              parsedSkill.description ||
              `从本机 agy Skills 导入 (${parsedSkill.name})`,
            importedFrom: skillFile,
            skill: {
              skillName: parsedSkill.name,
              description: parsedSkill.description,
              entryFilePath: skillFile,
            },
          };

          validatePluginManifest('skill', manifest);
          const res = pluginsRepo.upsertByNameAndKind({
            name: parsedSkill.name,
            version: parsedSkill.version || '1.0.0',
            scope: 'agent_capability',
            kind: 'skill',
            sourceType: 'imported',
            sourceUri: skillFile,
            manifest,
            enabled: true,
          });
          plugins.push(res.plugin);
          if (res.action === 'imported') imported++;
          else updated++;
        } catch (err) {
          skipped++;
          warnings.push(
            `解析 Skill ${skillFile} 失败: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } catch (err) {
      warnings.push(
        `扫描 ${skillsRoot} 失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return { imported, updated, skipped, plugins, warnings };
}

export function createPluginFromLocalDir(
  pluginsRepo: PluginsRepository,
  dirPath: string,
  overrideName?: string,
): PluginRecord {
  const resolvedDir = path.resolve(dirPath);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`目录不存在: ${resolvedDir}`);
  }

  // Check for SKILL.md first
  const skillFile = path.join(resolvedDir, 'SKILL.md');
  if (fs.existsSync(skillFile)) {
    const raw = fs.readFileSync(skillFile, 'utf8');
    const parsedSkill = parseSkillMarkdown(raw, skillFile);
    const name = overrideName?.trim() || parsedSkill.name;
    const manifest: PluginManifest = {
      description: parsedSkill.description || `本地目录 Skill (${name})`,
      skill: {
        skillName: name,
        description: parsedSkill.description,
        entryFilePath: skillFile,
      },
    };
    validatePluginManifest('skill', manifest);
    return pluginsRepo.create({
      name,
      version: parsedSkill.version || '1.0.0',
      scope: 'agent_capability',
      kind: 'skill',
      sourceType: 'local_dir',
      sourceUri: resolvedDir,
      manifest,
      enabled: true,
    });
  }

  // Check for plugin.json or mcp.json
  const jsonCandidates = ['plugin.json', 'mcp.json'];
  for (const candidate of jsonCandidates) {
    const file = path.join(resolvedDir, candidate);
    if (!fs.existsSync(file)) continue;
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      name?: string;
      version?: string;
      description?: string;
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      url?: string;
      headers?: Record<string, string>;
      mcp?: PluginManifest['mcp'];
    };

    const name = overrideName?.trim() || data.name || path.basename(resolvedDir);
    const mcp =
      data.mcp ||
      (data.url
        ? { transport: 'http' as const, url: data.url, headers: data.headers }
        : data.command
          ? {
              transport: 'stdio' as const,
              command: data.command,
              args: data.args,
              env: data.env,
              cwd: resolvedDir,
            }
          : undefined);

    if (!mcp) {
      throw new Error(`${file} 缺少有效的 mcp / command / url 配置`);
    }

    const manifest: PluginManifest = {
      description: data.description || `本地目录 MCP (${name})`,
      mcp,
    };
    validatePluginManifest('mcp_server', manifest);
    return pluginsRepo.create({
      name,
      version: data.version || '1.0.0',
      scope: 'agent_capability',
      kind: 'mcp_server',
      sourceType: 'local_dir',
      sourceUri: resolvedDir,
      manifest,
      enabled: true,
    });
  }

  throw new Error(
    `目录 ${resolvedDir} 中未找到 SKILL.md、plugin.json 或 mcp.json`,
  );
}
