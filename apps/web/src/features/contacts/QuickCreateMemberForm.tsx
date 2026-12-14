import { useEffect, useMemo, useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import {
  PERMISSION_TIER_LABELS,
  REASONING_EFFORT_LABELS,
  ROLE_PROMPT_PRESETS,
  reconcileEffortForModel,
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

const MANUAL_PROVIDER_OPTIONS: Array<{ value: ProviderType; label: string }> = [
  { value: 'antigravity', label: 'Antigravity CLI (agy)' },
  { value: 'doubao_cli', label: '豆包官方 CLI (doubao)' },
  { value: 'workbuddy', label: 'WorkBuddy CLI' },
  { value: 'deepseek_harness', label: 'DeepSeek Harness CLI' },
  { value: 'codex', label: 'Codex CLI' },
  { value: 'claude', label: 'Claude Code CLI' },
  { value: 'gemini', label: 'Gemini CLI / SDK' },
  { value: 'openai_compat', label: 'OpenAI 兼容 / 本地模型' },
];

const DEFAULT_MODEL_BY_PROVIDER: Record<ProviderType, string> = {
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

export function QuickCreateMemberForm({
  onCreated,
  onCancel,
  submitLabel = '创建并添加',
}: {
  onCreated: (agent: AgentProfile) => void | Promise<void>;
  onCancel: () => void;
  submitLabel?: string;
}) {
  const {
    discoveredSoftware,
    modelsByProvider,
    scanLocalAi,
    loadProviderModels,
    refreshAgents,
    pushToast,
  } = useAppStore();

  const installedReady = useMemo(
    () =>
      discoveredSoftware.filter((s) => s.category === 'ready_cli' && s.ready),
    [discoveredSoftware],
  );

  const [pickedSoftwareId, setPickedSoftwareId] = useState<string | null>(null);
  const [manualEngineMode, setManualEngineMode] = useState(false);
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState('AI');
  const [kind, setKind] = useState<AgentKind>('agent');
  const [providerType, setProviderType] = useState<ProviderType>('antigravity');
  const [authMode, setAuthMode] = useState<AgentConfig['authMode']>('cli');
  const [cliPath, setCliPath] = useState('');
  const [baseURL, setBaseURL] = useState('');
  const [providerPreset, setProviderPreset] =
    useState<AgentConfig['providerPreset']>(undefined);
  const [apiKey, setApiKey] = useState('');
  const [draftModels, setDraftModels] = useState<ProviderModelOption[]>([]);
  const [modelId, setModelId] = useState('gemini-4-neon');
  const [reasoningEffort, setReasoningEffort] =
    useState<ReasoningEffort>('default');
  const [permissionTier, setPermissionTier] =
    useState<PermissionTier>('ask_high_risk');
  const [useRolePrompt, setUseRolePrompt] = useState(false);
  const [rolePresetId, setRolePresetId] = useState(
    ROLE_PROMPT_PRESETS[0]?.id || '',
  );
  const [submitting, setSubmitting] = useState(false);

  const applySoftware = (item: DiscoveredSoftware) => {
    setPickedSoftwareId(item.id);
    setManualEngineMode(false);
    setName(item.name);
    setAvatar(item.avatar);
    setKind(item.defaultKind);
    setProviderType(item.providerType);
    setAuthMode(item.authMode);
    setCliPath(item.binaryPath || '');
    setBaseURL(item.baseURL || '');
    setProviderPreset(item.providerPreset);
    setApiKey('');
    setDraftModels(item.availableModels || []);
    setModelId(item.defaultModelId);
    setReasoningEffort(
      item.defaultReasoningEffort ||
        item.availableModels?.find((m) => m.id === item.defaultModelId)
          ?.defaultEffort ||
        'default',
    );
    setPermissionTier(item.defaultPermissionTier);
    void loadProviderModels(item.providerType);
  };

  useEffect(() => {
    if (discoveredSoftware.length === 0) {
      void scanLocalAi();
    }
  }, [discoveredSoftware.length]);

  useEffect(() => {
    if (manualEngineMode || pickedSoftwareId) return;
    if (installedReady[0]) {
      applySoftware(installedReady[0]);
    }
  }, [installedReady, manualEngineMode, pickedSoftwareId]);

  const modelOptions = useMemo(() => {
    const map = new Map<string, ProviderModelOption>();
    for (const m of draftModels) map.set(m.id, m);
    for (const m of modelsByProvider[providerType] || []) map.set(m.id, m);
    return Array.from(map.values());
  }, [draftModels, modelsByProvider, providerType]);

  const selectedModelOption = modelOptions.find((m) => m.id === modelId);
  const supportedEfforts = selectedModelOption?.supportedEfforts || [];

  const handleManualProviderChange = (p: ProviderType) => {
    setPickedSoftwareId(null);
    setManualEngineMode(true);
    setProviderType(p);
    setAuthMode(defaultAuthForProvider(p));
    setKind(p === 'gemini' || p === 'openai_compat' ? 'chat' : 'agent');
    setDraftModels([]);
    const nextModel = DEFAULT_MODEL_BY_PROVIDER[p];
    setModelId(nextModel);
    const list = modelsByProvider[p] || [];
    const matched = list.find((m) => m.id === nextModel);
    setReasoningEffort(matched?.defaultEffort || 'default');
    void loadProviderModels(p);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      pushToast('请填写新成员名称', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const preset = useRolePrompt
        ? ROLE_PROMPT_PRESETS.find((r) => r.id === rolePresetId)
        : undefined;
      const res = await api.createAgent({
        name: name.trim(),
        avatar: avatar.trim() || undefined,
        kind,
        providerType,
        modelId: modelId.trim() || DEFAULT_MODEL_BY_PROVIDER[providerType],
        systemPrompt: preset?.prompt || '',
        permissionTier,
        handoffRequiresApproval: false,
        config: {
          authMode,
          cliPath: cliPath.trim() || undefined,
          baseURL: baseURL.trim() || undefined,
          providerPreset,
          reasoningEffort,
          allowSelfMountPlugins: true,
          rolePresetId: preset?.id,
          apiKey: apiKey.trim() || undefined,
        },
      });
      await refreshAgents();
      pushToast(`已创建成员「${res.agent.name}」`, 'success');
      await onCreated(res.agent);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '创建成员失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-lg border p-3 space-y-2.5 text-xs"
      style={{
        background: 'var(--bg-sidebar)',
        borderColor: 'var(--border-color)',
      }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-semibold">
          <Sparkles className="h-3.5 w-3.5 text-[#07c160]" />
          <span>快速创建新成员</span>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="rounded p-0.5 hover:bg-black/10 cursor-pointer"
          title="收起"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Installed Ready Software Quick Chips */}
      {installedReady.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>
              本机已装免密引擎（点选即填）：
            </span>
            <button
              type="button"
              onClick={() => setManualEngineMode((v) => !v)}
              className="text-[#07c160] hover:underline cursor-pointer"
            >
              {manualEngineMode ? '用已装快捷项' : '手动选引擎'}
            </button>
          </div>
          {!manualEngineMode && (
            <div className="flex flex-wrap gap-1.5">
              {installedReady.map((item) => {
                const active = pickedSoftwareId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => applySoftware(item)}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium cursor-pointer ${
                      active ? 'border-[#07c160] text-[#07c160]' : 'hover:bg-black/5'
                    }`}
                    style={{
                      background: 'var(--bg-panel)',
                      borderColor: active ? '#07c160' : 'var(--border-color)',
                    }}
                  >
                    {item.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {(manualEngineMode || installedReady.length === 0) && (
        <div>
          <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            底层引擎
          </label>
          <select
            value={providerType}
            onChange={(e) =>
              handleManualProviderChange(e.target.value as ProviderType)
            }
            className="w-full rounded-md border px-2 py-1.5 outline-none"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          >
            {MANUAL_PROVIDER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            成员名称
          </label>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：豆包-代码审查"
            className="w-full rounded-md border px-2 py-1.5 outline-none"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            安全权限
          </label>
          <select
            value={permissionTier}
            onChange={(e) => setPermissionTier(e.target.value as PermissionTier)}
            className="w-full rounded-md border px-2 py-1.5 outline-none"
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
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            模型
          </label>
          {modelOptions.length > 0 ? (
            <select
              value={modelId}
              onChange={(e) => {
                const nextId = e.target.value;
                setModelId(nextId);
                const opt = modelOptions.find((m) => m.id === nextId);
                setReasoningEffort(reconcileEffortForModel(reasoningEffort, opt));
              }}
              className="w-full rounded-md border px-2 py-1.5 outline-none"
              style={{
                background: 'var(--bg-input)',
                borderColor: 'var(--border-color)',
              }}
            >
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          ) : (
            <input
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              className="w-full rounded-md border px-2 py-1.5 outline-none"
              style={{
                background: 'var(--bg-input)',
                borderColor: 'var(--border-color)',
              }}
            />
          )}
        </div>
        <div>
          <label className="mb-1 block text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            推理强度
          </label>
          <select
            value={reasoningEffort}
            onChange={(e) =>
              setReasoningEffort(e.target.value as ReasoningEffort)
            }
            disabled={supportedEfforts.length === 0 && modelOptions.length > 0}
            className="w-full rounded-md border px-2 py-1.5 outline-none disabled:opacity-50"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          >
            <option value="default">模型默认</option>
            {(supportedEfforts.length > 0
              ? supportedEfforts
              : (['low', 'medium', 'high'] as ReasoningEffort[])
            ).map((eff) => (
              <option key={eff} value={eff}>
                {REASONING_EFFORT_LABELS[eff] || eff}
              </option>
            ))}
          </select>
        </div>
      </div>

      {authMode === 'api_key' && (
        <div className="grid grid-cols-2 gap-2">
          <input
            value={baseURL}
            onChange={(e) => setBaseURL(e.target.value)}
            placeholder="Base URL（可选）"
            className="rounded-md border px-2 py-1.5 outline-none"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          />
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="API Key"
            className="rounded-md border px-2 py-1.5 outline-none"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
          <input
            type="checkbox"
            checked={useRolePrompt}
            onChange={(e) => setUseRolePrompt(e.target.checked)}
          />
          <span>附加职业人设</span>
        </label>
        {useRolePrompt && (
          <select
            value={rolePresetId}
            onChange={(e) => setRolePresetId(e.target.value)}
            className="flex-1 min-w-36 rounded-md border px-2 py-1 text-[11px] outline-none"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          >
            {ROLE_PROMPT_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} — {p.tagline}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border px-2.5 py-1 cursor-pointer"
          style={{ borderColor: 'var(--border-color)' }}
        >
          取消
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center gap-1 rounded-md px-3 py-1 font-medium text-white cursor-pointer disabled:opacity-50"
          style={{ background: 'var(--accent-green)' }}
        >
          <Check className="h-3.5 w-3.5" />
          <span>{submitting ? '创建中...' : submitLabel}</span>
        </button>
      </div>
    </form>
  );
}
