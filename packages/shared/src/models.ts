export type ProviderType =
  | 'antigravity'
  | 'workbuddy'
  | 'deepseek_harness'
  | 'doubao_cli'
  | 'codex'
  | 'claude'
  | 'gemini'
  | 'openai_compat'
  | 'desktop_bridge';

export type ReasoningEffort =
  | 'default'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

export const REASONING_EFFORT_ORDER: ReasoningEffort[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  default: '默认',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
};

export interface ProviderModelOption {
  id: string;
  name: string;
  providerHint?: string;
  supportedEfforts?: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
  effortVariantIds?: Partial<Record<ReasoningEffort, string>>;
}

export type AgentKind = 'agent' | 'chat';

export type PermissionTier =
  | 'read_only'
  | 'ask_all_writes'
  | 'ask_high_risk'
  | 'full_auto';

export type ChatType = 'direct' | 'group';

export type ConcurrencyMode = 'serial_lock' | 'git_worktree';

export type MessageSenderType = 'user' | 'agent' | 'system';

export type MessageStatus = 'streaming' | 'done' | 'aborted' | 'error';

export type ArtifactType = 'markdown_doc' | 'file_list' | 'git_diff' | 'quote';

export type ArtifactVisibility = 'project' | 'chat_only';

export type HandoffStatus =
  | 'pending_approval'
  | 'running'
  | 'completed'
  | 'rejected'
  | 'aborted';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'aborted';

export type ExternalHandoffStatus = 'waiting_reply' | 'completed' | 'cancelled';

export type DiscoveryCategory =
  | 'ready_cli'
  | 'ready_desktop_bridge'
  | 'installable_cli';

export type CliAuthState =
  | 'checking'
  | 'logged_in'
  | 'logged_out'
  | 'network_error'
  | 'not_installed'
  | 'unknown';

export interface CliAuthStatusItem {
  providerType: ProviderType;
  name: string;
  installed: boolean;
  state: CliAuthState;
  hasLocalSession?: boolean;
  serviceRunning?: boolean;
  accountHint?: string;
  message: string;
  loginCommand?: string;
  checkedAt: number;
}

export type RiskLevel = 'low' | 'medium' | 'high';

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  isGitRepo: boolean;
  createdAt: number;
}

export interface AgentConfig {
  authMode?: 'cli' | 'api_key' | 'local_server' | 'desktop_bridge';
  cliPath?: string;
  baseURL?: string;
  appName?: string;
  appPath?: string;
  dshProfile?: string;
  dshPatchPath?: string;
  providerPreset?:
    | 'doubao_ark'
    | 'lm_studio'
    | 'ollama'
    | 'deepseek_api'
    | 'custom';
  secretRef?: string;
  hasApiKey?: boolean;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  extraArgs?: string[];
  allowSelfMountPlugins?: boolean;
  rolePresetId?: string;
}

export interface AgentProfile {
  id: string;
  name: string;
  avatar: string;
  kind: AgentKind;
  providerType: ProviderType;
  modelId: string;
  systemPrompt: string;
  permissionTier: PermissionTier;
  handoffRequiresApproval: boolean;
  config: AgentConfig;
  createdAt: number;
}

export interface MemberPluginOverrides {
  enabledPluginIds?: string[];
  disabledPluginIds?: string[];
}

export interface MemberRuntimeOverrides {
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
}

export interface ChatMember {
  chatId: string;
  agentProfileId: string;
  externalSessionId: string | null;
  lastSeenMessageId: string | null;
  worktreePath: string | null;
  pluginOverrides: MemberPluginOverrides;
  runtimeOverrides?: MemberRuntimeOverrides;
  joinedAt: number;
  profile?: AgentProfile;
}

export interface Chat {
  id: string;
  type: ChatType;
  title: string;
  projectId: string | null;
  permissionCeiling: PermissionTier;
  orchestratorAgentId: string | null;
  maxHops: number;
  concurrencyMode: ConcurrencyMode;
  pinned: boolean;
  unreadCount: number;
  updatedAt: number;
}

