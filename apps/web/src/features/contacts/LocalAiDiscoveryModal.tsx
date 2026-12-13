import { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  KeyRound,
  MonitorSmartphone,
  Radar,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import type { DiscoveredSoftware } from '@weagent/shared';
import { useAppStore } from '../../stores/useAppStore';

export function LocalAiDiscoveryModal() {
  const {
    discoveryModalOpen,
    setDiscoveryModalOpen,
    discoveredSoftware,
    discoveryScanning,
    scanLocalAi,
    startCreateContactFromSoftware,
    startCreateManualApiContact,
    pushToast,
  } = useAppStore();

  const [showReadySection, setShowReadySection] = useState(false);

  if (!discoveryModalOpen) return null;

  const installable = discoveredSoftware.filter(
    (i) => i.category === 'installable_cli',
  );
  const desktopBridges = discoveredSoftware.filter(
    (i) => i.category === 'ready_desktop_bridge',
  );
  const readyAll = discoveredSoftware.filter(
    (i) => i.category === 'ready_cli' && i.ready,
  );

  const handleCopyCmd = async (cmd: string) => {
    await navigator.clipboard.writeText(cmd);
    pushToast('安装命令已复制到剪贴板', 'success');
  };

  const renderCliCard = (item: DiscoveredSoftware) => (
    <div
      key={item.id}
      className="flex flex-col justify-between rounded-xl border p-3.5 text-xs gap-2.5"
      style={{
        background: 'var(--bg-sidebar)',
        borderColor: 'var(--border-color)',
      }}
    >
      <div className="space-y-1.5">
        <div className="flex items-center gap-2.5">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
            style={{ background: item.ready ? '#07c160' : '#737373' }}
          >
            {item.avatar}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-semibold text-[13px]">
              <span className="truncate">{item.name}</span>
              <span
                className="rounded px-1.5 py-0.5 text-[10px] shrink-0"
                style={{
                  background: 'var(--bg-panel)',
                  color:
                    item.category === 'ready_desktop_bridge'
                      ? '#d97706'
                      : item.ready
                        ? '#07c160'
                        : 'var(--text-muted)',
                }}
              >
                {item.category === 'ready_desktop_bridge'
                  ? '会弹外部窗口'
                  : item.ready
                    ? '已就绪'
                    : '未检测到 CLI'}
              </span>
            </div>
            <div className="truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {item.binaryPath || item.appPath || item.detectedConfigDir || '未安装'}
            </div>
          </div>
        </div>

        <p
          className="text-[11px] leading-relaxed"
          style={{ color: 'var(--text-secondary)' }}
        >
          {item.statusMessage}
        </p>
      </div>

      <div
        className="flex items-center justify-between gap-2 pt-2 border-t"
        style={{ borderColor: 'var(--border-color)' }}
      >
        {item.installHint ? (
          <button
            type="button"
            onClick={() => void handleCopyCmd(item.installHint!)}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[10px] hover:bg-black/5 cursor-pointer"
            style={{ borderColor: 'var(--border-color)' }}
            title={`点击复制：${item.installHint}`}
          >
            <Copy className="h-3 w-3 shrink-0" />
            <span className="max-w-36 truncate">{item.installHint}</span>
          </button>
        ) : (
          <span />
        )}

        <button
          type="button"
          onClick={() => startCreateContactFromSoftware(item)}
          className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-medium text-white cursor-pointer shrink-0 hover:opacity-90"
          style={{ background: item.ready ? 'var(--accent-green)' : '#525252' }}
        >
          <span>{item.ready ? '使用此引擎' : '手动指定路径创建'}</span>
          <ArrowRight className="h-3 w-3" />
        </button>
      </div>
    </div>
  );

  const manualPresets: Array<{
    key: 'doubao_ark' | 'deepseek_api' | 'openai_compat' | 'gemini_sdk';
    title: string;
    desc: string;
    avatar: string;
    color: string;
  }> = [
    {
      key: 'doubao_ark',
      title: '豆包 · 火山方舟官方 API',
      desc: 'ark.cn-beijing.volces.com · 支持 Doubao Seed Code / 1.5 Pro 全自动流式',
      avatar: '豆',
      color: '#2563eb',
    },
    {
      key: 'deepseek_api',
      title: 'DeepSeek 官方 API',
      desc: 'api.deepseek.com · 支持 deepseek-chat / deepseek-reasoner',
      avatar: 'DS',
      color: '#4f46e5',
    },
    {
      key: 'openai_compat',
      title: 'OpenAI 兼容接口',
      desc: 'GPT / Qwen / Kimi / 任意第三方中转站 (自定义 Base URL)',
      avatar: 'OA',
      color: '#0d9488',
    },
    {
      key: 'gemini_sdk',
      title: 'Gemini 官方 SDK',
      desc: 'Google @google/genai 直连 (Gemini 2.5 Flash / Pro)',
      avatar: 'GM',
      color: '#0284c7',
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
      <div
        className="flex max-h-[86vh] w-full max-w-3xl flex-col rounded-2xl border shadow-2xl overflow-hidden"
        style={{
          background: 'var(--bg-panel)',
          borderColor: 'var(--border-color)',
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-4"
          style={{ borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#07c160]/12 text-[#07c160]">
              <Radar className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold">
                添加更多引擎 / 手动 API 接口
              </h3>
              <p
                className="text-[11px]"
                style={{ color: 'var(--text-muted)' }}
              >
                未安装的官方免密 CLI 与手动 API Key 引擎均收拢在此；选择后进入新建表单由你确认创建
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void scanLocalAi()}
              disabled={discoveryScanning}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-black/5 cursor-pointer disabled:opacity-50"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  discoveryScanning ? 'animate-spin' : ''
                }`}
              />
              <span>{discoveryScanning ? '扫描中...' : '重新扫描本机'}</span>
            </button>
            <button
              type="button"
              onClick={() => setDiscoveryModalOpen(false)}
              className="rounded-lg p-1.5 hover:bg-black/10 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* 1. Uninstalled CLIs */}
          {installable.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Download className="h-4 w-4 text-[#07c160]" />
                <span>
                  未安装的官方 CLI（复制命令到终端安装登录后，即可出现在「本机已有」免密直连）
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {installable.map(renderCliCard)}
              </div>
            </section>
          )}

          {/* 2. Manual API Key Providers */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <KeyRound className="h-4 w-4 text-blue-500" />
              <span>手动配置 API Key 接入（密钥加密存储于本机 Keychain）</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {manualPresets.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => startCreateManualApiContact(p.key)}
                  className="flex items-center justify-between gap-3 rounded-xl border p-3.5 text-left text-xs hover:bg-black/5 cursor-pointer"
                  style={{
                    background: 'var(--bg-sidebar)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
                      style={{ background: p.color }}
                    >
                      {p.avatar}
                    </div>
                    <div className="min-w-0">
                      <div className="font-semibold text-[13px]">{p.title}</div>
                      <div
                        className="truncate text-[10px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {p.desc}
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 opacity-60" />
                </button>
              ))}
            </div>
          </section>

          {/* 3. External Desktop App Bridges (opens external window) */}
          {desktopBridges.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <MonitorSmartphone className="h-4 w-4 text-amber-500" />
                <span>
                  外部桌面客户端桥接（⚠️ 发送消息时会唤起对应软件窗口，需复制结果回流）
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {desktopBridges.map(renderCliCard)}
              </div>
            </section>
          )}

          {/* 4. Already Ready Silent Engines (collapsible reference) */}
          {readyAll.length > 0 && (
            <section className="space-y-2.5 border-t pt-4" style={{ borderColor: 'var(--border-color)' }}>
              <button
                type="button"
                onClick={() => setShowReadySection((v) => !v)}
                className="flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                {showReadySection ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
                <Terminal className="h-3.5 w-3.5 text-[#07c160]" />
                <span>查看本机已就绪后台引擎 ({readyAll.length})</span>
              </button>
              {showReadySection && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {readyAll.map(renderCliCard)}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
