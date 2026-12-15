import type { MessageBlock, UnifiedEvent } from '@weagent/shared';
import type {
  DesktopNotificationPayload,
  DesktopPreferences,
} from '../types/desktop';

export const DEFAULT_WEB_NOTIFICATION_PREFS: DesktopPreferences = {
  globalShortcut: 'CommandOrControl+Shift+Space',
  notificationsEnabled: true,
  notifyOnApproval: true,
  notifyOnTaskComplete: true,
  notifyOnTaskError: true,
  notifyOnlyWhenUnfocused: true,
  notificationSound: true,
};

const WEB_PREFS_STORAGE_KEY = 'weagent_desktop_notification_prefs_v1';

export function loadWebNotificationPrefs(): DesktopPreferences {
  if (typeof localStorage === 'undefined') {
    return { ...DEFAULT_WEB_NOTIFICATION_PREFS };
  }
  try {
    const raw = localStorage.getItem(WEB_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WEB_NOTIFICATION_PREFS };
    const parsed = JSON.parse(raw) as Partial<DesktopPreferences>;
    return {
      ...DEFAULT_WEB_NOTIFICATION_PREFS,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_WEB_NOTIFICATION_PREFS };
  }
}

export function saveWebNotificationPrefs(
  patch: Partial<DesktopPreferences>,
): DesktopPreferences {
  const next = {
    ...loadWebNotificationPrefs(),
    ...patch,
  };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(WEB_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  return next;
}

export function extractMessagePreview(
  blocks: MessageBlock[],
  maxLen = 96,
): string {
  const text = blocks
    .filter((b): b is Extract<MessageBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '点击查看详细回复';
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export interface NotificationEvalContext {
  prefs: DesktopPreferences;
  windowFocused: boolean;
  activeNav: string;
  activeChatId: string | null;
  chatTitle?: string;
  agentName?: string;
}

export function evaluateNotificationForEvent(
  event: UnifiedEvent,
  ctx: NotificationEvalContext,
): DesktopNotificationPayload | null {
  const { prefs, windowFocused, activeNav, activeChatId } = ctx;
  if (!prefs.notificationsEnabled) return null;

  const chatLabel = ctx.chatTitle || 'WeAgent 对话';
  const agentLabel = ctx.agentName || 'Agent';

  if (event.type === 'approval_required') {
    if (!prefs.notifyOnApproval) return null;
    const isViewingTarget =
      windowFocused && activeNav === 'chats' && activeChatId === event.chatId;
    if (isViewingTarget) return null;

    return {
      id: event.approval.approvalId,
      kind: 'approval',
      title: `需要审批：${chatLabel}`,
      body: `${agentLabel} 请求执行「${event.approval.title}」`,
      chatId: event.chatId,
      messageId: event.messageId,
      urgent: true,
    };
  }

  if (
    event.type === 'handoff_created' &&
    event.handoff.status === 'pending_approval'
  ) {
    if (!prefs.notifyOnApproval) return null;
    const isViewingTarget =
      windowFocused && activeNav === 'chats' && activeChatId === event.chatId;
    if (isViewingTarget) return null;

    const preview = event.handoff.summary.replace(/\s+/g, ' ').trim();
    return {
      id: event.handoff.handoffId,
      kind: 'handoff_approval',
      title: `待审核交接：${chatLabel}`,
      body: `${event.handoff.fromAgentName || agentLabel} 申请交接给 ${event.handoff.toAgentName || '下一位成员'}${preview ? `：${preview.slice(0, 64)}` : ''}`,
      chatId: event.chatId,
      messageId: event.messageId,
      urgent: true,
    };
  }

  if (event.type === 'external_handoff_required') {
    if (!prefs.notifyOnApproval) return null;
    const isViewingTarget =
      windowFocused && activeNav === 'chats' && activeChatId === event.chatId;
    if (isViewingTarget) return null;

    return {
      id: event.handoff.handoffId,
      kind: 'approval',
      title: `等待外部确认：${chatLabel}`,
      body: `${event.handoff.appName} 需要您完成交互并确认回传`,
      chatId: event.chatId,
      messageId: event.messageId,
      urgent: true,
    };
  }

  if (
    event.type === 'message_completed' &&
    event.message.senderType === 'agent'
  ) {
    if (!prefs.notifyOnTaskComplete) return null;
    if (prefs.notifyOnlyWhenUnfocused && windowFocused) return null;

    return {
      id: event.message.id,
      kind: 'task_complete',
      title: `任务已完成：${chatLabel}`,
      body: `${agentLabel}：${extractMessagePreview(event.message.blocks)}`,
      chatId: event.chatId,
      messageId: event.message.id,
      urgent: false,
    };
  }

  if (event.type === 'run_error') {
    if (!prefs.notifyOnTaskError) return null;
    if (prefs.notifyOnlyWhenUnfocused && windowFocused) return null;

    const errText = event.error.replace(/\s+/g, ' ').trim().slice(0, 96);
    return {
      id: event.runId,
      kind: 'task_error',
      title: `执行出错：${chatLabel}`,
      body: `${agentLabel}：${errText || '执行失败，请点击查看详情'}`,
      chatId: event.chatId,
      messageId: event.messageId,
      urgent: false,
    };
  }

  return null;
}

export async function dispatchDesktopNotification(
  payload: DesktopNotificationPayload,
  onWebClick?: (payload: DesktopNotificationPayload) => void,
): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  if (window.weagentDesktop?.notify) {
    try {
      return await window.weagentDesktop.notify(payload);
    } catch {
      return false;
    }
  }

  if (
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    const notif = new Notification(payload.title, {
      body: payload.body,
      tag: payload.id || `${payload.kind}:${payload.chatId || ''}`,
    });
    notif.onclick = () => {
      window.focus();
      onWebClick?.(payload);
      notif.close();
    };
    return true;
  }

  return false;
}
