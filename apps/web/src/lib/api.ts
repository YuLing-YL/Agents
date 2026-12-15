import type {
  AgentPluginBinding,
  AgentProfile,
  Artifact,
  ChatMember,
  ChatSummary,
  CliAuthStatusResponse,
  CreateAgentRequest,
  CreateChatRequest,
  CreatePluginRequest,
  DiscoveryResponse,
  FileTreeNode,
  ForwardMessageRequest,
  HealthResponse,
  ImportPluginsResult,
  MemberPluginOverrides,
  MemberRuntimeOverrides,
  Message,
  PluginRecord,
  Project,
  ProviderModelsResponse,
  ProviderType,
  ResolveApprovalRequest,
  ResolveExternalHandoffRequest,
  ResolveHandoffRequest,
  SaveArtifactRequest,
  SendMessageRequest,
  SetAgentPluginsRequest,
  UpdateAgentRequest,
  UpdateChatRequest,
} from '@weagent/shared';

export const DAEMON_BASE_URL =
  import.meta.env.VITE_DAEMON_URL || 'http://127.0.0.1:4789';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${DAEMON_BASE_URL}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    throw new Error(
      `无法连接本地后台服务（${DAEMON_BASE_URL}），请确认 Daemon 已启动或在终端重新运行 pnpm dev。(${raw})`,
    );
  }
  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) errMsg = body.error;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }
  return (await res.json()) as T;
}

