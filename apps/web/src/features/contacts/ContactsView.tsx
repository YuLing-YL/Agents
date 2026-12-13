import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Check,
  KeyRound,
  MessageSquare,
  MonitorSmartphone,
  Plus,
  Puzzle,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  PERMISSION_TIER_LABELS,
  REASONING_EFFORT_LABELS,
  reconcileEffortForModel,
  splitModelAndEffort,
  type AgentConfig,
  type AgentKind,
  type AgentProfile,
  type DiscoveredSoftware,
  type PermissionTier,
  type ProviderModelOption,
  type ProviderType,
  type ReasoningEffort,
} from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

const PROVIDER_LABELS: Record<ProviderType, string> = {
  antigravity: 'Antigravity CLI（免 API Key）',
  workbuddy: 'WorkBuddy CLI（免 API Key）',
  deepseek_harness: 'DeepSeek Harness CLI（dsh 免 API Key）',
  doubao_cli: '豆包官方 CLI（doubao 免 API Key）',
  codex: 'Codex CLI（订阅免 API Key）',
  claude: 'Claude Code CLI（订阅免 API Key）',
  gemini: 'Gemini（支持 CLI 免密 或 SDK API Key）',
  openai_compat: 'OpenAI 兼容（LM Studio / Ollama / 火山方舟 / DeepSeek）',
  desktop_bridge: '本机桌面客户端桥接（豆包 / ChatGPT / Gemini 免 API Key）',
};

const DEFAULT_MODELS_BY_PROVIDER: Record<ProviderType, string> = {
  antigravity: 'gemini-4-neon',
  workbuddy: 'auto',
  deepseek_harness: 'deepseek-flash',
  doubao_cli: 'doubao-seed-code',
  codex: 'gpt-5-codex',
  claude: 'claude-sonnet-4-5',
  gemini: 'gemini-2.5-flash',
  openai_compat: 'gpt-4o-mini',
  desktop_bridge: 'doubao-desktop-work',
};

