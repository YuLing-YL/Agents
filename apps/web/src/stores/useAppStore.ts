import { create } from 'zustand';
import type {
  AgentPluginBinding,
  AgentProfile,
  Artifact,
  ChatSummary,
  CliAuthStatusItem,
  DiscoveredSoftware,
  FileTreeNode,
  HealthResponse,
  MemberActivityState,
  Message,
  MessageBlock,
  PluginRecord,
  Project,
  ProviderModelOption,
  ProviderType,
  ToolCallBlock,
  UnifiedEvent,
} from '@weagent/shared';
import { api } from '../lib/api';
import {
  loadAllChatDrafts,
  saveAllChatDrafts,
  type ChatDraft,
} from '../lib/chat-drafts';
import {
  DEFAULT_WEB_NOTIFICATION_PREFS,
  dispatchDesktopNotification,
  evaluateNotificationForEvent,
  loadWebNotificationPrefs,
  saveWebNotificationPrefs,
} from '../lib/desktop-notifications';
import type { DesktopPreferences } from '../types/desktop';

export type NavTab = 'chats' | 'contacts' | 'plugins' | 'projects';
export type RightTab = 'artifacts' | 'files' | 'settings';

export interface ToastItem {
  id: string;
  text: string;
  kind: 'info' | 'success' | 'error';
}

export interface QueuedChatMessage {
  id: string;
  chatId: string;
  content: string;
  mentionedAgentIds: string[];
  quotedArtifactIds: string[];
  dispatchMode?: 'sequential' | 'parallel';
  createdAt: number;
}

interface AppState {
  theme: 'light' | 'dark';
  daemonConnected: boolean;
  health: HealthResponse | null;
  activeNav: NavTab;
  rightPanelOpen: boolean;
  rightTab: RightTab;

  projects: Project[];
  agents: AgentProfile[];
  chats: ChatSummary[];
  plugins: PluginRecord[];
  activeChatId: string | null;

  messagesByChat: Record<string, Message[]>;
  artifactsByProject: Record<string, Artifact[]>;
  filesByProject: Record<string, FileTreeNode[]>;
  agentBindingsByAgent: Record<string, AgentPluginBinding[]>;

  runningRunsByChat: Record<string, string[]>;
  queuedMessagesByChat: Record<string, QueuedChatMessage[]>;
  memberStates: Record<string, MemberActivityState>;
  quotedArtifactsByChat: Record<string, Artifact[]>;
  toasts: ToastItem[];

  discoveredSoftware: DiscoveredSoftware[];
  discoveryScanning: boolean;
  discoveryModalOpen: boolean;
  pendingContactDraft: DiscoveredSoftware | null;
  modelsByProvider: Record<string, ProviderModelOption[]>;
  loadingModelsFor: string | null;

  cliAuthStatuses: CliAuthStatusItem[];
  cliAuthChecking: boolean;
  cliAuthCheckedAt: number | null;

  pendingApprovalsByChat: Record<string, string[]>;
  highlightedMessageId: string | null;
  draftsByChat: Record<string, ChatDraft>;
  desktopPrefs: DesktopPreferences;
  desktopShortcutRegistered: boolean;
  desktopShortcutError: string | null;

  setTheme: (theme: 'light' | 'dark') => void;
  toggleTheme: () => void;
  setDaemonConnected: (connected: boolean) => void;
  setActiveNav: (nav: NavTab) => void;
  setRightPanelOpen: (open: boolean) => void;
  setRightTab: (tab: RightTab) => void;
  pushToast: (text: string, kind?: ToastItem['kind']) => void;
  dismissToast: (id: string) => void;

  bootstrap: () => Promise<void>;
  refreshHealth: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  refreshChats: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  refreshPlugins: () => Promise<void>;
  refreshCliAuthStatus: (warmupServices?: boolean) => Promise<void>;
  loadAgentBindings: (agentId: string) => Promise<void>;

  selectChat: (chatId: string) => Promise<void>;
  loadProjectContext: (projectId: string) => Promise<void>;

  addQuotedArtifact: (chatId: string, artifact: Artifact) => void;
  removeQuotedArtifact: (chatId: string, artifactId: string) => void;
  clearQuotedArtifacts: (chatId: string) => void;

  enqueueChatMessage: (
    chatId: string,
    payload: Omit<QueuedChatMessage, 'id' | 'chatId' | 'createdAt'>,
  ) => void;
  removeQueuedMessage: (chatId: string, queueId: string) => void;
  sendQueuedMessageNow: (chatId: string, queueId: string) => Promise<void>;
  abortChat: (chatId: string) => Promise<void>;

  setDiscoveryModalOpen: (open: boolean) => void;
  scanLocalAi: () => Promise<void>;
  loadProviderModels: (
    providerType: ProviderType,
    force?: boolean,
  ) => Promise<void>;
  startCreateContactFromSoftware: (item: DiscoveredSoftware) => void;
  startCreateManualApiContact: (
    preset: 'openai_compat' | 'doubao_ark' | 'gemini_sdk' | 'deepseek_api',
  ) => void;
  clearPendingContactDraft: () => void;

  loadDesktopPreferences: () => Promise<void>;
  updateDesktopPreferences: (
    patch: Partial<DesktopPreferences>,
  ) => Promise<void>;
  markActiveChatReadIfFocused: () => Promise<void>;
  navigateToChatMessage: (chatId: string, messageId?: string) => Promise<void>;
  reconcileExpiredApprovals: () => void;
  setChatDraft: (chatId: string, draft: ChatDraft | null) => void;
  clearChatDraft: (chatId: string) => void;

