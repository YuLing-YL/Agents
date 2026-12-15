export interface DesktopPreferences {
  globalShortcut: string;
  notificationsEnabled: boolean;
  notifyOnApproval: boolean;
  notifyOnTaskComplete: boolean;
  notifyOnTaskError: boolean;
  notifyOnlyWhenUnfocused: boolean;
  notificationSound: boolean;
}

export interface DesktopPreferencesState {
  preferences: DesktopPreferences;
  shortcutRegistered: boolean;
  shortcutError: string | null;
  rejectedShortcut?: string | null;
  platform: string;
}

export interface DesktopStatusPayload {
  unreadCount: number;
  pendingApprovalCount: number;
  pendingApprovalChatId?: string | null;
  runningCount: number;
  daemonConnected: boolean;
}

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

export interface DesktopNavigationTarget {
  chatId: string;
  messageId?: string;
}

export interface WeAgentDesktopBridge {
  isElectron: boolean;
  pickDirectory: () => Promise<string | null>;
  openInFinder: (targetPath: string) => Promise<void>;
  setBadgeCount: (count: number) => Promise<void>;
  syncDesktopStatus?: (status: DesktopStatusPayload) => Promise<void>;
  notify?: (payload: DesktopNotificationPayload) => Promise<boolean>;
  getDesktopPreferences?: () => Promise<DesktopPreferencesState>;
  updateDesktopPreferences?: (
    patch: Partial<DesktopPreferences>,
  ) => Promise<DesktopPreferencesState>;
  sendTestNotification?: () => Promise<boolean>;
  focusWindow?: () => Promise<void>;
  restartDaemon?: () => Promise<boolean>;
  openDaemonLog?: () => Promise<void>;
  onNavigateToChat?: (
    cb: (target: DesktopNavigationTarget) => void,
  ) => () => void;
  onPreferencesChanged?: (
    cb: (state: DesktopPreferencesState) => void,
  ) => () => void;
}

declare global {
  interface Window {
    weagentDesktop?: WeAgentDesktopBridge;
  }
}

export {};
