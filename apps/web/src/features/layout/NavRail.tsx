import { useState } from 'react';
import {
  Bell,
  BellOff,
  FolderKanban,
  KeyRound,
  MessageSquare,
  Moon,
  OctagonX,
  Puzzle,
  Sun,
  Users,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useAppStore, type NavTab } from '../../stores/useAppStore';
import { AuthStatusPopover } from './AuthStatusPopover';
import { DesktopSettingsPopover } from './DesktopSettingsPopover';

export function NavRail() {
  const {
    activeNav,
    setActiveNav,
    chats,
    daemonConnected,
    theme,
    toggleTheme,
    runningRunsByChat,
    cliAuthStatuses,
    cliAuthChecking,
    desktopPrefs,
    desktopShortcutError,
    pushToast,
  } = useAppStore();
  const [authPopoverOpen, setAuthPopoverOpen] = useState(false);
  const [desktopPopoverOpen, setDesktopPopoverOpen] = useState(false);

  const installedAuthItems = cliAuthStatuses.filter((i) => i.installed);
  const authIssueCount = installedAuthItems.filter(
    (i) => i.state === 'logged_out' || i.state === 'network_error',
  ).length;
  const hasNetworkAuthWarn = installedAuthItems.some(
    (i) => i.state === 'network_error',
  );
  const hasLoggedOutWarn = installedAuthItems.some(
    (i) => i.state === 'logged_out',
  );

  const totalUnread = chats.reduce((acc, c) => acc + (c.unreadCount || 0), 0);
  const totalRunning = Object.values(runningRunsByChat).reduce(
    (acc, ids) => acc + ids.length,
    0,
  );

  const items: Array<{
    id: NavTab;
    label: string;
    icon: typeof MessageSquare;
    badge?: number;
  }> = [
    {
      id: 'chats',
      label: '聊天',
      icon: MessageSquare,
      badge: totalUnread,
    },
    { id: 'contacts', label: '通讯录', icon: Users },
    { id: 'plugins', label: '插件中心', icon: Puzzle },
    { id: 'projects', label: '项目区', icon: FolderKanban },
  ];

  const handleAbortAll = async () => {
    try {
      const res = await api.abortAll();
      pushToast(`已急停终止 ${res.count} 个运行中任务`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '急停失败', 'error');
    }
  };

  return (
    <aside
      className="flex h-full w-16 shrink-0 flex-col items-center justify-between py-4 select-none app-drag-region"
      style={{ background: 'var(--bg-nav)', color: '#d4d4d4' }}
    >
      <div className="flex flex-col items-center gap-3 pt-4 app-no-drag">
        {/* Brand Avatar */}
        <div
          className="mb-2 flex h-9 w-9 items-center justify-center rounded-lg text-sm font-bold text-white shadow-sm"
          style={{ background: 'var(--accent-green)' }}
          title="WeAgent 多 Agent 协同工作台"
        >
          WA
        </div>

        {items.map((item) => {
          const Icon = item.icon;
          const active = activeNav === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setActiveNav(item.id)}
              className="relative flex h-11 w-11 flex-col items-center justify-center rounded-lg transition-colors cursor-pointer"
              style={{
                background: active ? 'var(--bg-nav-hover)' : 'transparent',
                color: active ? 'var(--accent-green)' : '#a3a3a3',
              }}
              title={item.label}
            >
              <Icon className="h-5 w-5" />
              <span className="mt-0.5 text-[10px] leading-none">
                {item.label}
              </span>
              {item.badge && item.badge > 0 ? (
                <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#fa5151] px-1 text-[10px] font-semibold text-white">
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center gap-3 app-no-drag">
        {totalRunning > 0 && (
          <button
            onClick={handleAbortAll}
            className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#fa5151] text-white shadow hover:opacity-90 cursor-pointer animate-pulse"
            title={`急停：终止全部 ${totalRunning} 个运行中任务`}
          >
            <OctagonX className="h-5 w-5" />
          </button>
        )}

        <button
          onClick={toggleTheme}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-400 hover:bg-white/10 hover:text-white cursor-pointer"
          title={theme === 'light' ? '切换深色模式' : '切换经典浅色模式'}
        >
          {theme === 'light' ? (
            <Moon className="h-4 w-4" />
          ) : (
            <Sun className="h-4 w-4" />
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setAuthPopoverOpen(false);
            setDesktopPopoverOpen((v) => !v);
          }}
          className="relative flex h-9 w-9 items-center justify-center rounded-lg text-neutral-400 hover:bg-white/10 hover:text-white cursor-pointer"
          title={
            desktopShortcutError
              ? `桌面提醒与快捷键（快捷键注册异常：${desktopShortcutError}）`
              : desktopPrefs.notificationsEnabled
                ? '桌面提醒与快捷键（点击配置）'
                : '桌面系统通知已静音（点击开启）'
          }
        >
          {desktopPrefs.notificationsEnabled ? (
            <Bell className="h-4 w-4" />
          ) : (
            <BellOff className="h-4 w-4 text-amber-400" />
          )}
          {(desktopShortcutError || !desktopPrefs.notificationsEnabled) && (
            <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-amber-500" />
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setDesktopPopoverOpen(false);
            setAuthPopoverOpen((v) => !v);
          }}
          className="relative flex h-9 w-9 items-center justify-center rounded-lg text-neutral-400 hover:bg-white/10 hover:text-white cursor-pointer"
          title={
            cliAuthChecking
              ? '正在拉取本机 CLI 登录状态...'
              : authIssueCount > 0
                ? `${authIssueCount} 个 CLI 登录状态需要关注（点击查看）`
                : '本机 CLI 登录状态正常（点击查看）'
          }
        >
          <KeyRound
            className={`h-4 w-4 ${cliAuthChecking ? 'animate-pulse text-[#07c160]' : ''}`}
          />
          {authIssueCount > 0 ? (
            <span
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-semibold text-white"
              style={{
                background: hasLoggedOutWarn
                  ? '#fa5151'
                  : hasNetworkAuthWarn
                    ? '#d97706'
                    : '#737373',
              }}
            >
              {authIssueCount}
            </span>
          ) : installedAuthItems.length > 0 ? (
            <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-[#07c160]" />
          ) : null}
        </button>

        <div
          className="flex flex-col items-center gap-1"
          title={
            daemonConnected
              ? '本地 Daemon 已连接 (127.0.0.1:4789)'
              : 'Daemon 未连接，正在重试...'
          }
        >
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              daemonConnected ? 'bg-[#07c160]' : 'bg-[#fa5151] animate-ping'
            }`}
          />
          <span className="text-[10px] text-neutral-400">
            {daemonConnected ? '在线' : '离线'}
          </span>
        </div>
      </div>

      <AuthStatusPopover
        open={authPopoverOpen}
        onClose={() => setAuthPopoverOpen(false)}
      />
      <DesktopSettingsPopover
        open={desktopPopoverOpen}
        onClose={() => setDesktopPopoverOpen(false)}
      />
    </aside>
  );
}