export interface ChatSummary extends Chat {
  members: ChatMember[];
  project?: Project | null;
  lastMessagePreview?: string;
}

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface ThinkingBlock {
  type: 'thinking';
  text: string;
}

export interface ToolCallBlock {
  type: 'tool_call';
  toolCallId: string;
  title: string;
  kind: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  input?: unknown;
  output?: unknown;
  locations?: string[];
}

export interface ApprovalCardBlock {
  type: 'approval_card';
  approvalId: string;
  toolCallId?: string;
  title: string;
  kind: string;
  riskLevel: RiskLevel;
  reason?: string;
  input?: unknown;
  status: ApprovalStatus;
  createdAt?: number;
  expiresAt?: number;
  resolvedAt?: number;
}

export interface HandoffCardBlock {
  type: 'handoff_card';
  handoffId: string;
  fromAgentId: string;
  toAgentId: string;
  fromAgentName?: string;
  toAgentName?: string;
  summary: string;
  nextPrompt?: string;
  artifactIds?: string[];
  hopIndex?: number;
  status: HandoffStatus;
  resolvedAt?: number;
}

export interface ArtifactRefBlock {
  type: 'artifact_ref';
  artifactId: string;
  artifactType: ArtifactType;
  title: string;
}

export interface ExternalHandoffCardBlock {
  type: 'external_handoff_card';
  handoffId: string;
  appName: string;
  appPath?: string;
  promptText: string;
  status: ExternalHandoffStatus;
  resolvedAt?: number;
}

export type MessageBlock =
  | TextBlock
  | ThinkingBlock
  | ToolCallBlock
  | ApprovalCardBlock
  | HandoffCardBlock
  | ArtifactRefBlock
  | ExternalHandoffCardBlock;

export interface DiscoveredSoftware {
  id: string;
  name: string;
  avatar: string;
  category: DiscoveryCategory;
  providerType: ProviderType;
  authMode: 'cli' | 'local_server' | 'desktop_bridge' | 'api_key';
  installed: boolean;
  ready: boolean;
  binaryPath?: string;
  appPath?: string;
  appName?: string;
  baseURL?: string;
  version?: string;
  defaultKind: AgentKind;
  defaultModelId: string;
  defaultReasoningEffort?: ReasoningEffort;
  availableModels: ProviderModelOption[];
  defaultPermissionTier: PermissionTier;
  defaultSystemPrompt: string;
  statusMessage: string;
  installHint?: string;
  detectedConfigDir?: string;
  supportsArkApiSwitch?: boolean;
  providerPreset?: AgentConfig['providerPreset'];
}

export interface Message {
  id: string;
  chatId: string;
  senderType: MessageSenderType;
  senderAgentId: string | null;
  replyToId: string | null;
  runId: string | null;
  blocks: MessageBlock[];
  status: MessageStatus;
  createdAt: number;
}

export interface Handoff {
  id: string;
  runId: string;
  sourceChatId: string;
  targetChatId: string;
  fromAgentId: string;
  toAgentId: string;
  hopIndex: number;
  summary: string;
  prompt: string;
  artifactIds: string[];
  status: HandoffStatus;
  createdAt: number;
}

export interface ArtifactPayload {
  content?: string;
  files?: Array<{ path: string; action: string }>;
  sourceMessageId?: string;
  sourceChatId?: string;
  sourceSenderName?: string;
}

export interface Artifact {
  id: string;
  projectId: string | null;
  sourceChatId: string;
  creatorAgentId: string | null;
  type: ArtifactType;
  title: string;
  payload: ArtifactPayload;
  visibility: ArtifactVisibility;
  createdAt: number;
  creatorName?: string;
  sourceChatTitle?: string;
}

export interface FileTreeNode {
  name: string;
  path: string;
  relativePath: string;
  type: 'file' | 'directory';
  children?: FileTreeNode[];
}
