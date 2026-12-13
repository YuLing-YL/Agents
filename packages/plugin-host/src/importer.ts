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

export type LocalPluginSourceClient =
  | 'antigravity'
  | 'claude'
  | 'codex'
  | 'workbuddy'
  | 'agents_skills';

interface RawMcpEntry {
  url?: string;
  headers?: Record<string, string>;
  http_headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  disabled?: boolean;
  enabled?: boolean;
}

interface RawMcpConfigFile {
  mcpServers?: Record<string, RawMcpEntry>;
}

interface ImportAccumulator {
  imported: number;
  updated: number;
  skipped: number;
  plugins: PluginRecord[];
  warnings: string[];
  bySource: Record<string, { imported: number; updated: number; skipped: number }>;
}

function createAccumulator(): ImportAccumulator {
  return {
    imported: 0,
    updated: 0,
    skipped: 0,
    plugins: [],
    warnings: [],
    bySource: {},
  };
}

function recordCount(
  acc: ImportAccumulator,
  sourceClient: LocalPluginSourceClient,
  field: 'imported' | 'updated' | 'skipped',
): void {
  acc[field] += 1;
  if (!acc.bySource[sourceClient]) {
    acc.bySource[sourceClient] = { imported: 0, updated: 0, skipped: 0 };
  }
  acc.bySource[sourceClient][field] += 1;
}

function upsertImportedMcpServer(
  pluginsRepo: PluginsRepository,
  acc: ImportAccumulator,
  name: string,
  entry: RawMcpEntry,
  sourceFile: string,
  sourceClient: LocalPluginSourceClient,
  sourceLabel: string,
): void {
  const headers = entry.headers || entry.http_headers;
  let manifest: PluginManifest;
  if (entry.url) {
    manifest = {
      description: `从本机 ${sourceLabel} 配置导入的 HTTP MCP (${name})`,
      importedFrom: sourceFile,
      metadata: { sourceClient },
      mcp: {
        transport: 'http',
        url: entry.url,
        ...(headers ? { headers } : {}),
      },
    };
  } else if (entry.command) {
    manifest = {
      description: `从本机 ${sourceLabel} 配置导入的 Stdio MCP (${name})`,
      importedFrom: sourceFile,
      metadata: { sourceClient },
      mcp: {
        transport: 'stdio',
        command: entry.command,
        ...(entry.args ? { args: entry.args } : {}),
        ...(entry.env ? { env: entry.env } : {}),
        ...(entry.cwd ? { cwd: entry.cwd } : {}),
      },
    };
  } else {
    recordCount(acc, sourceClient, 'skipped');
    acc.warnings.push(`跳过无效 MCP 项 (${sourceLabel}): ${name}`);
    return;
  }

  validatePluginManifest('mcp_server', manifest);
  const enabled =
    entry.disabled === true || entry.enabled === false ? false : true;
  const res = pluginsRepo.upsertByNameAndKind({
    name,
    version: '1.0.0',
    scope: 'agent_capability',
    kind: 'mcp_server',
    sourceType: 'imported',
    sourceUri: sourceFile,
    manifest,
    enabled,
  });
  acc.plugins.push(res.plugin);
  recordCount(acc, sourceClient, res.action);
}

