import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopNotificationPayload,
  DesktopStatusPayload,
} from './native-helpers.js';
import type { DesktopPreferences } from './settings.js';

export interface DesktopNavigationTarget {
  chatId: string;
  messageId?: string;
}

export interface DesktopPreferencesState {
  preferences: DesktopPreferences;
  shortcutRegistered: boolean;
  shortcutError: string | null;
  rejectedShortcut?: string | null;
  platform: string;
}

contextBridge.exposeInMainWorld('weagentDesktop', {
  isElectron: true,
  pickDirectory: () =>
    ipcRenderer.invoke('weagent:pickDirectory') as Promise<string | null>,
  openInFinder: (targetPath: string) =>
    ipcRenderer.invoke('weagent:openInFinder', targetPath) as Promise<void>,
  setBadgeCount: (count: number) =>
    ipcRenderer.invoke('weagent:setBadgeCount', count) as Promise<void>,
  syncDesktopStatus: (status: DesktopStatusPayload) =>
    ipcRenderer.invoke('weagent:syncDesktopStatus', status) as Promise<void>,
  notify: (payload: DesktopNotificationPayload) =>
    ipcRenderer.invoke('weagent:notify', payload) as Promise<boolean>,
  getDesktopPreferences: () =>
    ipcRenderer.invoke(
      'weagent:getDesktopPreferences',
    ) as Promise<DesktopPreferencesState>,
  updateDesktopPreferences: (patch: Partial<DesktopPreferences>) =>
    ipcRenderer.invoke(
      'weagent:updateDesktopPreferences',
      patch,
    ) as Promise<DesktopPreferencesState>,
  sendTestNotification: () =>
    ipcRenderer.invoke('weagent:sendTestNotification') as Promise<boolean>,
  focusWindow: () =>
    ipcRenderer.invoke('weagent:focusWindow') as Promise<void>,
  restartDaemon: () =>
    ipcRenderer.invoke('weagent:restartDaemon') as Promise<boolean>,
  openDaemonLog: () =>
    ipcRenderer.invoke('weagent:openDaemonLog') as Promise<void>,
  onNavigateToChat: (cb: (target: DesktopNavigationTarget) => void) => {
    const listener = (
      _event: unknown,
      target: DesktopNavigationTarget,
    ) => {
      if (target?.chatId) cb(target);
    };
    ipcRenderer.on('weagent:navigateToChat', listener);
    return () => {
      ipcRenderer.removeListener('weagent:navigateToChat', listener);
    };
  },
  onPreferencesChanged: (cb: (state: DesktopPreferencesState) => void) => {
    const listener = (
      _event: unknown,
      state: DesktopPreferencesState,
    ) => {
      if (state?.preferences) cb(state);
    };
    ipcRenderer.on('weagent:preferencesChanged', listener);
    return () => {
      ipcRenderer.removeListener('weagent:preferencesChanged', listener);
    };
  },
});