  handleWsEvent: (event: UnifiedEvent) => void;
}

const savedTheme =
  (typeof localStorage !== 'undefined' &&
    (localStorage.getItem('weagent_theme') as 'light' | 'dark' | null)) ||
  'light';

if (typeof document !== 'undefined') {
  document.documentElement.setAttribute('data-theme', savedTheme);
}

function isDocumentActive(): boolean {
  if (typeof document === 'undefined') return true;
  return document.hasFocus() && document.visibilityState !== 'hidden';
}

export function extractPendingApprovalIds(
  messages: Message[],
  now = Date.now(),
): string[] {
  const ids = new Set<string>();
  for (const msg of messages) {
    for (const block of msg.blocks) {
      if (block.type === 'approval_card' && block.status === 'pending') {
        const expired =
          typeof block.expiresAt === 'number' && block.expiresAt <= now;
        if (msg.status === 'streaming' && !expired) {
          ids.add(block.approvalId);
        }
      } else if (
        block.type === 'handoff_card' &&
        block.status === 'pending_approval'
      ) {
        ids.add(block.handoffId);
      } else if (
        block.type === 'external_handoff_card' &&
        block.status === 'waiting_reply' &&
        msg.status === 'streaming'
      ) {
        ids.add(block.handoffId);
      }
    }
  }
  return Array.from(ids);
}

function addPendingId(
  map: Record<string, string[]>,
  chatId: string,
  id: string,
): Record<string, string[]> {
  const prev = map[chatId] || [];
  if (prev.includes(id)) return map;
  return { ...map, [chatId]: [...prev, id] };
}

function removePendingId(
  map: Record<string, string[]>,
  chatId: string,
  id: string,
): Record<string, string[]> {
  const prev = map[chatId];
  if (!prev || !prev.includes(id)) return map;
  const next = prev.filter((item) => item !== id);
  if (next.length === 0) {
    const copy = { ...map };
    delete copy[chatId];
    return copy;
  }
  return { ...map, [chatId]: next };
}

function syncDesktopStatus(state: {
  chats: ChatSummary[];
  pendingApprovalsByChat: Record<string, string[]>;
  runningRunsByChat: Record<string, string[]>;
  daemonConnected: boolean;
}) {
  const unreadCount = state.chats.reduce(
    (acc, c) => acc + (c.unreadCount || 0),
    0,
  );
  let pendingApprovalCount = 0;
  let pendingApprovalChatId: string | null = null;
  for (const [chatId, ids] of Object.entries(state.pendingApprovalsByChat)) {
    if (ids.length > 0) {
      pendingApprovalCount += ids.length;
      if (!pendingApprovalChatId) {
        pendingApprovalChatId = chatId;
      }
    }
  }
  const runningCount = Object.values(state.runningRunsByChat).reduce(
    (acc, ids) => acc + ids.length,
    0,
  );

  if (typeof document !== 'undefined') {
    if (pendingApprovalCount > 0) {
      document.title = `[待审批 ${pendingApprovalCount}] WeAgent`;
    } else if (unreadCount > 0) {
      document.title = `(${unreadCount}) WeAgent`;
    } else {
      document.title = 'WeAgent';
    }
  }

  if (window.weagentDesktop?.syncDesktopStatus) {
    window.weagentDesktop
      .syncDesktopStatus({
        unreadCount,
        pendingApprovalCount,
        pendingApprovalChatId,
        runningCount,
        daemonConnected: state.daemonConnected,
      })
      .catch(() => {});
  } else {
    const total = Math.max(unreadCount, pendingApprovalCount);
    window.weagentDesktop?.setBadgeCount(total).catch(() => {});
  }
}

const manuallyAbortedChats = new Set<string>();
const queueFlushTimers = new Map<string, number>();
let highlightTimerId: number | null = null;

function hasPendingHandoffCard(messages: Message[] | undefined): boolean {
  if (!messages?.length) return false;
  return messages.some((m) =>
    m.blocks.some(
      (b) => b.type === 'handoff_card' && b.status === 'pending_approval',
    ),
  );
}

