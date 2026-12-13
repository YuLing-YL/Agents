export type PluginScope = 'agent_capability' | 'platform_extension';

export type PluginKind =
  | 'mcp_server'
  | 'skill'
  | 'native_bridge'
  | 'adapter_ext'
  | 'ui_card_ext'
  | 'hook_ext';

export type PluginSourceType =
  | 'local_dir'
  | 'json_form'
  | 'imported'
  | 'git'
  | 'npm';

export type PluginTrustPolicy = 'inherit' | 'always_allow' | 'always_ask';

export interface McpStdioManifest {
  transport: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpHttpManifest {
  transport: 'http';
  url: string;
  headers?: Record<string, string>;
}

export type McpServerManifest = McpStdioManifest | McpHttpManifest;

export interface SkillManifest {
  skillName: string;
  description?: string;
  entryFilePath?: string;
  inlineContent?: string;
}

export interface PluginManifest {
  description?: string;
  mcp?: McpServerManifest;
  skill?: SkillManifest;
  importedFrom?: string;
  metadata?: Record<string, unknown>;
}

export interface PluginRecord {
  id: string;
  name: string;
  version: string;
  scope: PluginScope;
  kind: PluginKind;
  sourceType: PluginSourceType;
  sourceUri: string;
  manifest: PluginManifest;
  enabled: boolean;
  secretRefs: Record<string, string>;
  createdAt: number;
}

export interface AgentPluginBinding {
  agentProfileId: string;
  pluginId: string;
  enabled: boolean;
  trustPolicy: PluginTrustPolicy;
  configOverride: Record<string, unknown>;
  updatedAt: number;
  plugin?: PluginRecord;
}

export interface ResolvedMcpServer {
  pluginId: string;
  name: string;
  trustPolicy: PluginTrustPolicy;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

export interface ResolvedSkill {
  pluginId: string;
  name: string;
  description?: string;
  content: string;
  sourceUri: string;
}

export interface ResolvedAgentPlugins {
  agentProfileId: string;
  chatId: string;
  mcpServers: ResolvedMcpServer[];
  skills: ResolvedSkill[];
  skillsPromptAppend: string;
  fingerprint: string;
  snapshotPath: string;
}

export interface ImportPluginsResult {
  imported: number;
  updated: number;
  skipped: number;
  plugins: PluginRecord[];
  warnings: string[];
  bySource?: Record<string, { imported: number; updated: number; skipped: number }>;
}