export const api = {
  health: () => request<HealthResponse>('/api/health'),
  getCliAuthStatus: () => request<CliAuthStatusResponse>('/api/auth/status'),
  refreshCliAuthStatus: (warmupServices = true) =>
    request<CliAuthStatusResponse>('/api/auth/status/refresh', {
      method: 'POST',
      body: JSON.stringify({ warmupServices }),
    }),
  listProviderModels: (providerType: ProviderType) =>
    request<ProviderModelsResponse>(
      `/api/providers/${providerType}/models`,
    ),

  // Projects
  listProjects: () => request<{ projects: Project[] }>('/api/projects'),
  createProject: (rootPath: string, name?: string) =>
    request<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ rootPath, name }),
    }),
  getProjectFiles: (projectId: string) =>
    request<{ project: Project; tree: FileTreeNode[] }>(
      `/api/projects/${projectId}/files`,
    ),
  getProjectArtifacts: (projectId: string) =>
    request<{ artifacts: Artifact[] }>(
      `/api/projects/${projectId}/artifacts`,
    ),
  deleteArtifact: (artifactId: string) =>
    request<{ ok: boolean }>(`/api/artifacts/${artifactId}`, {
      method: 'DELETE',
    }),
  deleteProject: (projectId: string) =>
    request<{ ok: boolean }>(`/api/projects/${projectId}`, {
      method: 'DELETE',
    }),

  // Agents
  listAgents: () => request<{ agents: AgentProfile[] }>('/api/agents'),
  createAgent: (data: CreateAgentRequest) =>
    request<{ agent: AgentProfile }>('/api/agents', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateAgent: (id: string, data: UpdateAgentRequest) =>
    request<{ agent: AgentProfile }>(`/api/agents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteAgent: (id: string) =>
    request<{ ok: boolean }>(`/api/agents/${id}`, { method: 'DELETE' }),
  getAgentPlugins: (id: string) =>
    request<{ bindings: AgentPluginBinding[] }>(`/api/agents/${id}/plugins`),
  setAgentPlugins: (id: string, data: SetAgentPluginsRequest) =>
    request<{ bindings: AgentPluginBinding[] }>(`/api/agents/${id}/plugins`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  // Chats
  listChats: () => request<{ chats: ChatSummary[] }>('/api/chats'),
  createChat: (data: CreateChatRequest) =>
    request<{ chat: ChatSummary }>('/api/chats', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateChat: (id: string, data: UpdateChatRequest) =>
    request<{ chat: ChatSummary }>(`/api/chats/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  markChatRead: (id: string) =>
    request<{ chat: ChatSummary }>(`/api/chats/${id}/read`, { method: 'POST' }),
  addChatMember: (chatId: string, agentProfileId: string) =>
    request<{ member: ChatMember; chat: ChatSummary }>(
      `/api/chats/${chatId}/members`,
      {
        method: 'POST',
        body: JSON.stringify({ agentProfileId }),
      },
    ),
  removeChatMember: (chatId: string, agentId: string) =>
    request<{ ok: boolean; chat: ChatSummary }>(
      `/api/chats/${chatId}/members/${agentId}`,
      { method: 'DELETE' },
    ),
  setMemberPluginOverrides: (
    chatId: string,
    agentId: string,
    overrides: MemberPluginOverrides,
  ) =>
    request<{ member: ChatMember; chat: ChatSummary }>(
      `/api/chats/${chatId}/members/${agentId}/plugin-overrides`,
      {
        method: 'PUT',
        body: JSON.stringify({ overrides }),
      },
    ),
  setMemberRuntimeOverrides: (
    chatId: string,
    agentId: string,
    overrides: MemberRuntimeOverrides,
  ) =>
    request<{ member: ChatMember; chat: ChatSummary }>(
      `/api/chats/${chatId}/members/${agentId}/runtime-overrides`,
      {
        method: 'PUT',
        body: JSON.stringify({ overrides }),
      },
    ),
  deleteChat: (id: string) =>
    request<{ ok: boolean }>(`/api/chats/${id}`, { method: 'DELETE' }),
  resetChatContext: (chatId: string) =>
    request<{ ok: boolean; systemMessage: Message }>(
      `/api/chats/${chatId}/reset-context`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    ),

  // Messages & runs
  listMessages: (chatId: string) =>
    request<{ messages: Message[] }>(`/api/chats/${chatId}/messages`),
  sendMessage: (chatId: string, data: SendMessageRequest) =>
    request<{ userMessage: Message; runIds: string[] }>(
      `/api/chats/${chatId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
    ),
  forwardMessage: (messageId: string, data: ForwardMessageRequest) =>
    request<{
      targetChat: ChatSummary;
      quoteArtifact: Artifact;
      userMessage: Message;
      runIds: string[];
    }>(`/api/messages/${messageId}/forward`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  saveMessageAsArtifact: (messageId: string, data: SaveArtifactRequest) =>
    request<{ artifact: Artifact }>(`/api/messages/${messageId}/save-artifact`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  abortRun: (runId: string) =>
    request<{ ok: boolean }>(`/api/runs/${runId}/abort`, { method: 'POST' }),
  abortChatRuns: (chatId: string) =>
    request<{ ok: boolean; count: number }>(`/api/chats/${chatId}/abort`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  abortAll: () =>
    request<{ ok: boolean; count: number }>('/api/runs/abort-all', {
      method: 'POST',
    }),

  // Approvals
  resolveApproval: (approvalId: string, decision: ResolveApprovalRequest['decision']) =>
    request<{ ok: boolean; staleCleared?: boolean }>(
      `/api/approvals/${approvalId}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ decision }),
      },
    ),

  // Handoffs
  resolveHandoff: (handoffId: string, data: ResolveHandoffRequest) =>
    request<{ ok: boolean }>(`/api/handoffs/${handoffId}/resolve`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Local AI Discovery & External Desktop Bridge
  discoverLocalAi: () => request<DiscoveryResponse>('/api/discovery/local-ai'),
  resolveExternalHandoff: (
    handoffId: string,
    data: ResolveExternalHandoffRequest,
  ) =>
    request<{ ok: boolean; artifact?: Artifact }>(
      `/api/external-handoffs/${handoffId}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
    ),
  reopenExternalHandoff: (handoffId: string) =>
    request<{ ok: boolean }>(`/api/external-handoffs/${handoffId}/reopen`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  readClipboard: () => request<{ text: string }>('/api/system/clipboard'),

  // Plugins
  listPlugins: () => request<{ plugins: PluginRecord[] }>('/api/plugins'),
  createPlugin: (data: CreatePluginRequest) =>
    request<{ plugin: PluginRecord }>('/api/plugins', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  importAgyPlugins: () =>
    request<ImportPluginsResult>('/api/plugins/import/agy', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  importAllLocalPlugins: () =>
    request<ImportPluginsResult>('/api/plugins/import/local', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  importLocalDirPlugin: (dirPath: string, name?: string) =>
    request<{ plugin: PluginRecord }>('/api/plugins/local-dir', {
      method: 'POST',
      body: JSON.stringify({ dirPath, name }),
    }),
  updatePlugin: (id: string, data: { name?: string; enabled?: boolean }) =>
    request<{ plugin: PluginRecord }>(`/api/plugins/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deletePlugin: (id: string) =>
    request<{ ok: boolean }>(`/api/plugins/${id}`, { method: 'DELETE' }),
};