function importMcpJsonFile(
  pluginsRepo: PluginsRepository,
  acc: ImportAccumulator,
  filePath: string,
  sourceClient: LocalPluginSourceClient,
  sourceLabel: string,
): void {
  if (!fs.existsSync(filePath)) return;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as RawMcpConfigFile;
    const servers = parsed.mcpServers;
    if (!servers || typeof servers !== 'object') return;
    for (const [name, entry] of Object.entries(servers)) {
      if (!entry || typeof entry !== 'object') {
        recordCount(acc, sourceClient, 'skipped');
        continue;
      }
      upsertImportedMcpServer(
        pluginsRepo,
        acc,
        name,
        entry,
        filePath,
        sourceClient,
        sourceLabel,
      );
    }
  } catch (err) {
    acc.warnings.push(
      `读取 ${filePath} 失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function importSkillsDirectory(
  pluginsRepo: PluginsRepository,
  acc: ImportAccumulator,
  skillsRoot: string,
  sourceClient: LocalPluginSourceClient,
  sourceLabel: string,
): void {
  if (!fs.existsSync(skillsRoot)) return;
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
            `从本机 ${sourceLabel} 导入 (${parsedSkill.name})`,
          importedFrom: skillFile,
          metadata: { sourceClient },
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
        acc.plugins.push(res.plugin);
        recordCount(acc, sourceClient, res.action);
      } catch (err) {
        recordCount(acc, sourceClient, 'skipped');
        acc.warnings.push(
          `解析 Skill ${skillFile} 失败: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  } catch (err) {
    acc.warnings.push(
      `扫描 ${skillsRoot} 失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function stripTomlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteTomlScalar(raw: string): string {
  const s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return s;
}

function parseTomlStringArray(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  if (!inner) return [];
  const items: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (quote) {
      if (ch === quote && inner[i - 1] !== '\\') {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ',') {
      if (cur.trim()) items.push(unquoteTomlScalar(cur));
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) items.push(unquoteTomlScalar(cur));
  return items;
}

export function parseCodexConfigTomlMcpServers(
  tomlText: string,
): Record<string, RawMcpEntry> {
  const result: Record<string, RawMcpEntry> = {};
  let currentServer: string | null = null;
  let subTable: 'root' | 'env' | 'headers' | null = null;
  let pendingArrayKey: string | null = null;
  let pendingArrayBuf = '';

  const ensureServer = (name: string): RawMcpEntry => {
    if (!result[name]) result[name] = {};
    return result[name]!;
  };

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (pendingArrayKey && currentServer) {
      pendingArrayBuf += ` ${line}`;
      if (line.includes(']')) {
        const target = ensureServer(currentServer);
        if (pendingArrayKey === 'args') {
          target.args = parseTomlStringArray(pendingArrayBuf);
        }
        pendingArrayKey = null;
        pendingArrayBuf = '';
      }
      continue;
    }

    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      const section = secMatch[1]!.trim();
      const mcpMatch = section.match(
        /^mcp_servers\.(?:"([^"]+)"|'([^']+)'|([^.\s]+))(?:\.(env|http_headers|headers))?$/,
      );
      if (mcpMatch) {
        currentServer = mcpMatch[1] || mcpMatch[2] || mcpMatch[3] || '';
        const sub = mcpMatch[4];
        subTable =
          sub === 'env'
            ? 'env'
            : sub === 'http_headers' || sub === 'headers'
              ? 'headers'
              : 'root';
        ensureServer(currentServer);
      } else {
        currentServer = null;
        subTable = null;
      }
      continue;
    }

    if (!currentServer || !subTable) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = unquoteTomlScalar(line.slice(0, eqIdx));
    const val = line.slice(eqIdx + 1).trim();
    const target = ensureServer(currentServer);

    if (subTable === 'env') {
      if (!target.env) target.env = {};
      target.env[key] = unquoteTomlScalar(val);
      continue;
    }
    if (subTable === 'headers') {
      if (!target.headers) target.headers = {};
      target.headers[key] = unquoteTomlScalar(val);
      continue;
    }

    if (key === 'args') {
      if (val.startsWith('[') && !val.includes(']')) {
        pendingArrayKey = 'args';
        pendingArrayBuf = val;
      } else {
        target.args = parseTomlStringArray(val);
      }
    } else if (key === 'url') {
      target.url = unquoteTomlScalar(val);
    } else if (key === 'command') {
      target.command = unquoteTomlScalar(val);
    } else if (key === 'cwd') {
      target.cwd = unquoteTomlScalar(val);
    } else if (key === 'enabled') {
      target.enabled = val === 'true';
    } else if (key === 'disabled') {
      target.disabled = val === 'true';
    }
  }

  return result;
}

function importCodexTomlFile(
  pluginsRepo: PluginsRepository,
  acc: ImportAccumulator,
  tomlPath: string,
): void {
  if (!fs.existsSync(tomlPath)) return;
  try {
    const raw = fs.readFileSync(tomlPath, 'utf8');
    const servers = parseCodexConfigTomlMcpServers(raw);
    for (const [name, entry] of Object.entries(servers)) {
      upsertImportedMcpServer(
        pluginsRepo,
        acc,
        name,
        entry,
        tomlPath,
        'codex',
        'Codex',
      );
    }
  } catch (err) {
    acc.warnings.push(
      `读取 ${tomlPath} 失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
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
  const acc = createAccumulator();
  importMcpJsonFile(
    pluginsRepo,
    acc,
    path.join(geminiConfigDir, 'mcp_config.json'),
    'antigravity',
    'Antigravity (agy)',
  );
  importSkillsDirectory(
    pluginsRepo,
    acc,
    path.join(geminiConfigDir, 'skills'),
    'antigravity',
    'Antigravity (agy)',
  );
  return acc;
}

export interface ImportAllLocalOptions {
  homeDir?: string;
  geminiConfigDir?: string;
  sources?: LocalPluginSourceClient[];
}

export function importAllLocalPlugins(
  pluginsRepo: PluginsRepository,
  options: ImportAllLocalOptions = {},
): ImportPluginsResult {
  const homeDir = options.homeDir || os.homedir();
  const geminiConfigDir =
    options.geminiConfigDir || path.join(homeDir, '.gemini', 'config');
  const enabledSources = new Set<LocalPluginSourceClient>(
    options.sources && options.sources.length > 0
      ? options.sources
      : ['antigravity', 'claude', 'codex', 'workbuddy', 'agents_skills'],
  );

  const acc = createAccumulator();

  if (enabledSources.has('antigravity')) {
    importMcpJsonFile(
      pluginsRepo,
      acc,
      path.join(geminiConfigDir, 'mcp_config.json'),
      'antigravity',
      'Antigravity (agy)',
    );
    importSkillsDirectory(
      pluginsRepo,
      acc,
      path.join(geminiConfigDir, 'skills'),
      'antigravity',
      'Antigravity (agy)',
    );
  }

  if (enabledSources.has('claude')) {
    importMcpJsonFile(
      pluginsRepo,
      acc,
      path.join(homeDir, '.claude.json'),
      'claude',
      'Claude Code',
    );
    importMcpJsonFile(
      pluginsRepo,
      acc,
      path.join(homeDir, '.claude', 'settings.json'),
      'claude',
      'Claude Code',
    );
    importSkillsDirectory(
      pluginsRepo,
      acc,
      path.join(homeDir, '.claude', 'skills'),
      'claude',
      'Claude Code',
    );
  }

  if (enabledSources.has('codex')) {
    importCodexTomlFile(
      pluginsRepo,
      acc,
      path.join(homeDir, '.codex', 'config.toml'),
    );
    importSkillsDirectory(
      pluginsRepo,
      acc,
      path.join(homeDir, '.codex', 'skills'),
      'codex',
      'Codex',
    );
  }

  if (enabledSources.has('workbuddy')) {
    importMcpJsonFile(
      pluginsRepo,
      acc,
      path.join(homeDir, '.codebuddy.json'),
      'workbuddy',
      'WorkBuddy / CodeBuddy',
    );
    importMcpJsonFile(
      pluginsRepo,
      acc,
      path.join(homeDir, '.codebuddy', 'mcp.json'),
      'workbuddy',
      'WorkBuddy / CodeBuddy',
    );
    importMcpJsonFile(
      pluginsRepo,
      acc,
      path.join(homeDir, '.workbuddy', 'mcp.json'),
      'workbuddy',
      'WorkBuddy / CodeBuddy',
    );
    importSkillsDirectory(
      pluginsRepo,
      acc,
      path.join(homeDir, '.codebuddy', 'skills'),
      'workbuddy',
      'WorkBuddy / CodeBuddy',
    );
    importSkillsDirectory(
      pluginsRepo,
      acc,
      path.join(homeDir, '.workbuddy', 'skills'),
      'workbuddy',
      'WorkBuddy / CodeBuddy',
    );
  }

  if (enabledSources.has('agents_skills')) {
    importSkillsDirectory(
      pluginsRepo,
      acc,
      path.join(homeDir, '.agents', 'skills'),
      'agents_skills',
      '通用 Agent Skills',
    );
  }

  return acc;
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
      metadata: { sourceClient: 'local_dir' },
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
      metadata: { sourceClient: 'local_dir' },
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
