import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  MessageSquare,
  Plus,
  Puzzle,
  RefreshCw,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import {
  PERMISSION_TIER_LABELS,
  ROLE_PROMPT_PRESETS,
  splitModelAndEffort,
  type AgentConfig,
  type AgentKind,
  type AgentProfile,
  type DiscoveredSoftware,
  type PermissionTier,
  type PluginTrustPolicy,
  type ProviderModelOption,
  type ProviderType,
  type ReasoningEffort,
} from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { ContactListSidebar } from './ContactListSidebar';
import { ModelEffortSection } from './ModelEffortSection';
import { ProviderConfigSection } from './ProviderConfigSection';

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
  doubao_cli: 'seed-lite-7b',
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
    cliAuthStatuses,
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
  const [useRolePrompt, setUseRolePrompt] = useState(false);
  const [rolePresetId, setRolePresetId] = useState('');
  const [showPromptEditor, setShowPromptEditor] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [permissionTier, setPermissionTier] =
    useState<PermissionTier>('ask_high_risk');
  const [handoffRequiresApproval, setHandoffRequiresApproval] = useState(false);
  const [allowSelfMountPlugins, setAllowSelfMountPlugins] = useState(true);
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
  const [boundPluginPolicies, setBoundPluginPolicies] = useState<
    Record<string, PluginTrustPolicy>
  >({});
  const [saving, setSaving] = useState(false);

  // Ready installed local software: strictly 100% silent background CLI / local server (zero popups)
  const installedReadySoftware = useMemo(
    () =>
      discoveredSoftware.filter((i) => i.category === 'ready_cli' && i.ready),
    [discoveredSoftware],
  );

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
    setUseRolePrompt(false);
    setRolePresetId('');
    setShowPromptEditor(false);
    setSystemPrompt('');
    setPermissionTier(item.defaultPermissionTier);
    setHandoffRequiresApproval(false);
    setAllowSelfMountPlugins(true);
    setCliPath(item.binaryPath || '');
    setDshProfile('headless');
    setDshPatchPath('');
    setAppName(item.appName || '');
    setAppPath(item.appPath || '');
    setProviderPreset(item.providerPreset);
    setBaseURL(item.baseURL || '');
    setApiKey('');
    setBoundPluginIds([]);
    setBoundPluginPolicies({});
    void loadProviderModels(item.providerType);
  };

  useEffect(() => {
    if (!pendingContactDraft) return;
    setCreating(true);
    setSelectedId(null);
    applySoftwareToForm(pendingContactDraft);
    clearPendingContactDraft();
  }, [pendingContactDraft, clearPendingContactDraft]);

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
      const existingPrompt = selected.systemPrompt || '';
      const hasPrompt = Boolean(existingPrompt.trim());
      setUseRolePrompt(hasPrompt);
      setRolePresetId(
        selected.config.rolePresetId || (hasPrompt ? 'custom' : ''),
      );
      setShowPromptEditor(false);
      setSystemPrompt(existingPrompt);
      setPermissionTier(selected.permissionTier);
      setHandoffRequiresApproval(selected.handoffRequiresApproval);
      setAllowSelfMountPlugins(selected.config.allowSelfMountPlugins !== false);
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
    const nextPolicies: Record<string, PluginTrustPolicy> = {};
    for (const b of bindings) {
      nextPolicies[b.pluginId] = b.trustPolicy || 'inherit';
    }
    setBoundPluginPolicies(nextPolicies);
  }, [selected?.id, agentBindingsByAgent, creating]);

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
      setUseRolePrompt(false);
      setRolePresetId('');
      setShowPromptEditor(false);
      setSystemPrompt('');
      setPermissionTier('ask_high_risk');
      setHandoffRequiresApproval(false);
      setAllowSelfMountPlugins(true);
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
      const effectiveSystemPrompt = useRolePrompt ? systemPrompt : '';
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
        allowSelfMountPlugins,
        rolePresetId: useRolePrompt ? rolePresetId || undefined : undefined,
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
          systemPrompt: effectiveSystemPrompt,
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
          systemPrompt: effectiveSystemPrompt,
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
          trustPolicy: boundPluginPolicies[pid] || 'inherit',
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

  const isPickedInInstalledList =
    pickedSoftwareId !== null &&
    installedReadySoftware.some((s) => s.id === pickedSoftwareId);

  return (
    <div className="flex flex-1 h-full min-w-0">
      <ContactListSidebar
        agents={agents}
        creating={creating}
        selectedId={selectedId}
        onStartCreate={() => void startCreate()}
        onSelectAgent={(id) => {
          setCreating(false);
          setSelectedId(id);
        }}
      />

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

            {/* Installed-Only Silent Engine Picker when Creating */}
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
                    const authItem = cliAuthStatuses.find(
                      (a) => a.providerType === item.providerType,
                    );
                    let authLabel = '全自动 · 免密';
                    let authColor = '#07c160';
                    if (authItem) {
                      if (authItem.state === 'logged_in') {
                        authLabel = authItem.serviceRunning
                          ? '已登录 · 常驻'
                          : '已登录 · 免密';
                      } else if (authItem.state === 'logged_out') {
                        authLabel = '未登录';
                        authColor = '#fa5151';
                      } else if (authItem.state === 'network_error') {
                        authLabel = '认证超时';
                        authColor = '#d97706';
                      } else if (authItem.state === 'checking') {
                        authLabel = '检测登录中...';
                        authColor = '#0284c7';
                      }
                    }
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
                          style={{ background: '#07c160' }}
                        >
                          {item.avatar}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-[12px]">
                            {item.name
                              .replace(' (桌面端桥接)', '')
                              .replace(' (本地模型)', '')}
                          </div>
                          <div
                            className="text-[10px]"
                            style={{ color: authColor }}
                          >
                            {authLabel}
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

            <ModelEffortSection
              creating={creating}
              isPickedInInstalledList={isPickedInInstalledList}
              providerType={providerType}
              providerLabels={PROVIDER_LABELS}
              modelId={modelId}
              setModelId={setModelId}
              reasoningEffort={reasoningEffort}
              setReasoningEffort={setReasoningEffort}
              modelOptions={modelOptions}
              customModelMode={customModelMode}
              setCustomModelMode={setCustomModelMode}
              loadingModelsFor={loadingModelsFor}
              onProviderChange={handleProviderChange}
              onRefreshModels={() => void loadProviderModels(providerType, true)}
            />

            <ProviderConfigSection
              creating={creating}
              selected={selected}
              name={name}
              providerType={providerType}
              authMode={authMode}
              setAuthMode={setAuthMode}
              cliPath={cliPath}
              setCliPath={setCliPath}
              dshProfile={dshProfile}
              setDshProfile={setDshProfile}
              dshPatchPath={dshPatchPath}
              setDshPatchPath={setDshPatchPath}
              appName={appName}
              setAppName={setAppName}
              appPath={appPath}
              setAppPath={setAppPath}
              baseURL={baseURL}
              setBaseURL={setBaseURL}
              apiKey={apiKey}
              setApiKey={setApiKey}
              onSwitchDoubaoToArkApi={handleSwitchDoubaoToArkApi}
            />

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

            {/* Optional Profession System Prompt (Default OFF) */}
            <div
              className="rounded-lg border p-3 space-y-2.5"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <div>
                  <div className="font-medium">
                    附加职业人设（System Prompt）
                  </div>
                  <div
                    className="text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    默认不加，保持模型原生回答；开启后选择职业即可自动内置规范提示词
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={useRolePrompt}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setUseRolePrompt(checked);
                    if (checked && !systemPrompt.trim()) {
                      const first = ROLE_PROMPT_PRESETS[0]!;
                      setRolePresetId(first.id);
                      setSystemPrompt(first.prompt);
                    }
                  }}
                />
              </label>

              {useRolePrompt && (
                <div className="space-y-2.5 border-t pt-2.5" style={{ borderColor: 'var(--border-color)' }}>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {ROLE_PROMPT_PRESETS.map((preset) => {
                      const active = rolePresetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setRolePresetId(preset.id);
                            setSystemPrompt(preset.prompt);
                          }}
                          className={`rounded-lg border px-2.5 py-2 text-left cursor-pointer transition-colors ${
                            active ? 'border-[#07c160] bg-[#07c160]/8' : 'hover:bg-black/5'
                          }`}
                          style={{
                            borderColor: active
                              ? '#07c160'
                              : 'var(--border-color)',
                          }}
                        >
                          <div className="font-semibold text-[11px]">
                            {preset.label}
                          </div>
                          <div
                            className="mt-0.5 text-[10px] line-clamp-1"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {preset.tagline}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => setShowPromptEditor((v) => !v)}
                      className="text-[11px] font-medium text-[#07c160] hover:underline cursor-pointer"
                    >
                      {showPromptEditor
                        ? '收起自定义提示词'
                        : '查看 / 自定义提示词（可选）'}
                    </button>
                    {showPromptEditor && (
                      <textarea
                        rows={3}
                        value={systemPrompt}
                        onChange={(e) => {
                          setSystemPrompt(e.target.value);
                          setRolePresetId('custom');
                        }}
                        placeholder="选择上方职业会自动填入；如需微调可在此编辑..."
                        className="mt-1.5 w-full rounded-lg border px-3 py-2 outline-none"
                        style={{
                          background: 'var(--bg-input)',
                          borderColor: 'var(--border-color)',
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Bound Plugins Checklist */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-medium">
                  <Puzzle className="h-3.5 w-3.5 text-[#07c160]" />
                  <span>能力插件与 Skill 挂载（支持自主按需 + 手动预设）</span>
                </div>
                <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowSelfMountPlugins}
                    onChange={(e) =>
                      setAllowSelfMountPlugins(e.target.checked)
                    }
                  />
                  <span>允许 Agent 按需自主挂载</span>
                </label>
              </div>
              <div
                className="text-[11px]"
                style={{ color: 'var(--text-muted)' }}
              >
                {allowSelfMountPlugins
                  ? '已开启自主挂载：Skill 将免审批按需生效，MCP 申请将弹出审批卡，均仅作用于当前会话；下方勾选则每次启动自动预设注入。'
                  : '已关闭自主挂载：仅注入下方人工勾选的插件与 Skill，不会读取未挂载项。'}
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
                  className="grid grid-cols-1 md:grid-cols-2 gap-2 rounded-lg border p-3"
                  style={{ borderColor: 'var(--border-color)' }}
                >
                  {plugins.map((p) => {
                    const checked = boundPluginIds.includes(p.id);
                    const policy = boundPluginPolicies[p.id] || 'inherit';
                    return (
                      <div
                        key={p.id}
                        className="flex items-center justify-between gap-2 rounded p-1.5 hover:bg-black/5"
                      >
                        <label className="flex min-w-0 flex-1 items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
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
                        {checked && p.kind === 'mcp_server' && (
                          <select
                            value={policy}
                            onChange={(e) =>
                              setBoundPluginPolicies((prev) => ({
                                ...prev,
                                [p.id]: e.target.value as PluginTrustPolicy,
                              }))
                            }
                            className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] outline-none"
                            style={{
                              background: 'var(--bg-input)',
                              borderColor:
                                policy === 'always_ask'
                                  ? 'var(--warning)'
                                  : 'var(--border-color)',
                            }}
                            title="插件调用审批策略"
                          >
                            <option value="inherit">继承角色权限</option>
                            <option value="always_ask">每次询问审批</option>
                            <option value="always_allow">始终放行</option>
                          </select>
                        )}
                      </div>
                    );
                  })}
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
