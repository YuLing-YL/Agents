import { RefreshCw } from 'lucide-react';
import {
  REASONING_EFFORT_LABELS,
  reconcileEffortForModel,
  type ProviderModelOption,
  type ProviderType,
  type ReasoningEffort,
} from '@weagent/shared';

export function ModelEffortSection({
  creating,
  isPickedInInstalledList,
  providerType,
  providerLabels,
  modelId,
  setModelId,
  reasoningEffort,
  setReasoningEffort,
  modelOptions,
  customModelMode,
  setCustomModelMode,
  loadingModelsFor,
  onProviderChange,
  onRefreshModels,
}: {
  creating: boolean;
  isPickedInInstalledList: boolean;
  providerType: ProviderType;
  providerLabels: Record<ProviderType, string>;
  modelId: string;
  setModelId: (id: string) => void;
  reasoningEffort: ReasoningEffort;
  setReasoningEffort: (effort: ReasoningEffort) => void;
  modelOptions: ProviderModelOption[];
  customModelMode: boolean;
  setCustomModelMode: (custom: boolean) => void;
  loadingModelsFor: string | null;
  onProviderChange: (p: ProviderType) => void;
  onRefreshModels: () => void;
}) {
  const modelInList = modelOptions.some((m) => m.id === modelId);
  const selectedModelOption = modelOptions.find((m) => m.id === modelId);
  const supportedEfforts = selectedModelOption?.supportedEfforts || [];

  return (
    <>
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
                {providerLabels[providerType]}
              </span>
            </div>
          ) : (
            <select
              disabled={!creating}
              value={providerType}
              onChange={(e) => onProviderChange(e.target.value as ProviderType)}
              className="w-full rounded-lg border px-3 py-2 outline-none disabled:opacity-60"
              style={{
                background: 'var(--bg-input)',
                borderColor: 'var(--border-color)',
              }}
            >
              {(Object.keys(providerLabels) as ProviderType[]).map((p) => (
                <option key={p} value={p}>
                  {providerLabels[p]}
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
              onClick={onRefreshModels}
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
                    const nextOpt = modelOptions.find((m) => m.id === nextId);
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
                  placeholder="输入模型 ID，如 deepseek-flash"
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
    </>
  );
}
