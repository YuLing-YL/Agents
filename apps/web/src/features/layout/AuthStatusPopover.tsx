import { Copy, KeyRound, RefreshCw, X } from 'lucide-react';
import type { CliAuthState, CliAuthStatusItem } from '@weagent/shared';
import { useAppStore } from '../../stores/useAppStore';

interface AuthStatusPopoverProps {
  open: boolean;
  onClose: () => void;
}

const STATE_BADGE: Record<
  CliAuthState,
  { label: string; color: string; bg: string }
> = {
  logged_in: {
    label: '已登录',
    color: '#07c160',
    bg: 'rgba(7, 193, 96, 0.12)',
  },
  logged_out: {
    label: '未登录',
    color: '#fa5151',
    bg: 'rgba(250, 81, 81, 0.12)',
  },
  network_error: {
    label: '认证超时',
    color: '#d97706',
    bg: 'rgba(217, 119, 6, 0.14)',
  },
  checking: {
    label: '检测中',
    color: '#0284c7',
    bg: 'rgba(2, 132, 199, 0.12)',
  },
  unknown: {
    label: '待确认',
    color: 'var(--text-muted)',
    bg: 'rgba(120, 120, 120, 0.12)',
  },
  not_installed: {
    label: '未安装',
    color: 'var(--text-muted)',
    bg: 'rgba(120, 120, 120, 0.1)',
  },
};

export function AuthStatusPopover({ open, onClose }: AuthStatusPopoverProps) {
  const {
    cliAuthStatuses,
    cliAuthChecking,
    cliAuthCheckedAt,
    refreshCliAuthStatus,
    pushToast,
  } = useAppStore();

  if (!open) return null;

  const installedItems = cliAuthStatuses.filter((i) => i.installed);
  const uninstalledItems = cliAuthStatuses.filter((i) => !i.installed);

  const handleCopy = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      pushToast(`已复制命令：${cmd}`, 'success');
    } catch {
      pushToast('复制失败，请手动复制', 'error');
    }
  };

  const renderItem = (item: CliAuthStatusItem) => {
    const badge = STATE_BADGE[item.state] || STATE_BADGE.unknown;
    return (
      <div
        key={item.providerType}
        className="rounded-xl border p-2.5 text-xs space-y-1.5"
        style={{
          background: 'var(--bg-sidebar)',
          borderColor: 'var(--border-color)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-semibold truncate">{item.name}</span>
            {item.providerType === 'doubao_cli' && item.installed && (
              <span
                className="rounded px-1.5 py-0.5 text-[10px] shrink-0"
                style={{
                  background: item.serviceRunning
                    ? 'rgba(7, 193, 96, 0.12)'
                    : 'rgba(120, 120, 120, 0.12)',
                  color: item.serviceRunning ? '#07c160' : 'var(--text-muted)',
                }}
              >
                {item.serviceRunning ? '常驻服务已运行' : '未开启常驻'}
              </span>
            )}
          </div>
          <span
            className="rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0"
            style={{ background: badge.bg, color: badge.color }}
          >
            {badge.label}
          </span>
        </div>

        <p
          className="text-[11px] leading-relaxed"
          style={{ color: 'var(--text-secondary)' }}
        >
          {item.message}
        </p>

        {item.loginCommand && item.state !== 'logged_in' && (
          <div className="flex items-center justify-between gap-2 pt-1">
            <code
              className="truncate rounded px-1.5 py-0.5 text-[10px]"
              style={{
                background: 'var(--bg-panel)',
                color: 'var(--text-muted)',
              }}
            >
              {item.loginCommand}
            </code>
            <button
              type="button"
              onClick={() => void handleCopy(item.loginCommand!)}
              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] hover:bg-black/5 cursor-pointer shrink-0"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <Copy className="h-3 w-3" />
              <span>复制登录命令</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed bottom-4 left-20 z-50 flex max-h-[75vh] w-96 flex-col rounded-2xl border shadow-2xl overflow-hidden"
      style={{
        background: 'var(--bg-panel)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
    >
      <div
        className="flex items-center justify-between border-b px-4 py-3"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[#07c160]" />
          <div>
            <div className="text-xs font-semibold">本机 CLI 登录状态</div>
            <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {cliAuthChecking
                ? '正在拉取并保活本地 CLI...'
                : cliAuthCheckedAt
                  ? `上次检测 ${new Date(cliAuthCheckedAt).toLocaleTimeString()}`
                  : '尚未检测'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={cliAuthChecking}
            onClick={() => void refreshCliAuthStatus(true)}
            className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium hover:bg-black/5 cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-color)' }}
          >
            <RefreshCw
              className={`h-3 w-3 ${cliAuthChecking ? 'animate-spin' : ''}`}
            />
            <span>重新检测并保活</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 hover:bg-black/10 cursor-pointer"
            title="关闭"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {cliAuthStatuses.length === 0 ? (
          <div
            className="py-6 text-center text-xs"
            style={{ color: 'var(--text-muted)' }}
          >
            {cliAuthChecking ? '正在扫描本机 CLI 登录态...' : '暂无检测数据'}
          </div>
        ) : (
          <>
            {installedItems.length > 0 && (
              <div className="space-y-2">{installedItems.map(renderItem)}</div>
            )}
            {uninstalledItems.length > 0 && (
              <div
                className="space-y-1.5 border-t pt-2.5"
                style={{ borderColor: 'var(--border-color)' }}
              >
                <div
                  className="text-[10px] font-medium"
                  style={{ color: 'var(--text-muted)' }}
                >
                  未安装的 CLI（{uninstalledItems.length}）
                </div>
                <div className="space-y-1.5 opacity-75">
                  {uninstalledItems.map(renderItem)}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
