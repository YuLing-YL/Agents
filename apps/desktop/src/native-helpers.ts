export type DesktopNotificationKind =
  | 'approval'
  | 'handoff_approval'
  | 'task_complete'
  | 'task_error'
  | 'info';

export interface DesktopNotificationPayload {
  id?: string;
  kind: DesktopNotificationKind;
  title: string;
  body: string;
  chatId?: string;
  messageId?: string;
  urgent?: boolean;
  force?: boolean;
}

export interface DesktopStatusPayload {
  unreadCount: number;
  pendingApprovalCount: number;
  pendingApprovalChatId?: string | null;
  runningCount: number;
  daemonConnected: boolean;
}

export interface TrayStatusState extends DesktopStatusPayload {
  globalShortcut: string;
  shortcutRegistered: boolean;
  notificationsEnabled: boolean;
}

export function computeDockBadgeCount(
  status: Pick<DesktopStatusPayload, 'unreadCount' | 'pendingApprovalCount'>,
): number {
  const unread = Math.max(0, Math.floor(Number(status.unreadCount) || 0));
  const pending = Math.max(0, Math.floor(Number(status.pendingApprovalCount) || 0));
  return Math.max(unread, pending);
}

export function formatTrayTitle(
  status: Pick<
    DesktopStatusPayload,
    'unreadCount' | 'pendingApprovalCount' | 'runningCount'
  >,
): string {
  const pending = Math.max(0, Math.floor(Number(status.pendingApprovalCount) || 0));
  const unread = Math.max(0, Math.floor(Number(status.unreadCount) || 0));
  const running = Math.max(0, Math.floor(Number(status.runningCount) || 0));

  const unreadLabel = unread > 99 ? '99+' : String(unread);
  if (pending > 0 && unread > 0) {
    return ` ⚠${pending} · ${unreadLabel}`;
  }
  if (pending > 0) {
    return ` ⚠${pending}`;
  }
  if (unread > 0) {
    return ` ${unreadLabel}`;
  }
  if (running > 0) {
    return ` ⏳${running}`;
  }
  return '';
}

export function formatTrayTooltip(status: TrayStatusState): string {
  const lines = [
    `WeAgent (${status.daemonConnected ? 'Daemon 在线' : 'Daemon 离线'})`,
  ];
  const details: string[] = [];
  if (status.pendingApprovalCount > 0) {
    details.push(`待审批 ${status.pendingApprovalCount}`);
  }
  if (status.unreadCount > 0) {
    details.push(`未读 ${status.unreadCount}`);
  }
  if (status.runningCount > 0) {
    details.push(`运行中 ${status.runningCount}`);
  }
  if (details.length > 0) {
    lines.push(details.join(' · '));
  } else {
    lines.push('暂无待处理通知');
  }
  if (status.globalShortcut) {
    lines.push(
      `快捷键: ${status.globalShortcut}${status.shortcutRegistered ? '' : ' (未注册)'}`,
    );
  }
  return lines.join('\n');
}

export class NotificationDeduper {
  private readonly cooldownMs: number;
  private readonly seen = new Map<string, number>();

  constructor(cooldownMs = 4000) {
    this.cooldownMs = cooldownMs;
  }

  shouldNotify(
    payload: Pick<DesktopNotificationPayload, 'id' | 'kind' | 'chatId' | 'title' | 'force'>,
    now = Date.now(),
  ): boolean {
    if (payload.force) return true;

    for (const [k, ts] of this.seen.entries()) {
      if (now - ts >= this.cooldownMs) {
        this.seen.delete(k);
      }
    }

    const key = `${payload.kind}:${payload.chatId || ''}:${payload.id || payload.title}`;
    const last = this.seen.get(key);
    if (last !== undefined && now - last < this.cooldownMs) {
      return false;
    }
    this.seen.set(key, now);
    return true;
  }

  clear(): void {
    this.seen.clear();
  }
}
