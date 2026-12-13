import type {
  AdapterHealth,
  AgentProfile,
  PermissionTier,
  ProviderType,
  ResolvedAgentPlugins,
  RiskLevel,
  UnifiedEvent,
} from '@weagent/shared';

export interface HistoryTurnMessage {
  role: 'user' | 'assistant' | 'system';
  name?: string;
  content: string;
}

export interface ApprovalRequestInput {
  toolCallId?: string;
  title: string;
  kind: string;
  riskLevel: RiskLevel;
  reason?: string;
  input?: unknown;
}

export interface ExternalHandoffRequestInput {
  appName: string;
  appPath?: string;
  promptText: string;
}

export interface AdapterRunContext {
  runId: string;
  chatId: string;
  messageId: string;
  agentProfile: AgentProfile;
  effectiveTier: PermissionTier;
  cwd: string;
  externalSessionId: string | null;
  prompt: string;
  history: HistoryTurnMessage[];
  apiKey: string | null;
  resolvedPlugins: ResolvedAgentPlugins;
  signal: AbortSignal;
  emit: (event: UnifiedEvent) => void;
  requestApproval: (
    req: ApprovalRequestInput,
  ) => Promise<'approved' | 'rejected'>;
  requestExternalHandoff: (
    req: ExternalHandoffRequestInput,
  ) => Promise<{ action: 'complete' | 'cancel'; replyText?: string }>;
}

export interface AdapterTurnResult {
  externalSessionId: string | null;
  finalText: string;
  aborted?: boolean;
}

export interface AgentAdapter {
  readonly providerType: ProviderType;
  readonly isStatefulSession: boolean;
  runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult>;
  abort?(runId: string): Promise<void>;
  disposeSession?(chatId: string, agentProfileId: string): Promise<void>;
  disposeAll(): Promise<void>;
  healthCheck(): Promise<AdapterHealth>;
}
