import {
  ArrowRightLeft,
  KeyRound,
  MonitorSmartphone,
  Terminal,
} from 'lucide-react';
import type { AgentConfig, AgentProfile, ProviderType } from '@weagent/shared';

export function ProviderConfigSection({
  creating,
  selected,
  name,
  providerType,
  authMode,
  setAuthMode,
  cliPath,
  setCliPath,
  dshProfile,
  setDshProfile,
  dshPatchPath,
  setDshPatchPath,
  appName,
  setAppName,
  appPath,
  setAppPath,
  baseURL,
  setBaseURL,
  apiKey,
  setApiKey,
  onSwitchDoubaoToArkApi,
}: {
  creating: boolean;
  selected: AgentProfile | null;
  name: string;
  providerType: ProviderType;
  authMode: AgentConfig['authMode'];
  setAuthMode: (mode: AgentConfig['authMode']) => void;
  cliPath: string;
  setCliPath: (val: string) => void;
  dshProfile: string;
  setDshProfile: (val: string) => void;
  dshPatchPath: string;
  setDshPatchPath: (val: string) => void;
  appName: string;
  setAppName: (val: string) => void;
  appPath: string;
  setAppPath: (val: string) => void;
  baseURL: string;
  setBaseURL: (val: string) => void;
  apiKey: string;
  setApiKey: (val: string) => void;
  onSwitchDoubaoToArkApi: () => void;
}) {
  const isZeroKeyCli =
    providerType === 'antigravity' ||
    providerType === 'workbuddy' ||
    providerType === 'deepseek_harness' ||
    providerType === 'doubao_cli' ||
    providerType === 'codex' ||
    providerType === 'claude' ||
    (providerType === 'gemini' && authMode === 'cli');

  return (
    <>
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
            <span>Gemini CLI（企业/GCP 账号可用）</span>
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
            <div className={providerType === 'deepseek_harness' ? '' : 'col-span-2'}>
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
                    <span className="text-[10px] text-[#07c160]">已加密保存</span>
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
            {(appName.toLowerCase().includes('doubao') || name.includes('豆包')) && (
              <button
                type="button"
                onClick={onSwitchDoubaoToArkApi}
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
                    setAuthMode(e.target.checked ? 'local_server' : 'api_key')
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
    </>
  );
}
