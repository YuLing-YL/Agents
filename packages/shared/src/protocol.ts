import type {
  AgentConfig,
  AgentKind,
  ArtifactType,
  ChatType,
  CliAuthStatusItem,
  ConcurrencyMode,
  DiscoveredSoftware,
  MemberPluginOverrides,
  MemberRuntimeOverrides,
  PermissionTier,
  ProviderModelOption,
  ProviderType,
  ReasoningEffort,
} from './models.js';
import type {
  PluginKind,
  PluginManifest,
  PluginScope,
  PluginSourceType,
  PluginTrustPolicy,
} from './plugins.js';

export interface CreateProjectRequest {
  name?: string;
  rootPath: string;
}

export interface CreateAgentRequest {
  name: string;
  avatar?: string;
  kind?: AgentKind;
  providerType: ProviderType;
  modelId: string;
  systemPrompt?: string;
  permissionTier: PermissionTier;
  handoffRequiresApproval?: boolean;
  config?: {
    authMode?: AgentConfig['authMode'];
    cliPath?: string;
    baseURL?: string;
    appName?: string;
    appPath?: string;
    dshProfile?: string;
    dshPatchPath?: string;
    providerPreset?: AgentConfig['providerPreset'];
    apiKey?: string;
    temperature?: number;
    reasoningEffort?: ReasoningEffort;
    allowSelfMountPlugins?: boolean;
    rolePresetId?: string;
  };
}

export interface UpdateAgentRequest {
  name?: string;
  avatar?: string;
  kind?: AgentKind;
  providerType?: ProviderType;
  modelId?: string;
  systemPrompt?: string;
  permissionTier?: PermissionTier;
  handoffRequiresApproval?: boolean;
  config?: {
    authMode?: AgentConfig['authMode'];
    cliPath?: string;
    baseURL?: string;
    appName?: string;
    appPath?: string;
    dshProfile?: string;
    dshPatchPath?: string;
    providerPreset?: AgentConfig['providerPreset'];
    apiKey?: string;
    clearApiKey?: boolean;
    temperature?: number;
    reasoningEffort?: ReasoningEffort;
    allowSelfMountPlugins?: boolean;
    rolePresetId?: string;
  };
}

export interface CreateChatRequest {
  type: ChatType;
  title?: string;
  projectId?: string | null;
  permissionCeiling?: PermissionTier;
  memberAgentIds: string[];
}

export interface UpdateChatRequest {
  title?: string;
  projectId?: string | null;
  permissionCeiling?: PermissionTier;
  pinned?: boolean;
  concurrencyMode?: ConcurrencyMode;
  maxHops?: number;
}

export interface AddChatMemberRequest {
  agentProfileId: string;
}

export interface UpdateMemberPluginOverridesRequest {
  overrides: MemberPluginOverrides;
}

export interface UpdateMemberRuntimeOverridesRequest {
  overrides: MemberRuntimeOverrides;
}

export interface SendMessageRequest {
  content: string;
  mentionedAgentIds?: string[];
  quotedArtifactIds?: string[];
  replyToId?: string;
  dispatchMode?: 'sequential' | 'parallel';
}

export interface ForwardMessageRequest {
  targetChatId?: string;
  targetAgentProfileId?: string;
  targetProjectId?: string | null;
  extraPrompt?: string;
}

export interface SaveArtifactRequest {
  title?: string;
  type?: ArtifactType;
  visibility?: 'project' | 'chat_only';
}

export interface ResolveApprovalRequest {
  decision: 'approved' | 'approved_for_session' | 'rejected';
}

export interface ResolveHandoffRequest {
  decision: 'approved' | 'rejected';
  editedPrompt?: string;
}

export interface CreatePluginRequest {
  name: string;
  version?: string;
  scope?: PluginScope;
  kind: PluginKind;
  sourceType?: PluginSourceType;
  sourceUri?: string;
  manifest: PluginManifest;
  enabled?: boolean;
  secrets?: Record<string, string>;
}

export interface ImportLocalDirPluginRequest {
  dirPath: string;
  name?: string;
}

export interface UpdatePluginRequest {
  name?: string;
  enabled?: boolean;
  manifest?: PluginManifest;
}

export interface SetAgentPluginsRequest {
  bindings: Array<{
    pluginId: string;
    enabled: boolean;
    trustPolicy?: PluginTrustPolicy;
    configOverride?: Record<string, unknown>;
  }>;
}

export interface AdapterHealth {
  providerType: ProviderType;
  available: boolean;
  cliInstalled?: boolean;
  version?: string;
  message: string;
  defaultModels: Array<{ id: string; name: string }>;
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  dataDir: string;
  uptimeSeconds: number;
  activeRuns: number;
  activeRunsByChat?: Record<string, string[]>;
  providers: AdapterHealth[];
}

export interface DiscoveryResponse {
  scannedAt: number;
  items: DiscoveredSoftware[];
}

export interface CliAuthStatusResponse {
  checkedAt: number;
  checking: boolean;
  items: CliAuthStatusItem[];
}

export interface RefreshCliAuthRequest {
  warmupServices?: boolean;
}

export interface ResolveExternalHandoffRequest {
  action: 'complete' | 'cancel';
  replyText?: string;
  saveAsArtifact?: boolean;
}

export interface ProviderModelsResponse {
  providerType: ProviderType;
  models: ProviderModelOption[];
  fetchedAt: number;
}