export function ContactsView() {
  const {
    agents,
    plugins,
    agentBindingsByAgent,
    discoveredSoftware,
    discoveryScanning,
    modelsByProvider,
    loadingModelsFor,
    pendingContactDraft,
    clearPendingContactDraft,
    setDiscoveryModalOpen,
    scanLocalAi,
    loadProviderModels,
    refreshAgents,
    refreshChats,
    loadAgentBindings,
    selectChat,
    pushToast,
  } = useAppStore();

  const [selectedId, setSelectedId] = useState<string | null>(
    agents[0]?.id || null,
  );
  const [creating, setCreating] = useState(false);
  const [pickedSoftwareId, setPickedSoftwareId] = useState<string | null>(null);
  const [draftModels, setDraftModels] = useState<ProviderModelOption[]>([]);
  const [customModelMode, setCustomModelMode] = useState(false);

  const selected = agents.find((a) => a.id === selectedId) || null;

  // Form state
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState('AG');
  const [kind, setKind] = useState<AgentKind>('agent');
  const [providerType, setProviderType] = useState<ProviderType>('antigravity');
  const [authMode, setAuthMode] = useState<AgentConfig['authMode']>('cli');
  const [modelId, setModelId] = useState('gemini-4-neon');
  const [reasoningEffort, setReasoningEffort] =
    useState<ReasoningEffort>('default');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [permissionTier, setPermissionTier] =
    useState<PermissionTier>('ask_high_risk');
  const [handoffRequiresApproval, setHandoffRequiresApproval] = useState(false);
  const [cliPath, setCliPath] = useState('');
  const [dshProfile, setDshProfile] = useState('headless');
  const [dshPatchPath, setDshPatchPath] = useState('');
  const [appName, setAppName] = useState('');
  const [appPath, setAppPath] = useState('');
  const [providerPreset, setProviderPreset] =
    useState<AgentConfig['providerPreset']>(undefined);
  const [baseURL, setBaseURL] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [boundPluginIds, setBoundPluginIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  // Ready installed local software: strictly 100% silent background CLI / local server (zero popups)
  const installedReadySoftware = useMemo(() => {
    return discoveredSoftware.filter(
      (i) => i.category === 'ready_cli' && i.ready,
    );
  }, [discoveredSoftware]);

  const applySoftwareToForm = (item: DiscoveredSoftware) => {
    setPickedSoftwareId(item.id);
    setName(item.name);
    setAvatar(item.avatar);
    setKind(item.defaultKind);
    setProviderType(item.providerType);
    setAuthMode(item.authMode);
    setModelId(item.defaultModelId);
    setReasoningEffort(
      item.defaultReasoningEffort ||
        item.availableModels?.find((m) => m.id === item.defaultModelId)
          ?.defaultEffort ||
        'default',
    );
    setDraftModels(item.availableModels || []);
    setCustomModelMode(false);
    setSystemPrompt(item.defaultSystemPrompt);
    setPermissionTier(item.defaultPermissionTier);
    setHandoffRequiresApproval(false);
    setCliPath(item.binaryPath || '');
    setDshProfile('headless');
    setDshPatchPath('');
    setAppName(item.appName || '');
    setAppPath(item.appPath || '');
    setProviderPreset(item.providerPreset);
    setBaseURL(item.baseURL || '');
    setApiKey('');
    setBoundPluginIds([]);
    void loadProviderModels(item.providerType);
  };

  // Consume external draft (from "+ 添加更多引擎 / API" modal)
  useEffect(() => {
    if (!pendingContactDraft) return;
    setCreating(true);
    setSelectedId(null);
    applySoftwareToForm(pendingContactDraft);
    clearPendingContactDraft();
  }, [pendingContactDraft, clearPendingContactDraft]);

  // Populate editor when selecting existing contact
  useEffect(() => {
    if (creating) return;
    if (!selected && agents[0]) {
      setSelectedId(agents[0].id);
      return;
    }
    if (selected) {
      setPickedSoftwareId(null);
      setDraftModels([]);
      setName(selected.name);
      setAvatar(selected.avatar);
      setKind(selected.kind);
      setProviderType(selected.providerType);
      setAuthMode(
        selected.config.authMode || defaultAuthForProvider(selected.providerType),
      );
      const cached = modelsByProvider[selected.providerType] || [];
      const split = splitModelAndEffort(
        selected.modelId,
        selected.config.reasoningEffort,
        cached,
      );
      setModelId(split.baseModelId);
      setReasoningEffort(split.effort);
      setCustomModelMode(false);
      setSystemPrompt(selected.systemPrompt);
      setPermissionTier(selected.permissionTier);
      setHandoffRequiresApproval(selected.handoffRequiresApproval);
      setCliPath(selected.config.cliPath || '');
      setDshProfile(selected.config.dshProfile || 'headless');
      setDshPatchPath(selected.config.dshPatchPath || '');
      setAppName(selected.config.appName || '');
      setAppPath(selected.config.appPath || '');
      setProviderPreset(selected.config.providerPreset);
      setBaseURL(selected.config.baseURL || '');
      setApiKey('');
      void loadAgentBindings(selected.id);
      void loadProviderModels(selected.providerType);
    }
  }, [selected?.id, creating]);

  useEffect(() => {
    if (creating || !selected) return;
    const bindings = agentBindingsByAgent[selected.id] || [];
    setBoundPluginIds(
      bindings.filter((b) => b.enabled).map((b) => b.pluginId),
    );
  }, [selected?.id, agentBindingsByAgent, creating]);

  // Merged model list for current providerType
  const modelOptions = useMemo(() => {
    const map = new Map<string, ProviderModelOption>();
    for (const m of draftModels) {
      map.set(m.id, m);
    }
    for (const m of modelsByProvider[providerType] || []) {
      if (
        pickedSoftwareId === 'gemini_agy' &&
        !m.id.toLowerCase().includes('gemini')
      ) {
        continue;
      }
      if (!map.has(m.id)) map.set(m.id, m);
    }
    return Array.from(map.values());
  }, [draftModels, modelsByProvider, providerType, pickedSoftwareId]);

  const modelInList = modelOptions.some((m) => m.id === modelId);
  const selectedModelOption = modelOptions.find((m) => m.id === modelId);
  const supportedEfforts = selectedModelOption?.supportedEfforts || [];

  // Normalize legacy suffixed modelIds (e.g. gemini-4-neon-high) once provider models load
  useEffect(() => {
    if (modelOptions.length === 0) return;
    const split = splitModelAndEffort(
      modelId,
      reasoningEffort === 'default' ? undefined : reasoningEffort,
      modelOptions,
    );
    if (split.matchedModel && split.baseModelId !== modelId) {
      setModelId(split.baseModelId);
      setReasoningEffort(split.effort);
    }
  }, [modelOptions]);

  const startCreate = async () => {
    setCreating(true);
    setSelectedId(null);
    setApiKey('');
    setBoundPluginIds([]);
    if (discoveredSoftware.length === 0) {
      await scanLocalAi();
    }
    const readyList = useAppStore
      .getState()
      .discoveredSoftware.filter((i) => i.category === 'ready_cli' && i.ready);
    const preferred = readyList[0];
    if (preferred) {
      applySoftwareToForm(preferred);
    } else {
      setPickedSoftwareId(null);
      setDraftModels([]);
      setName('');
      setAvatar('新');
      setKind('agent');
      setProviderType('antigravity');
      setAuthMode('cli');
      setModelId('gemini-4-neon');
      setReasoningEffort('high');
      setSystemPrompt('');
      setPermissionTier('ask_high_risk');
      setHandoffRequiresApproval(false);
      setCliPath('');
      setDshProfile('headless');
      setDshPatchPath('');
      setAppName('');
      setAppPath('');
      setProviderPreset(undefined);
      setBaseURL('');
      void loadProviderModels('antigravity');
    }
  };

  const handleProviderChange = (p: ProviderType) => {
    setProviderType(p);
    setDraftModels([]);
    const nextModelId = DEFAULT_MODELS_BY_PROVIDER[p];
    setModelId(nextModelId);
    const list = modelsByProvider[p] || [];
    const matched = list.find((m) => m.id === nextModelId);
    setReasoningEffort(matched?.defaultEffort || 'default');
    setCustomModelMode(false);
    setAuthMode(defaultAuthForProvider(p));
    setKind(
      p === 'gemini' || p === 'openai_compat' || p === 'desktop_bridge'
        ? 'chat'
        : 'agent',
    );
    void loadProviderModels(p);
  };

  const handleSwitchDoubaoToArkApi = () => {
    setPickedSoftwareId(null);
    setProviderType('openai_compat');
    setAuthMode('api_key');
    setProviderPreset('doubao_ark');
    setKind('chat');
    setBaseURL('https://ark.cn-beijing.volces.com/api/v3');
    setDraftModels([
      { id: 'doubao-1.5-pro-32k', name: 'Doubao 1.5 Pro 32K' },
      { id: 'doubao-seed-code', name: 'Doubao Seed Code' },
      { id: 'doubao-1.5-thinking-pro', name: 'Doubao 1.5 Thinking Pro' },
    ]);
    setModelId('doubao-1.5-pro-32k');
    setReasoningEffort('default');
    setCustomModelMode(false);
    if (name.includes('桌面端桥接')) {
      setName(name.replace(' (桌面端桥接)', ' (火山方舟 API)'));
    }
    pushToast(
      '已切换为火山方舟 OpenAI 兼容配置，填入 Ark API Key 后保存即可',
      'info',
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      pushToast('请填写联系人名称', 'error');
      return;
    }
    setSaving(true);
    try {
      const configPayload = {
        authMode,
        cliPath: cliPath.trim() || undefined,
        baseURL: baseURL.trim() || undefined,
        appName: appName.trim() || undefined,
        appPath: appPath.trim() || undefined,
        dshProfile:
          providerType === 'deepseek_harness'
            ? dshProfile.trim() || 'headless'
            : undefined,
        dshPatchPath:
          providerType === 'deepseek_harness'
            ? dshPatchPath.trim() || undefined
            : undefined,
        providerPreset,
        reasoningEffort,
        apiKey: apiKey.trim() || undefined,
      };

      let saved: AgentProfile;
      if (creating) {
        const res = await api.createAgent({
          name: name.trim(),
          avatar: avatar.trim() || undefined,
          kind,
          providerType,
          modelId: modelId.trim() || DEFAULT_MODELS_BY_PROVIDER[providerType],
          systemPrompt,
          permissionTier,
          handoffRequiresApproval,
          config: configPayload,
        });
        saved = res.agent;
      } else if (selected) {
        const res = await api.updateAgent(selected.id, {
          name: name.trim(),
          avatar: avatar.trim() || undefined,
          kind,
          providerType,
          modelId: modelId.trim(),
          systemPrompt,
          permissionTier,
          handoffRequiresApproval,
          config: configPayload,
        });
        saved = res.agent;
      } else {
        return;
      }

      await api.setAgentPlugins(saved.id, {
        bindings: boundPluginIds.map((pid) => ({
          pluginId: pid,
          enabled: true,
          trustPolicy: 'inherit',
        })),
      });

      await refreshAgents();
      await loadAgentBindings(saved.id);
      setCreating(false);
      setSelectedId(saved.id);
      setApiKey('');
      pushToast('联系人实例与插件配置已保存', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleStartChat = async (agent: AgentProfile) => {
    const { chat } = await api.createChat({
      type: 'direct',
      title: agent.name,
      memberAgentIds: [agent.id],
    });
    await refreshChats();
    await selectChat(chat.id);
  };

  const handleDelete = async (id: string) => {
    await api.deleteAgent(id);
    await refreshAgents();
    await refreshChats();
    setSelectedId(null);
    pushToast('已删除联系人实例', 'info');
  };

  const togglePlugin = (pid: string) => {
    setBoundPluginIds((prev) =>
      prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid],
    );
  };

  const isZeroKeyCli =
    providerType === 'antigravity' ||
    providerType === 'workbuddy' ||
    providerType === 'deepseek_harness' ||
    providerType === 'doubao_cli' ||
    providerType === 'codex' ||
    providerType === 'claude' ||
    (providerType === 'gemini' && authMode === 'cli');

  const isPickedInInstalledList =
    pickedSoftwareId !== null &&
    installedReadySoftware.some((s) => s.id === pickedSoftwareId);

  return (
    <div className="flex flex-1 h-full min-w-0">
      {/* Left Contacts List */}
      <div
        className="flex h-full w-68 shrink-0 flex-col border-r"
        style={{
          background: 'var(--bg-sidebar)',
          borderColor: 'var(--border-color)',
        }}
      >
        <div
          className="flex items-center justify-between px-3 pt-4 pb-3 border-b app-drag-region"
          style={{ borderColor: 'var(--border-color)' }}
        >
          <span className="text-sm font-semibold app-no-drag">
            通讯录（Agent）
          </span>
          <button
            onClick={() => void startCreate()}
            className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-white cursor-pointer app-no-drag"
            style={{ background: 'var(--accent-green)' }}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {agents.map((a) => {
            const active = !creating && a.id === selectedId;
            return (
              <div
                key={a.id}
                onClick={() => {
                  setCreating(false);
                  setSelectedId(a.id);
                }}
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 cursor-pointer"
                style={{
                  background: active
                    ? 'var(--bg-sidebar-active)'
                    : 'transparent',
                }}
              >
                <div
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white"
                  style={{
                    background: a.kind === 'chat' ? '#3b82f6' : '#07c160',
                  }}
                >
                  {a.avatar}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">
                    {a.name}
                  </div>
                  <div
                    className="truncate text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {a.providerType} · {a.modelId}
                    {a.config.reasoningEffort &&
                    a.config.reasoningEffort !== 'default'
                      ? ` · 推理:${REASONING_EFFORT_LABELS[a.config.reasoningEffort]}`
                      : ''}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right Profile Editor */}
      <div
        className="flex-1 overflow-y-auto p-6"
        style={{ background: 'var(--bg-chat)' }}
      >
        {!creating && !selected ? (
          <div
            className="flex h-full flex-col items-center justify-center gap-3 text-sm"
            style={{ color: 'var(--text-muted)' }}
          >
            <p>选择一个联系人编辑配置，或点击左上角「新建」从本机已有 AI 软件创建</p>
            <button
              type="button"
              onClick={() => void startCreate()}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white cursor-pointer"
              style={{ background: 'var(--accent-green)' }}
            >
              <Plus className="h-4 w-4" />
              <span>新建联系人</span>
            </button>
          </div>
        ) : (
          <form
            onSubmit={handleSave}
            className="mx-auto max-w-2xl rounded-xl border p-6 shadow-xs space-y-5 text-xs"
            style={{
              background: 'var(--bg-panel)',
              borderColor: 'var(--border-color)',
            }}
          >
            {/* Header */}
            <div
              className="flex items-center justify-between border-b pb-3"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <div>
                <h2 className="text-base font-semibold">
                  {creating ? '新建联系人实例' : `编辑：${selected?.name}`}
                </h2>
                <p
                  className="mt-0.5 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  同一软件可创建多个不同角色/模型/权限的实例，上下文与插件互相隔离
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!creating && selected && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleStartChat(selected)}
                      className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 font-medium cursor-pointer hover:bg-black/5"
                      style={{ borderColor: 'var(--border-color)' }}
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-[#07c160]" />
                      <span>发消息</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(selected.id)}
                      className="rounded-lg border p-1.5 text-red-500 hover:bg-red-500/10 cursor-pointer"
                      style={{ borderColor: 'var(--border-color)' }}
                      title="删除实例"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </>
                )}
                {creating && (
                  <button
                    type="button"
                    onClick={() => setCreating(false)}
                    className="rounded p-1 hover:bg-black/10 cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Installed-Only Engine Picker when Creating */}
            {creating && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">
                    选择本机已就绪 AI（100% 后台静默流式，绝不弹外部窗口）
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void scanLocalAi()}
                      disabled={discoveryScanning}
                      className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-black/5 cursor-pointer"
                      style={{ borderColor: 'var(--border-color)' }}
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${
                          discoveryScanning ? 'animate-spin' : ''
                        }`}
                      />
                      <span>刷新检测</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiscoveryModalOpen(true)}
                      className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium hover:bg-black/5 cursor-pointer"
                      style={{
                        borderColor: 'var(--accent-green)',
                        color: 'var(--accent-green)',
                      }}
                    >
                      <Plus className="h-3 w-3" />
                      <span>添加更多引擎 / API</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {installedReadySoftware.map((item) => {
                    const active = pickedSoftwareId === item.id;
                    const isBridge = item.category === 'ready_desktop_bridge';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => applySoftwareToForm(item)}
                        className="flex items-center gap-2 rounded-lg border p-2.5 text-left transition-colors cursor-pointer"
                        style={{
                          background: active
                            ? 'rgba(7, 193, 96, 0.08)'
                            : 'var(--bg-sidebar)',
                          borderColor: active
                            ? 'var(--accent-green)'
                            : 'var(--border-color)',
                        }}
                      >
                        <div
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[11px] font-bold text-white"
                          style={{
                            background: isBridge ? '#3b82f6' : '#07c160',
                          }}
                        >
                          {item.avatar}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-[12px]">
                            {item.name.replace(' (桌面端桥接)', '').replace(' (本地模型)', '')}
                          </div>
                          <div
                            className="text-[10px]"
                            style={{
                              color: isBridge ? '#3b82f6' : '#07c160',
                            }}
                          >
                            {isBridge ? '桌面桥接 · 免密' : '全自动 · 免密'}
                          </div>
                        </div>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => setDiscoveryModalOpen(true)}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed p-2.5 text-[11px] font-medium hover:bg-black/5 cursor-pointer"
                    style={{
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <Plus className="h-3.5 w-3.5 text-[#07c160]" />
                    <span>添加更多引擎 / API</span>
                  </button>
                </div>
              </div>
            )}

            {/* Name & Avatar */}
            <div className="grid grid-cols-3 gap-4">
              <div className="col-span-2">
                <label className="mb-1 block font-medium">联系人名称</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：DeepSeek Harness-开发 / WorkBuddy-审查"
                  className="w-full rounded-lg border px-3 py-2 outline-none"
                  style={{
                    background: 'var(--bg-input)',
                    borderColor: 'var(--border-color)',
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">头像简称（1-2字）</label>
                <input
                  maxLength={3}
                  value={avatar}
                  onChange={(e) => setAvatar(e.target.value)}
                  className="w-full rounded-lg border px-3 py-2 outline-none"
                  style={{
                    background: 'var(--bg-input)',
                    borderColor: 'var(--border-color)',
                  }}
                />
              </div>
            </div>

            {/* Provider & Universal Model Selector */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="mb-1 block font-medium">底层引擎</label>
                {creating && isPickedInInstalledList ? (
                  <div
                    className="flex items-center justify-between rounded-lg border px-3 py-2"
                    style={{
                      background: 'var(--bg-sidebar)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    <span className="truncate font-medium">
                      {PROVIDER_LABELS[providerType]}
                    </span>
                  </div>
                ) : (
                  <select
                    disabled={!creating}
                    value={providerType}
                    onChange={(e) =>
                      handleProviderChange(e.target.value as ProviderType)
                    }
                    className="w-full rounded-lg border px-3 py-2 outline-none disabled:opacity-60"
                    style={{
                      background: 'var(--bg-input)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    {(Object.keys(PROVIDER_LABELS) as ProviderType[]).map((p) => (
                      <option key={p} value={p}>
                        {PROVIDER_LABELS[p]}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium">选择模型</label>
                  <button
                    type="button"
                    onClick={() => void loadProviderModels(providerType, true)}
                    className="inline-flex items-center gap-1 text-[10px] hover:underline cursor-pointer"
                    style={{ color: 'var(--accent-green)' }}
                    title="从本机配置或 CLI 重新读取可用模型"
                  >
                    <RefreshCw
                      className={`h-2.5 w-2.5 ${
                        loadingModelsFor === providerType ? 'animate-spin' : ''
                      }`}
                    />
                    <span>刷新模型</span>
                  </button>
                </div>

                {modelOptions.length > 0 && !customModelMode ? (
                  <div className="space-y-1.5">
                    <select
                      value={modelInList ? modelId : '__custom__'}
                      onChange={(e) => {
                        if (e.target.value === '__custom__') {
                          setCustomModelMode(true);
                        } else {
                          const nextId = e.target.value;
                          setModelId(nextId);
                          const nextOpt = modelOptions.find(
                            (m) => m.id === nextId,
                          );
                          setReasoningEffort(
                            reconcileEffortForModel(reasoningEffort, nextOpt),
                          );
                        }
                      }}
                      className="w-full rounded-lg border px-3 py-2 outline-none"
                      style={{
                        background: 'var(--bg-input)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      {modelOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name === m.id ? m.id : `${m.name} (${m.id})`}
                        </option>
                      ))}
                      <option value="__custom__">自定义输入模型 ID...</option>
                    </select>
                    {!modelInList && modelId && (
                      <input
                        value={modelId}
                        onChange={(e) => setModelId(e.target.value)}
                        placeholder="输入自定义模型 ID"
                        className="w-full rounded-lg border px-3 py-1.5 outline-none"
                        style={{
                          background: 'var(--bg-input)',
                          borderColor: 'var(--border-color)',
                        }}
                      />
                    )}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex gap-1.5">
                      <input
                        value={modelId}
                        onChange={(e) => setModelId(e.target.value)}
                        placeholder="输入模型 ID，如 deepseek-v4.1-flash"
                        className="flex-1 rounded-lg border px-3 py-2 outline-none"
                        style={{
                          background: 'var(--bg-input)',
                          borderColor: 'var(--border-color)',
                        }}
                      />
                      {modelOptions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomModelMode(false);
                            if (!modelInList && modelOptions[0]) {
                              setModelId(modelOptions[0].id);
                            }
                          }}
                          className="rounded-lg border px-2.5 py-1 text-[11px] hover:bg-black/5 cursor-pointer"
                          style={{ borderColor: 'var(--border-color)' }}
                        >
                          选列表
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Independent Reasoning Effort Control */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-medium">
                  默认推理强度（与模型独立选择）
                </label>
                <span
                  className="text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {supportedEfforts.length > 0
                    ? `当前选择：${REASONING_EFFORT_LABELS[reasoningEffort]}`
                    : '当前模型不支持调节推理强度'}
                </span>
              </div>

              {supportedEfforts.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {(!selectedModelOption?.effortVariantIds
                    ? (['default', ...supportedEfforts] as ReasoningEffort[])
                    : supportedEfforts
                  ).map((effort) => {
                    const active = reasoningEffort === effort;
                    return (
                      <button
                        key={effort}
                        type="button"
                        onClick={() => setReasoningEffort(effort)}
                        className="rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors cursor-pointer"
                        style={{
                          background: active
                            ? 'rgba(7, 193, 96, 0.12)'
                            : 'var(--bg-input)',
                          borderColor: active
                            ? 'var(--accent-green)'
                            : 'var(--border-color)',
                          color: active
                            ? 'var(--accent-green)'
                            : 'var(--text-primary)',
                        }}
                      >
                        {REASONING_EFFORT_LABELS[effort]}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div
                  className="rounded-lg border px-3 py-2 text-[11px] opacity-60 cursor-not-allowed"
                  style={{
                    background: 'var(--bg-sidebar)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-muted)',
                  }}
                >
                  当前模型不支持调节推理强度（运行期保持默认行为）
                </div>
              )}
            </div>

            {/* Gemini CLI vs SDK Switch */}
            {providerType === 'gemini' && (
              <div
                className="flex items-center gap-4 rounded-lg border p-3"
                style={{
                  borderColor: 'var(--border-color)',
                  background: 'var(--bg-sidebar)',
                }}
              >
                <span className="font-medium">接入模式：</span>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={authMode === 'cli'}
                    onChange={() => setAuthMode('cli')}
                  />
                  <span>Gemini CLI（复用本机登录，免 API Key）</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={authMode !== 'cli'}
                    onChange={() => setAuthMode('api_key')}
                  />
                  <span>Gemini 官方 SDK（API Key）</span>
                </label>
              </div>
            )}

            {/* Zero-Key Local CLI Config */}
            {isZeroKeyCli && (
              <div
                className="space-y-3 rounded-lg border p-3"
                style={{
                  borderColor: 'var(--border-color)',
                  background: 'var(--bg-sidebar)',
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#07c160]">
                    <Terminal className="h-3.5 w-3.5" />
                    <span>本机 CLI 复用模式 · 无需手动输入 API Key</span>
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div
                    className={
                      providerType === 'deepseek_harness' ? '' : 'col-span-2'
                    }
                  >
                    <label className="mb-1 block font-medium">
                      CLI 路径（已自动定位，可留空走默认）
                    </label>
                    <input
                      value={cliPath}
                      onChange={(e) => setCliPath(e.target.value)}
                      placeholder="自动探测默认路径或填入绝对路径"
                      className="w-full rounded-lg border px-3 py-2 outline-none"
                      style={{
                        background: 'var(--bg-panel)',
                        borderColor: 'var(--border-color)',
                      }}
                    />
                  </div>
                  {providerType === 'deepseek_harness' && (
                    <div>
                      <label className="mb-1 block font-medium">
                        DSH Profile（默认 headless）
                      </label>
                      <input
                        value={dshProfile}
                        onChange={(e) => setDshProfile(e.target.value)}
                        placeholder="headless"
                        className="w-full rounded-lg border px-3 py-2 outline-none"
                        style={{
                          background: 'var(--bg-panel)',
                          borderColor: 'var(--border-color)',
                        }}
                      />
                    </div>
                  )}
                </div>

                {providerType === 'deepseek_harness' && (
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block font-medium">
                        可选 Patch 覆写文件（如 ~/.dsh/profiles/desktop/cordis.patch.yml）
                      </label>
                      <input
                        value={dshPatchPath}
                        onChange={(e) => setDshPatchPath(e.target.value)}
                        placeholder="留空使用默认 headless 配置（所选模型与 provider 会自动临时注入）"
                        className="w-full rounded-lg border px-3 py-2 outline-none"
                        style={{
                          background: 'var(--bg-panel)',
                          borderColor: 'var(--border-color)',
                        }}
                      />
                    </div>
                    <div>
                      <label className="mb-1 flex items-center justify-between font-medium">
                        <span className="inline-flex items-center gap-1">
                          <KeyRound className="h-3.5 w-3.5 text-[#07c160]" />
                          <span>可选 DEEPSEEK_API_KEY（用于 headless 无桌面凭据时）</span>
                        </span>
                        {!creating && selected?.config.hasApiKey && (
                          <span className="text-[10px] text-[#07c160]">
                            已加密保存
                          </span>
                        )}
                      </label>
                      <input
                        type="password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          !creating && selected?.config.hasApiKey
                            ? '已加密保存，留空保持不变'
                            : '若 dsh headless 提示缺少凭据，可在此填写 sk-... 加密保存'
                        }
                        className="w-full rounded-lg border px-3 py-2 outline-none"
                        style={{
                          background: 'var(--bg-panel)',
                          borderColor: 'var(--border-color)',
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Desktop App Bridge Config */}
            {providerType === 'desktop_bridge' && (
              <div
                className="space-y-3 rounded-lg border p-3"
                style={{
                  borderColor: 'var(--border-color)',
                  background: 'var(--bg-sidebar)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-medium text-blue-500">
                    <MonitorSmartphone className="h-3.5 w-3.5" />
                    <span>桌面客户端桥接 · 免 API Key（自动复制任务并唤起窗口）</span>
                  </span>
                  {(appName.toLowerCase().includes('doubao') ||
                    name.includes('豆包')) && (
                    <button
                      type="button"
                      onClick={handleSwitchDoubaoToArkApi}
                      className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium hover:bg-black/5 cursor-pointer"
                      style={{
                        background: 'var(--bg-panel)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      <ArrowRightLeft className="h-3 w-3 text-[#07c160]" />
                      <span>切换为火山方舟 API（全自动流式）</span>
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block font-medium">桌面应用名称</label>
                    <input
                      value={appName}
                      onChange={(e) => setAppName(e.target.value)}
                      placeholder="例如：Doubao"
                      className="w-full rounded-lg border px-3 py-2 outline-none"
                      style={{
                        background: 'var(--bg-panel)',
                        borderColor: 'var(--border-color)',
                      }}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium">应用路径 (.app)</label>
                    <input
                      value={appPath}
                      onChange={(e) => setAppPath(e.target.value)}
                      placeholder="/Applications/Doubao.app"
                      className="w-full rounded-lg border px-3 py-2 outline-none"
                      style={{
                        background: 'var(--bg-panel)',
                        borderColor: 'var(--border-color)',
                      }}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* OpenAI-Compat / Gemini SDK API Key Section */}
            {((providerType === 'gemini' && authMode !== 'cli') ||
              providerType === 'openai_compat') && (
              <div
                className="space-y-3 rounded-lg border p-3"
                style={{
                  borderColor: 'var(--border-color)',
                  background: 'var(--bg-sidebar)',
                }}
              >
                {providerType === 'openai_compat' && (
                  <div className="flex items-center justify-between">
                    <span className="font-medium">
                      {authMode === 'local_server'
                        ? '本地推理服务 · 免 API Key'
                        : 'OpenAI 兼容接口配置'}
                    </span>
                    <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={authMode === 'local_server'}
                        onChange={(e) =>
                          setAuthMode(
                            e.target.checked ? 'local_server' : 'api_key',
                          )
                        }
                      />
                      <span>本地免密服务 (LM Studio / Ollama)</span>
                    </label>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-4">
                  {providerType === 'openai_compat' && (
                    <div>
                      <label className="mb-1 block font-medium">Base URL</label>
                      <input
                        value={baseURL}
                        onChange={(e) => setBaseURL(e.target.value)}
                        placeholder="http://127.0.0.1:1234/v1 或 https://api.openai.com/v1"
                        className="w-full rounded-lg border px-3 py-2 outline-none"
                        style={{
                          background: 'var(--bg-panel)',
                          borderColor: 'var(--border-color)',
                        }}
                      />
                    </div>
                  )}
                  <div className={providerType === 'gemini' ? 'col-span-2' : ''}>
                    <label className="mb-1 flex items-center justify-between font-medium">
                      <span className="inline-flex items-center gap-1">
                        <KeyRound className="h-3.5 w-3.5 text-[#07c160]" />
                        <span>
                          {authMode === 'local_server'
                            ? 'API Key（本地服务可留空）'
                            : 'API Key（加密保存于本机 Keychain / Vault）'}
                        </span>
                      </span>
                      {!creating && selected?.config.hasApiKey && (
                        <span className="text-[#07c160]">已安全保存</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={
                        authMode === 'local_server'
                          ? '本地免密模式无需填写'
                          : !creating && selected?.config.hasApiKey
                            ? '留空则保持已有密钥不变'
                            : '输入 API Key（不会明文写入 SQLite）'
                      }
                      className="w-full rounded-lg border px-3 py-2 outline-none"
                      style={{
                        background: 'var(--bg-panel)',
                        borderColor: 'var(--border-color)',
                      }}
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="mb-1 flex items-center gap-1 font-medium">
                  <Shield className="h-3.5 w-3.5 text-[#07c160]" />
                  <span>默认执行权限等级</span>
                </label>
                <select
                  value={permissionTier}
                  onChange={(e) =>
                    setPermissionTier(e.target.value as PermissionTier)
                  }
                  className="w-full rounded-lg border px-3 py-2 outline-none"
                  style={{
                    background: 'var(--bg-input)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  {Object.entries(PERMISSION_TIER_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={handoffRequiresApproval}
                    onChange={(e) =>
                      setHandoffRequiresApproval(e.target.checked)
                    }
                  />
                  <span>跨 Agent 交接前需人工审核（Phase 2 自动交接生效）</span>
                </label>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-medium">
                角色人设（System Prompt）
              </label>
              <textarea
                rows={4}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder="定义该联系人实例的专长、风格、输出规范与约束..."
                className="w-full rounded-lg border px-3 py-2 outline-none"
                style={{
                  background: 'var(--bg-input)',
                  borderColor: 'var(--border-color)',
                }}
              />
            </div>

            {/* Bound Plugins Checklist */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 font-medium">
                <Puzzle className="h-3.5 w-3.5 text-[#07c160]" />
                <span>挂载能力插件（严格隔离，仅注入当前角色实例）</span>
              </div>
              {plugins.length === 0 ? (
                <div
                  className="rounded-lg border border-dashed p-3 text-center"
                  style={{
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-muted)',
                  }}
                >
                  插件库暂无插件，可前往左侧「插件中心」一键导入本机 agy MCP/Skills 或手动添加
                </div>
              ) : (
                <div
                  className="grid grid-cols-2 gap-2 rounded-lg border p-3"
                  style={{ borderColor: 'var(--border-color)' }}
                >
                  {plugins.map((p) => (
                    <label
                      key={p.id}
                      className="flex items-center gap-2 rounded p-1.5 cursor-pointer hover:bg-black/5"
                    >
                      <input
                        type="checkbox"
                        checked={boundPluginIds.includes(p.id)}
                        onChange={() => togglePlugin(p.id)}
                      />
                      <div className="min-w-0">
                        <div className="truncate font-medium">{p.name}</div>
                        <div
                          className="text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {p.kind === 'mcp_server'
                            ? 'MCP Server'
                            : 'Markdown Skill'}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg px-5 py-2 font-medium text-white cursor-pointer disabled:opacity-50"
                style={{ background: 'var(--accent-green)' }}
              >
                <Check className="h-4 w-4" />
                <span>
                  {saving
                    ? '保存中...'
                    : creating
                      ? '确认创建联系人'
                      : '保存实例配置'}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function defaultAuthForProvider(p: ProviderType): AgentConfig['authMode'] {
  switch (p) {
    case 'antigravity':
    case 'workbuddy':
    case 'deepseek_harness':
    case 'doubao_cli':
    case 'codex':
    case 'claude':
      return 'cli';
    case 'desktop_bridge':
      return 'desktop_bridge';
    case 'gemini':
    case 'openai_compat':
      return 'api_key';
  }
}