export const useAppStore = create<AppState>((set, get) => ({
  theme: savedTheme,
  daemonConnected: false,
  health: null,
  activeNav: 'chats',
  rightPanelOpen: true,
  rightTab: 'artifacts',

  projects: [],
  agents: [],
  chats: [],
  plugins: [],
  activeChatId: null,

  messagesByChat: {},
  artifactsByProject: {},
  filesByProject: {},
  agentBindingsByAgent: {},

  runningRunsByChat: {},
  queuedMessagesByChat: {},
  memberStates: {},
  quotedArtifactsByChat: {},
  toasts: [],

  discoveredSoftware: [],
  discoveryScanning: false,
  discoveryModalOpen: false,
  pendingContactDraft: null,
  modelsByProvider: {},
  loadingModelsFor: null,

  cliAuthStatuses: [],
  cliAuthChecking: false,
  cliAuthCheckedAt: null,

  pendingApprovalsByChat: {},
  highlightedMessageId: null,
  draftsByChat: loadAllChatDrafts(),
  desktopPrefs:
    typeof window !== 'undefined' && !window.weagentDesktop?.isElectron
      ? loadWebNotificationPrefs()
      : { ...DEFAULT_WEB_NOTIFICATION_PREFS },
  desktopShortcutRegistered: false,
  desktopShortcutError: null,

  setTheme: (theme) => {
    localStorage.setItem('weagent_theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
    set({ theme });
  },

  toggleTheme: () => {
    const next = get().theme === 'light' ? 'dark' : 'light';
    get().setTheme(next);
  },

  setDaemonConnected: (connected) => {
    if (!connected) {
      for (const timer of queueFlushTimers.values()) {
        window.clearTimeout(timer);
      }
      queueFlushTimers.clear();
      set({
        daemonConnected: false,
        runningRunsByChat: {},
        memberStates: {},
      });
      syncDesktopStatus(get());
      return;
    }
    set({ daemonConnected: true });
    syncDesktopStatus(get());
    void get().bootstrap();
  },

  setActiveNav: (nav) => set({ activeNav: nav }),
  setRightPanelOpen: (open) => set({ rightPanelOpen: open }),
  setRightTab: (tab) => set({ rightTab: tab }),

  pushToast: (text, kind = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts, { id, text, kind }] }));
    window.setTimeout(() => {
      get().dismissToast(id);
    }, 3500);
  },

  dismissToast: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  bootstrap: async () => {
    try {
      const [health, projRes, agentRes, chatRes, pluginRes] = await Promise.all([
        api.health(),
        api.listProjects(),
        api.listAgents(),
        api.listChats(),
        api.listPlugins(),
      ]);
      set({
        daemonConnected: true,
        health,
        runningRunsByChat: health.activeRunsByChat ?? {},
        projects: projRes.projects,
        agents: agentRes.agents,
        chats: chatRes.chats,
        plugins: pluginRes.plugins,
      });
      syncDesktopStatus(get());

      const currentActive = get().activeChatId;
      const targetChat =
        chatRes.chats.find((c) => c.id === currentActive) || chatRes.chats[0];
      if (targetChat) {
        void get().selectChat(targetChat.id);
      }

      void Promise.all([
        api.listProviderModels('antigravity').catch(() => ({
          providerType: 'antigravity' as const,
          models: [],
          fetchedAt: Date.now(),
        })),
        api.discoverLocalAi().catch(() => ({ scannedAt: Date.now(), items: [] })),
        api.getCliAuthStatus().catch(() => null),
      ]).then(([modelsRes, discRes, authRes]) => {
        set((s) => ({
          discoveredSoftware: discRes.items,
          modelsByProvider: {
            ...s.modelsByProvider,
            antigravity: modelsRes.models,
          },
          ...(authRes
            ? {
                cliAuthStatuses: authRes.items,
                cliAuthChecking: authRes.checking,
                cliAuthCheckedAt: authRes.checkedAt || null,
              }
            : {}),
        }));
      });
    } catch {
      // Daemon might still be starting
    }
  },

  refreshHealth: async () => {
    try {
      const health = await api.health();
      set({ health });
    } catch {
      // ignore
    }
  },

  refreshAgents: async () => {
    const { agents } = await api.listAgents();
    set({ agents });
  },

  refreshChats: async () => {
    const { chats } = await api.listChats();
    set({ chats });
    syncDesktopStatus(get());
  },

  refreshProjects: async () => {
    const { projects } = await api.listProjects();
    set({ projects });
  },

  refreshPlugins: async () => {
    const { plugins } = await api.listPlugins();
    set({ plugins });
  },

  refreshCliAuthStatus: async (warmupServices = true) => {
    set({ cliAuthChecking: true });
    try {
      const res = await api.refreshCliAuthStatus(warmupServices);
      set({
        cliAuthStatuses: res.items,
        cliAuthChecking: res.checking,
        cliAuthCheckedAt: res.checkedAt || null,
      });
      const installed = res.items.filter((i) => i.installed);
      const needAttention = installed.filter(
        (i) => i.state === 'logged_out' || i.state === 'network_error',
      );
      if (needAttention.length === 0) {
        get().pushToast(
          `已检测 ${installed.length} 个本机 CLI 登录状态，均正常就绪`,
          'success',
        );
      } else {
        get().pushToast(
          `检测完成：${needAttention.length} 个 CLI 需关注（请查看左下角登录态面板）`,
          'info',
        );
      }
    } catch (err) {
      set({ cliAuthChecking: false });
      get().pushToast(
        err instanceof Error ? err.message : '拉取 CLI 登录状态失败',
        'error',
      );
    }
  },

  loadAgentBindings: async (agentId) => {
    const { bindings } = await api.getAgentPlugins(agentId);
    set((s) => ({
      agentBindingsByAgent: { ...s.agentBindingsByAgent, [agentId]: bindings },
    }));
  },

  selectChat: async (chatId) => {
    set({ activeChatId: chatId, activeNav: 'chats' });
    try {
      const [{ messages }, readRes] = await Promise.all([
        api.listMessages(chatId),
        api.markChatRead(chatId),
      ]);
      set((s) => {
        const nextChats = s.chats.map((c) =>
          c.id === chatId ? readRes.chat : c,
        );
        const pendingIds = extractPendingApprovalIds(messages);
        const nextPending = { ...s.pendingApprovalsByChat };
        if (pendingIds.length > 0) {
          nextPending[chatId] = pendingIds;
        } else {
          delete nextPending[chatId];
        }
        return {
          messagesByChat: { ...s.messagesByChat, [chatId]: messages },
          chats: nextChats,
          pendingApprovalsByChat: nextPending,
        };
      });
      syncDesktopStatus(get());
      get().reconcileExpiredApprovals();
      if (readRes.chat.projectId) {
        await get().loadProjectContext(readRes.chat.projectId);
      }
    } catch (err) {
      get().pushToast(
        err instanceof Error ? err.message : '加载会话失败',
        'error',
      );
    }
  },

  loadProjectContext: async (projectId) => {
    try {
      const [artRes, filesRes] = await Promise.all([
        api.getProjectArtifacts(projectId),
        api.getProjectFiles(projectId),
      ]);
      set((s) => ({
        artifactsByProject: {
          ...s.artifactsByProject,
          [projectId]: artRes.artifacts,
        },
        filesByProject: {
          ...s.filesByProject,
          [projectId]: filesRes.tree,
        },
      }));
    } catch {
      // ignore
    }
  },

  addQuotedArtifact: (chatId, artifact) => {
    set((s) => {
      const existing = s.quotedArtifactsByChat[chatId] || [];
      if (existing.some((a) => a.id === artifact.id)) return s;
      return {
        quotedArtifactsByChat: {
          ...s.quotedArtifactsByChat,
          [chatId]: [...existing, artifact],
        },
      };
    });
  },

  removeQuotedArtifact: (chatId, artifactId) => {
    set((s) => ({
      quotedArtifactsByChat: {
        ...s.quotedArtifactsByChat,
        [chatId]: (s.quotedArtifactsByChat[chatId] || []).filter(
          (a) => a.id !== artifactId,
        ),
      },
    }));
  },

  clearQuotedArtifacts: (chatId) => {
    set((s) => ({
      quotedArtifactsByChat: {
        ...s.quotedArtifactsByChat,
        [chatId]: [],
      },
    }));
  },

  enqueueChatMessage: (chatId, payload) => {
    const item: QueuedChatMessage = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      chatId,
      content: payload.content,
      mentionedAgentIds: payload.mentionedAgentIds,
      quotedArtifactIds: payload.quotedArtifactIds,
      dispatchMode: payload.dispatchMode,
      createdAt: Date.now(),
    };
    set((s) => ({
      queuedMessagesByChat: {
        ...s.queuedMessagesByChat,
        [chatId]: [...(s.queuedMessagesByChat[chatId] || []), item],
      },
    }));
  },

  removeQueuedMessage: (chatId, queueId) => {
    set((s) => ({
      queuedMessagesByChat: {
        ...s.queuedMessagesByChat,
        [chatId]: (s.queuedMessagesByChat[chatId] || []).filter(
          (q) => q.id !== queueId,
        ),
      },
    }));
  },

  sendQueuedMessageNow: async (chatId, queueId) => {
    const queue = get().queuedMessagesByChat[chatId] || [];
    const target = queue.find((q) => q.id === queueId);
    if (!target) return;

    const existingTimer = queueFlushTimers.get(chatId);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      queueFlushTimers.delete(chatId);
    }

    get().removeQueuedMessage(chatId, queueId);
    const hasRunning = (get().runningRunsByChat[chatId] || []).length > 0;
    if (hasRunning) {
      manuallyAbortedChats.add(chatId);
      set((s) => ({
        runningRunsByChat: { ...s.runningRunsByChat, [chatId]: [] },
      }));
      try {
        await api.abortChatRuns(chatId);
      } catch {
        // continue sending even if run already finished
      }
    }

    try {
      manuallyAbortedChats.delete(chatId);
      await api.sendMessage(chatId, {
        content: target.content,
        mentionedAgentIds: target.mentionedAgentIds,
        quotedArtifactIds: target.quotedArtifactIds,
        dispatchMode: target.dispatchMode,
      });
    } catch (err) {
      get().pushToast(
        err instanceof Error ? err.message : '立即发送失败',
        'error',
      );
    }
  },

  abortChat: async (chatId) => {
    const existingTimer = queueFlushTimers.get(chatId);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      queueFlushTimers.delete(chatId);
    }
    manuallyAbortedChats.add(chatId);
    set((s) => ({
      runningRunsByChat: { ...s.runningRunsByChat, [chatId]: [] },
    }));
    try {
      await api.abortChatRuns(chatId);
      get().pushToast('已停止当前会话生成', 'info');
    } catch (err) {
      get().pushToast(
        err instanceof Error ? err.message : '停止生成失败',
        'error',
      );
    }
  },

  setDiscoveryModalOpen: (open) => {
    set({ discoveryModalOpen: open });
    if (open && get().discoveredSoftware.length === 0) {
      void get().scanLocalAi();
    }
  },

  scanLocalAi: async () => {
    set({ discoveryScanning: true });
    try {
      const res = await api.discoverLocalAi();
      set({ discoveredSoftware: res.items });
    } catch (err) {
      get().pushToast(
        err instanceof Error ? err.message : '扫描本机 AI 失败',
        'error',
      );
    } finally {
      set({ discoveryScanning: false });
    }
  },

  loadProviderModels: async (providerType, force = false) => {
    if (!force && get().modelsByProvider[providerType]?.length) {
      return;
    }
    set({ loadingModelsFor: providerType });
    try {
      const res = await api.listProviderModels(providerType);
      set((s) => ({
        modelsByProvider: {
          ...s.modelsByProvider,
          [providerType]: res.models,
        },
      }));
    } catch {
      // keep existing fallback
    } finally {
      set((s) => ({
        loadingModelsFor:
          s.loadingModelsFor === providerType ? null : s.loadingModelsFor,
      }));
    }
  },

  startCreateContactFromSoftware: (item) => {
    set({
      pendingContactDraft: item,
      discoveryModalOpen: false,
      activeNav: 'contacts',
    });
  },

  startCreateManualApiContact: (preset) => {
    const drafts: Record<
      'openai_compat' | 'doubao_ark' | 'gemini_sdk' | 'deepseek_api',
      DiscoveredSoftware
    > = {
      doubao_ark: {
        id: 'manual_doubao_ark',
        name: '豆包 (火山方舟 API)',
        avatar: '豆',
        category: 'installable_cli',
        providerType: 'openai_compat',
        authMode: 'api_key',
        providerPreset: 'doubao_ark',
        installed: false,
        ready: false,
        baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
        defaultKind: 'chat',
        defaultModelId: 'doubao-1.5-pro-32k',
        availableModels: [
          { id: 'doubao-1.5-pro-32k', name: 'Doubao 1.5 Pro 32K' },
          { id: 'doubao-1.5-thinking-pro', name: 'Doubao 1.5 Thinking Pro' },
          { id: 'doubao-seed-code', name: 'Doubao Seed Code' },
        ],
        defaultPermissionTier: 'read_only',
        defaultSystemPrompt: '你是基于火山方舟 API 的豆包智能助手。',
        statusMessage: '使用火山方舟 OpenAI 兼容接口全自动流式对话',
      },
      deepseek_api: {
        id: 'manual_deepseek_api',
        name: 'DeepSeek 官方 API',
        avatar: 'DS',
        category: 'installable_cli',
        providerType: 'openai_compat',
        authMode: 'api_key',
        providerPreset: 'deepseek_api',
        installed: false,
        ready: false,
        baseURL: 'https://api.deepseek.com/v1',
        defaultKind: 'chat',
        defaultModelId: 'deepseek-chat',
        availableModels: [
          { id: 'deepseek-chat', name: 'DeepSeek Chat' },
          { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner (R1)' },
        ],
        defaultPermissionTier: 'read_only',
        defaultSystemPrompt: '你是 DeepSeek AI 助手，擅长推理与编程解答。',
        statusMessage: '使用 DeepSeek 官方 API Key 接口',
      },
      openai_compat: {
        id: 'manual_openai_compat',
        name: 'OpenAI 兼容接口',
        avatar: 'OA',
        category: 'installable_cli',
        providerType: 'openai_compat',
        authMode: 'api_key',
        providerPreset: 'custom',
        installed: false,
        ready: false,
        baseURL: 'https://api.openai.com/v1',
        defaultKind: 'chat',
        defaultModelId: 'gpt-4o-mini',
        availableModels: [
          { id: 'gpt-4o-mini', name: 'GPT-4o Mini' },
          { id: 'gpt-4o', name: 'GPT-4o' },
        ],
        defaultPermissionTier: 'read_only',
        defaultSystemPrompt: '你是通用 OpenAI 兼容助手。',
        statusMessage: '兼容 GPT / Qwen / 各类中转站 API',
      },
      gemini_sdk: {
        id: 'manual_gemini_sdk',
        name: 'Gemini (官方 SDK)',
        avatar: 'GM',
        category: 'installable_cli',
        providerType: 'gemini',
        authMode: 'api_key',
        installed: false,
        ready: false,
        defaultKind: 'chat',
        defaultModelId: 'gemini-2.5-flash',
        availableModels: [
          { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
          { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
        ],
        defaultPermissionTier: 'read_only',
        defaultSystemPrompt: '你是 Gemini 技术顾问。',
        statusMessage: '使用 Google @google/genai SDK + API Key',
      },
    };
    set({
      pendingContactDraft: drafts[preset],
      discoveryModalOpen: false,
      activeNav: 'contacts',
    });
  },

  clearPendingContactDraft: () => {
    set({ pendingContactDraft: null });
  },

  loadDesktopPreferences: async () => {
    if (window.weagentDesktop?.getDesktopPreferences) {
      try {
        const res = await window.weagentDesktop.getDesktopPreferences();
        set({
          desktopPrefs: res.preferences,
          desktopShortcutRegistered: res.shortcutRegistered,
          desktopShortcutError: res.shortcutError,
        });
      } catch {
        // ignore IPC failure
      }
      return;
    }
    set({
      desktopPrefs: loadWebNotificationPrefs(),
      desktopShortcutRegistered: false,
      desktopShortcutError: null,
    });
  },

  updateDesktopPreferences: async (patch) => {
    if (window.weagentDesktop?.updateDesktopPreferences) {
      const res = await window.weagentDesktop.updateDesktopPreferences(patch);
      set({
        desktopPrefs: res.preferences,
        desktopShortcutRegistered: res.shortcutRegistered,
        desktopShortcutError: res.shortcutError,
      });
      return;
    }
    const next = saveWebNotificationPrefs(patch);
    set({ desktopPrefs: next });
  },

  markActiveChatReadIfFocused: async () => {
    if (!isDocumentActive()) return;
    const state = get();
    if (state.activeNav !== 'chats' || !state.activeChatId) return;
    const activeChat = state.chats.find((c) => c.id === state.activeChatId);
    if (!activeChat || activeChat.unreadCount <= 0) return;

    try {
      const { chat } = await api.markChatRead(activeChat.id);
      set((s) => ({
        chats: s.chats.map((c) => (c.id === chat.id ? chat : c)),
      }));
      syncDesktopStatus(get());
    } catch {
      // ignore
    }
  },

  navigateToChatMessage: async (chatId, messageId) => {
    await get().selectChat(chatId);
    if (messageId) {
      if (highlightTimerId !== null) {
        window.clearTimeout(highlightTimerId);
      }
      set({ highlightedMessageId: messageId });
      highlightTimerId = window.setTimeout(() => {
        highlightTimerId = null;
        if (get().highlightedMessageId === messageId) {
          set({ highlightedMessageId: null });
        }
      }, 3500);
    }
  },

  reconcileExpiredApprovals: () => {
    const now = Date.now();
    let anyChanged = false;

    set((s) => {
      const nextMessagesByChat = { ...s.messagesByChat };
      const nextPending = { ...s.pendingApprovalsByChat };

      for (const [chatId, list] of Object.entries(s.messagesByChat)) {
        let chatChanged = false;
        const nextList = list.map((msg) => {
          let msgChanged = false;
          const nextBlocks = msg.blocks.map((b) => {
            if (b.type === 'approval_card' && b.status === 'pending') {
              const expired =
                typeof b.expiresAt === 'number' && b.expiresAt <= now;
              if (msg.status !== 'streaming' || expired) {
                msgChanged = true;
                return { ...b, status: 'aborted' as const, resolvedAt: now };
              }
            }
            if (
              b.type === 'external_handoff_card' &&
              b.status === 'waiting_reply' &&
              msg.status !== 'streaming'
            ) {
              msgChanged = true;
              return { ...b, status: 'cancelled' as const, resolvedAt: now };
            }
            return b;
          });
          if (msgChanged) {
            chatChanged = true;
            return { ...msg, blocks: nextBlocks };
          }
          return msg;
        });

        if (chatChanged) {
          anyChanged = true;
          nextMessagesByChat[chatId] = nextList;
        }

        const remaining = extractPendingApprovalIds(nextList, now);
        const prevLen = (nextPending[chatId] || []).length;
        if (remaining.length !== prevLen) {
          anyChanged = true;
        }
        if (remaining.length > 0) {
          nextPending[chatId] = remaining;
        } else if (nextPending[chatId]) {
          delete nextPending[chatId];
          anyChanged = true;
        }
      }

      if (!anyChanged) return s;
      return {
        messagesByChat: nextMessagesByChat,
        pendingApprovalsByChat: nextPending,
      };
    });

    if (anyChanged) {
      syncDesktopStatus(get());
    }
  },

  setChatDraft: (chatId, draft) => {
    set((s) => {
      const next = { ...s.draftsByChat };
      if (!draft || !draft.text.trim()) {
        if (!next[chatId]) return s;
        delete next[chatId];
      } else {
        next[chatId] = draft;
      }
      saveAllChatDrafts(next);
      return { draftsByChat: next };
    });
  },

  clearChatDraft: (chatId) => {
    set((s) => {
      if (!s.draftsByChat[chatId]) return s;
      const next = { ...s.draftsByChat };
      delete next[chatId];
      saveAllChatDrafts(next);
      return { draftsByChat: next };
    });
  },

  handleWsEvent: (event) => {
    if (event.type === 'hello' || event.type === 'pong') return;

    if (event.type === 'chat_updated') {
      set((s) => {
        const exists = s.chats.some((c) => c.id === event.chat.id);
        let nextChats = exists
          ? s.chats.map((c) => (c.id === event.chat.id ? event.chat : c))
          : [event.chat, ...s.chats];

        // Only auto-clear unread when user is actively viewing this chat in a focused window
        if (
          s.activeChatId === event.chat.id &&
          s.activeNav === 'chats' &&
          isDocumentActive() &&
          event.chat.unreadCount > 0
        ) {
          nextChats = nextChats.map((c) =>
            c.id === event.chat.id ? { ...c, unreadCount: 0 } : c,
          );
          void api.markChatRead(event.chat.id).catch(() => {});
        }

        nextChats.sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return b.updatedAt - a.updatedAt;
        });
        return { chats: nextChats };
      });
      syncDesktopStatus(get());
      return;
    }

    if (event.type === 'cli_auth_updated') {
      set({
        cliAuthStatuses: event.items,
        cliAuthChecking: event.checking,
        cliAuthCheckedAt: event.checkedAt || null,
      });
      return;
    }

    if (event.type === 'member_status_changed') {
      set((s) => ({
        memberStates: {
          ...s.memberStates,
          [`${event.chatId}:${event.agentProfileId}`]: event.state,
        },
      }));
      return;
    }

    if (event.type === 'artifact_created') {
      if (event.projectId) {
        set((s) => {
          const prev = s.artifactsByProject[event.projectId!] || [];
          if (prev.some((a) => a.id === event.artifact.id)) return s;
          return {
            artifactsByProject: {
              ...s.artifactsByProject,
              [event.projectId!]: [event.artifact, ...prev],
            },
          };
        });
      }
      return;
    }

    if (event.type === 'message_created') {
      set((s) => {
        const prev = s.messagesByChat[event.chatId] || [];
        if (prev.some((m) => m.id === event.message.id)) return s;
        return {
          messagesByChat: {
            ...s.messagesByChat,
            [event.chatId]: [...prev, event.message],
          },
        };
      });
      return;
    }

    if (event.type === 'run_started') {
      manuallyAbortedChats.delete(event.chatId);
      const pendingTimer = queueFlushTimers.get(event.chatId);
      if (pendingTimer !== undefined) {
        window.clearTimeout(pendingTimer);
        queueFlushTimers.delete(event.chatId);
      }
      set((s) => {
        const prev = s.runningRunsByChat[event.chatId] || [];
        if (prev.includes(event.runId)) return s;
        return {
          runningRunsByChat: {
            ...s.runningRunsByChat,
            [event.chatId]: [...prev, event.runId],
          },
        };
      });
      syncDesktopStatus(get());
      return;
    }

    const updateMessage = (
      chatId: string,
      messageId: string,
      updater: (msg: Message) => Message,
    ) => {
      set((s) => {
        const list = s.messagesByChat[chatId];
        if (!list) return s;
        return {
          messagesByChat: {
            ...s.messagesByChat,
            [chatId]: list.map((m) => (m.id === messageId ? updater(m) : m)),
          },
        };
      });
    };

    if (event.type === 'text_delta' || event.type === 'thinking_delta') {
      const kind = event.type === 'text_delta' ? 'text' : 'thinking';
      updateMessage(event.chatId, event.messageId, (msg) => {
        const nextBlocks = [...msg.blocks];
        const last = nextBlocks[nextBlocks.length - 1];
        if (last && last.type === kind) {
          nextBlocks[nextBlocks.length - 1] = {
            ...last,
            text: last.text + event.delta,
          };
        } else {
          nextBlocks.push({ type: kind, text: event.delta });
        }
        return { ...msg, blocks: nextBlocks };
      });
      return;
    }

    if (event.type === 'tool_call_start') {
      updateMessage(event.chatId, event.messageId, (msg) => ({
        ...msg,
        blocks: [...msg.blocks, event.toolCall],
      }));
      return;
    }

    if (event.type === 'tool_call_update' || event.type === 'tool_call_end') {
      updateMessage(event.chatId, event.messageId, (msg) => ({
        ...msg,
        blocks: msg.blocks.map((b): MessageBlock => {
          if (b.type === 'tool_call' && b.toolCallId === event.toolCallId) {
            const updated: ToolCallBlock = {
              ...b,
              status: event.status,
              title:
                event.type === 'tool_call_update' && event.title
                  ? event.title
                  : b.title,
              output: event.output !== undefined ? event.output : b.output,
              locations: event.locations ?? b.locations,
            };
            return updated;
          }
          return b;
        }),
      }));
      return;
    }

    const notifyIfNeeded = (
      chatId: string,
      agentProfileId: string,
      targetEvent: UnifiedEvent,
    ) => {
      const state = get();
      const chatObj = state.chats.find((c) => c.id === chatId);
      const agentObj = state.agents.find((a) => a.id === agentProfileId);
      const payload = evaluateNotificationForEvent(targetEvent, {
        prefs: state.desktopPrefs,
        windowFocused: isDocumentActive(),
        activeNav: state.activeNav,
        activeChatId: state.activeChatId,
        chatTitle: chatObj?.title,
        agentName: agentObj?.name,
      });
      if (payload) {
        void dispatchDesktopNotification(payload, (clicked) => {
          if (clicked.chatId) {
            void get().navigateToChatMessage(clicked.chatId, clicked.messageId);
          }
        });
      }
    };

    if (event.type === 'approval_required') {
      updateMessage(event.chatId, event.messageId, (msg) => ({
        ...msg,
        blocks: [...msg.blocks, event.approval],
      }));
      set((s) => ({
        pendingApprovalsByChat: addPendingId(
          s.pendingApprovalsByChat,
          event.chatId,
          event.approval.approvalId,
        ),
      }));
      syncDesktopStatus(get());
      notifyIfNeeded(event.chatId, event.agentProfileId, event);
      return;
    }

    if (event.type === 'approval_resolved') {
      updateMessage(event.chatId, event.messageId, (msg) => ({
        ...msg,
        blocks: msg.blocks.map((b) =>
          b.type === 'approval_card' && b.approvalId === event.approvalId
            ? { ...b, status: event.status, resolvedAt: Date.now() }
            : b,
        ),
      }));
      set((s) => ({
        pendingApprovalsByChat: removePendingId(
          s.pendingApprovalsByChat,
          event.chatId,
          event.approvalId,
        ),
      }));
      syncDesktopStatus(get());
      return;
    }

    if (event.type === 'external_handoff_required') {
      updateMessage(event.chatId, event.messageId, (msg) => ({
        ...msg,
        blocks: [...msg.blocks, event.handoff],
      }));
      set((s) => ({
        pendingApprovalsByChat: addPendingId(
          s.pendingApprovalsByChat,
          event.chatId,
          event.handoff.handoffId,
        ),
      }));
      syncDesktopStatus(get());
      notifyIfNeeded(event.chatId, event.agentProfileId, event);
      return;
    }

    if (event.type === 'external_handoff_resolved') {
      updateMessage(event.chatId, event.messageId, (msg) => ({
        ...msg,
        blocks: msg.blocks.map((b) =>
          b.type === 'external_handoff_card' && b.handoffId === event.handoffId
            ? { ...b, status: event.status, resolvedAt: Date.now() }
            : b,
        ),
      }));
      set((s) => ({
        pendingApprovalsByChat: removePendingId(
          s.pendingApprovalsByChat,
          event.chatId,
          event.handoffId,
        ),
      }));
      syncDesktopStatus(get());
      return;
    }

    if (event.type === 'handoff_created') {
      updateMessage(event.chatId, event.messageId, (msg) => {
        const exists = msg.blocks.some(
          (b) => b.type === 'handoff_card' && b.handoffId === event.handoff.handoffId,
        );
        return {
          ...msg,
          blocks: exists
            ? msg.blocks.map((b) =>
                b.type === 'handoff_card' && b.handoffId === event.handoff.handoffId
                  ? event.handoff
                  : b,
              )
            : [...msg.blocks, event.handoff],
        };
      });
      if (event.handoff.status === 'pending_approval') {
        set((s) => ({
          pendingApprovalsByChat: addPendingId(
            s.pendingApprovalsByChat,
            event.chatId,
            event.handoff.handoffId,
          ),
        }));
        syncDesktopStatus(get());
        notifyIfNeeded(event.chatId, event.agentProfileId, event);
      }
      return;
    }

    if (event.type === 'handoff_resolved') {
      updateMessage(event.chatId, event.messageId, (msg) => ({
        ...msg,
        blocks: msg.blocks.map((b) =>
          b.type === 'handoff_card' && b.handoffId === event.handoffId
            ? {
                ...b,
                status: event.status,
                ...(event.nextPrompt !== undefined
                  ? { nextPrompt: event.nextPrompt }
                  : {}),
                ...(event.status !== 'running' && event.status !== 'pending_approval'
                  ? { resolvedAt: Date.now() }
                  : {}),
              }
            : b,
        ),
      }));
      if (event.status !== 'pending_approval') {
        set((s) => ({
          pendingApprovalsByChat: removePendingId(
            s.pendingApprovalsByChat,
            event.chatId,
            event.handoffId,
          ),
        }));
        syncDesktopStatus(get());
      }
      return;
    }

    if (
      event.type === 'message_completed' ||
      event.type === 'run_error' ||
      event.type === 'run_aborted'
    ) {
      set((s) => {
        const nextRuns = (s.runningRunsByChat[event.chatId] || []).filter(
          (id) => id !== event.runId,
        );
        const list = s.messagesByChat[event.chatId] || [];
        let nextList = list;

        if (event.type === 'message_completed') {
          nextList = list.map((m) =>
            m.id === event.message.id ? event.message : m,
          );
        } else if (event.type === 'run_aborted') {
          nextList = list.map((m) =>
            m.id === event.messageId ? { ...m, status: 'aborted' } : m,
          );
        } else if (event.type === 'run_error') {
          nextList = list.map((m) =>
            m.id === event.messageId
              ? {
                  ...m,
                  status: 'error',
                  blocks: [
                    ...m.blocks,
                    { type: 'text', text: `\n\n[执行出错] ${event.error}` },
                  ],
                }
              : m,
          );
        }

        const nextPending = { ...s.pendingApprovalsByChat };
        if (list.length > 0) {
          const remainingIds = extractPendingApprovalIds(nextList);
          if (remainingIds.length > 0) {
            nextPending[event.chatId] = remainingIds;
          } else {
            delete nextPending[event.chatId];
          }
        } else if (event.type === 'run_aborted') {
          delete nextPending[event.chatId];
        }

        return {
          runningRunsByChat: {
            ...s.runningRunsByChat,
            [event.chatId]: nextRuns,
          },
          messagesByChat: {
            ...s.messagesByChat,
            [event.chatId]: nextList,
          },
          pendingApprovalsByChat: nextPending,
        };
      });

      syncDesktopStatus(get());
      if (event.type === 'message_completed' || event.type === 'run_error') {
        notifyIfNeeded(event.chatId, event.agentProfileId, event);
      }

      const activeChat = get().chats.find((c) => c.id === event.chatId);
      if (activeChat?.projectId) {
        void get().loadProjectContext(activeChat.projectId);
      }

      if (event.type === 'run_aborted') {
        manuallyAbortedChats.add(event.chatId);
        return;
      }

      const remainingRuns = get().runningRunsByChat[event.chatId] || [];
      const queuedForChat = get().queuedMessagesByChat[event.chatId] || [];
      if (
        remainingRuns.length === 0 &&
        queuedForChat.length > 0 &&
        !manuallyAbortedChats.has(event.chatId)
      ) {
        const prevTimer = queueFlushTimers.get(event.chatId);
        if (prevTimer !== undefined) {
          window.clearTimeout(prevTimer);
        }
        const timerId = window.setTimeout(() => {
          queueFlushTimers.delete(event.chatId);
          const state = get();
          if (manuallyAbortedChats.has(event.chatId)) return;
          if ((state.runningRunsByChat[event.chatId] || []).length > 0) return;
          if (hasPendingHandoffCard(state.messagesByChat[event.chatId])) return;
          const nextItem = (state.queuedMessagesByChat[event.chatId] || [])[0];
          if (!nextItem) return;

          state.removeQueuedMessage(event.chatId, nextItem.id);
          void api
            .sendMessage(event.chatId, {
              content: nextItem.content,
              mentionedAgentIds: nextItem.mentionedAgentIds,
              quotedArtifactIds: nextItem.quotedArtifactIds,
              dispatchMode: nextItem.dispatchMode,
            })
            .catch((err) => {
              get().pushToast(
                err instanceof Error ? err.message : '排队消息发送失败',
                'error',
              );
            });
        }, 250);
        queueFlushTimers.set(event.chatId, timerId);
      }
    }
  },
}));
