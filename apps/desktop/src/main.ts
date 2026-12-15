import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  shell,
} from 'electron';
import {
  computeDockBadgeCount,
  type DesktopNotificationPayload,
  type DesktopStatusPayload,
  type TrayStatusState,
} from './native-helpers.js';
import { showDesktopNotification } from './notifications.js';
import {
  detectReservedShortcutConflict,
  loadDesktopPreferences,
  normalizeAccelerator,
  saveDesktopPreferences,
  type DesktopPreferences,
} from './settings.js';
import { createAppTray, type AppTrayController } from './tray.js';

const DAEMON_PORT = Number(process.env.WEAGENT_PORT || 4789);
const DAEMON_URL = `http://127.0.0.1:${DAEMON_PORT}`;

let mainWindow: BrowserWindow | null = null;
let trayController: AppTrayController | null = null;
let managedDaemonProc: ChildProcess | null = null;
let isQuitting = false;
let daemonStartedAt = 0;
let consecutiveFailures = 0;
let restartTimer: NodeJS.Timeout | null = null;
let restartingDaemon = false;
let ensurePromise: Promise<boolean> | null = null;

let preferences: DesktopPreferences = loadDesktopPreferences();
let shortcutRegistered = false;
let shortcutError: string | null = null;
let windowFinishedLoading = false;
let pendingNavigation: { chatId: string; messageId?: string } | null = null;
let latestStatus: DesktopStatusPayload = {
  unreadCount: 0,
  pendingApprovalCount: 0,
  pendingApprovalChatId: null,
  runningCount: 0,
  daemonConnected: false,
};

function getTrayStatusState(): TrayStatusState {
  return {
    ...latestStatus,
    globalShortcut: preferences.globalShortcut,
    shortcutRegistered,
    notificationsEnabled: preferences.notificationsEnabled,
  };
}

function getPreferencesResponse(
  overrides?: {
    shortcutError?: string | null;
    rejectedShortcut?: string | null;
  },
) {
  return {
    preferences,
    shortcutRegistered,
    shortcutError:
      overrides && overrides.shortcutError !== undefined
        ? overrides.shortcutError
        : shortcutError,
    rejectedShortcut: overrides?.rejectedShortcut ?? null,
    platform: process.platform,
  };
}

function getDaemonLogPath(): string {
  const dataDir =
    process.env.WEAGENT_DATA_DIR || path.join(os.homedir(), '.weagent');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  }
  return path.join(dataDir, 'daemon.log');
}

function appendDesktopLog(line: string): void {
  try {
    fs.appendFileSync(
      getDaemonLogPath(),
      `[${new Date().toISOString()}] [desktop] ${line}\n`,
      'utf8',
    );
  } catch {
    // ignore log failures
  }
}

function resolveNodeBinary(): string {
  const candidates = [
    process.env.WEAGENT_NODE_PATH,
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
  ].filter((c): c is string => Boolean(c));
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return 'node';
}

async function isDaemonHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${DAEMON_URL}/api/health`);
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureDaemonRunning(): Promise<boolean> {
  if (ensurePromise) return ensurePromise;

  ensurePromise = (async () => {
    if (await isDaemonHealthy()) return true;

    const daemonEntry = path.resolve(
      __dirname,
      '../../daemon/dist/index.js',
    );
    if (!fs.existsSync(daemonEntry)) {
      const msg = `daemon entry not found at: ${daemonEntry}`;
      console.warn('[desktop]', msg);
      appendDesktopLog(msg);
      return false;
    }

    const nodeBin = resolveNodeBinary();
    const logPath = getDaemonLogPath();
    const logFd = fs.openSync(logPath, 'a');
    let proc: ChildProcess;

    try {
      proc = spawn(nodeBin, [daemonEntry], {
        env: {
          ...process.env,
          WEAGENT_PORT: String(DAEMON_PORT),
        },
        stdio: ['ignore', logFd, logFd],
      });
    } finally {
      try {
        fs.closeSync(logFd);
      } catch {
        // ignore close failure
      }
    }

    managedDaemonProc = proc;
    daemonStartedAt = Date.now();
    appendDesktopLog(`spawned daemon pid=${proc.pid ?? 'unknown'} via ${nodeBin}`);

    proc.on('exit', (code, signal) => {
      if (managedDaemonProc === proc) {
        managedDaemonProc = null;
      }
      if (isQuitting || restartingDaemon) return;

      const uptime = Date.now() - daemonStartedAt;
      if (uptime > 30_000) {
        consecutiveFailures = 0;
      } else {
        consecutiveFailures += 1;
      }

      const exitMsg = `daemon exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'}, uptimeMs=${uptime}, failures=${consecutiveFailures})`;
      console.warn('[desktop]', exitMsg);
      appendDesktopLog(exitMsg);

      if (consecutiveFailures <= 10) {
        const delayMs = Math.min(
          1000 * 2 ** Math.max(0, consecutiveFailures - 1),
          15_000,
        );
        if (restartTimer) clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (!isQuitting && !restartingDaemon) {
            void ensureDaemonRunning();
          }
        }, delayMs);
      }
    });

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (await isDaemonHealthy()) {
        consecutiveFailures = 0;
        return true;
      }
      if (proc.exitCode !== null) {
        return false;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  })().finally(() => {
    ensurePromise = null;
  });

  return ensurePromise;
}

async function restartDaemon(): Promise<boolean> {
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  restartingDaemon = true;
  consecutiveFailures = 0;
  try {
    const proc = managedDaemonProc;
    managedDaemonProc = null;
    if (proc && proc.exitCode === null && !proc.killed) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(killTimer);
          resolve();
        };
        proc.once('exit', finish);
        proc.kill('SIGTERM');
        const killTimer = setTimeout(() => {
          try {
            if (proc.exitCode === null) proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          finish();
        }, 2000);
      });
    }
    return await ensureDaemonRunning();
  } finally {
    restartingDaemon = false;
  }
}

function showAndFocusMainWindow(): void {
  if (!mainWindow) {
    createMainWindow();
  }
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  if (process.platform === 'darwin') {
    app.focus({ steal: true });
  }
  mainWindow.focus();
}

function toggleMainWindow(): void {
  if (!mainWindow) {
    showAndFocusMainWindow();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
    return;
  }
  showAndFocusMainWindow();
}

function navigateToChat(chatId: string, messageId?: string): void {
  showAndFocusMainWindow();
  const target = { chatId, ...(messageId ? { messageId } : {}) };
  if (mainWindow && windowFinishedLoading) {
    mainWindow.webContents.send('weagent:navigateToChat', target);
  } else {
    pendingNavigation = target;
  }
}

function applyGlobalShortcut(accelerator: string): {
  ok: boolean;
  registeredAccelerator: string;
  error?: string;
} {
  globalShortcut.unregisterAll();
  const trimmed = normalizeAccelerator(accelerator);
  if (!trimmed) {
    shortcutRegistered = false;
    shortcutError = null;
    return { ok: true, registeredAccelerator: '' };
  }

  const conflict = detectReservedShortcutConflict(trimmed);
  if (conflict) {
    shortcutRegistered = false;
    shortcutError = conflict;
    return {
      ok: false,
      registeredAccelerator: '',
      error: conflict,
    };
  }

  try {
    const ok = globalShortcut.register(trimmed, () => {
      toggleMainWindow();
    });
    shortcutRegistered = ok;
    shortcutError = ok
      ? null
      : `快捷键 ${trimmed} 注册失败，可能已被其他应用占用`;
    return {
      ok,
      registeredAccelerator: ok ? trimmed : '',
      ...(shortcutError ? { error: shortcutError } : {}),
    };
  } catch (err) {
    shortcutRegistered = false;
    shortcutError =
      err instanceof Error ? err.message : `快捷键 ${trimmed} 格式无效`;
    return {
      ok: false,
      registeredAccelerator: '',
      error: shortcutError,
    };
  }
}

function syncNativeIndicators(): void {
  if (process.platform === 'darwin') {
    app.setBadgeCount(computeDockBadgeCount(latestStatus));
  }
  trayController?.updateStatus(getTrayStatusState());
}

function createMainWindow(): void {
  windowFinishedLoading = false;
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#f5f5f5',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.on('did-finish-load', () => {
    windowFinishedLoading = true;
    if (pendingNavigation && mainWindow) {
      const target = pendingNavigation;
      pendingNavigation = null;
      mainWindow.webContents.send('weagent:navigateToChat', target);
    }
  });

  const devUrl = process.env.WEAGENT_DEV_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    const webIndex = path.resolve(__dirname, '../../web/dist/index.html');
    void mainWindow.loadURL(pathToFileURL(webIndex).toString());
  }

  mainWindow.on('close', (e) => {
    if (!isQuitting && process.platform === 'darwin') {
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    windowFinishedLoading = false;
  });
}

function isWindowFocused(): boolean {
  return Boolean(
    mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      mainWindow.isFocused(),
  );
}

function registerIpcHandlers(): void {
  ipcMain.handle('weagent:pickDirectory', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择本地项目或插件目录',
    });
    return res.canceled ? null : res.filePaths[0] || null;
  });

  ipcMain.handle(
    'weagent:openInFinder',
    async (_event, targetPath: string) => {
      if (targetPath) {
        await shell.openPath(targetPath);
      }
    },
  );

  ipcMain.handle('weagent:setBadgeCount', async (_event, count: number) => {
    if (process.platform === 'darwin') {
      app.setBadgeCount(Math.max(0, Number(count) || 0));
    }
  });

  ipcMain.handle(
    'weagent:syncDesktopStatus',
    async (_event, status: DesktopStatusPayload) => {
      latestStatus = {
        unreadCount: Math.max(0, Number(status?.unreadCount) || 0),
        pendingApprovalCount: Math.max(
          0,
          Number(status?.pendingApprovalCount) || 0,
        ),
        pendingApprovalChatId: status?.pendingApprovalChatId || null,
        runningCount: Math.max(0, Number(status?.runningCount) || 0),
        daemonConnected: Boolean(status?.daemonConnected),
      };
      syncNativeIndicators();
    },
  );

  ipcMain.handle(
    'weagent:notify',
    async (_event, payload: DesktopNotificationPayload) => {
      if (!payload) return false;
      if (!payload.force && !preferences.notificationsEnabled) {
        return false;
      }
      const focused = isWindowFocused();
      const isUrgentApproval =
        payload.kind === 'approval' || payload.kind === 'handoff_approval';
      if (
        !payload.force &&
        preferences.notifyOnlyWhenUnfocused &&
        focused &&
        !isUrgentApproval
      ) {
        return false;
      }

      const shown = showDesktopNotification(payload, {
        soundEnabled: preferences.notificationSound,
        onClick: () => {
          if (payload.chatId) {
            navigateToChat(payload.chatId, payload.messageId);
          } else {
            showAndFocusMainWindow();
          }
        },
      });

      if (shown && !focused && process.platform === 'darwin') {
        app.dock?.bounce(payload.urgent ? 'critical' : 'informational');
      }
      return shown;
    },
  );

  ipcMain.handle('weagent:getDesktopPreferences', async () =>
    getPreferencesResponse(),
  );

  ipcMain.handle(
    'weagent:updateDesktopPreferences',
    async (_event, patch: Partial<DesktopPreferences>) => {
      const prevShortcut = preferences.globalShortcut;
      const safePatch: Partial<DesktopPreferences> = { ...(patch || {}) };

      if (safePatch.globalShortcut !== undefined) {
        const normalized = normalizeAccelerator(safePatch.globalShortcut);
        if (normalized !== prevShortcut) {
          if (normalized) {
            const conflict = detectReservedShortcutConflict(normalized);
            if (conflict) {
              return getPreferencesResponse({
                shortcutError: conflict,
                rejectedShortcut: normalized,
              });
            }
            const regRes = applyGlobalShortcut(normalized);
            if (!regRes.ok) {
              // Restore previous working shortcut without overwriting persisted preferences
              if (prevShortcut) {
                applyGlobalShortcut(prevShortcut);
              }
              return getPreferencesResponse({
                shortcutError:
                  regRes.error || `快捷键 ${normalized} 已被其他应用占用`,
                rejectedShortcut: normalized,
              });
            }
          } else {
            applyGlobalShortcut('');
          }
        }
        safePatch.globalShortcut = normalized;
      }

      preferences = saveDesktopPreferences(safePatch);
      syncNativeIndicators();
      const nextResp = getPreferencesResponse();
      mainWindow?.webContents.send('weagent:preferencesChanged', nextResp);
      return nextResp;
    },
  );

  ipcMain.handle('weagent:sendTestNotification', async () =>
    showDesktopNotification(
      {
        kind: 'info',
        title: 'WeAgent 桌面通知测试',
        body: '点击此通知可立即拉起并聚焦 WeAgent 主窗口。',
        force: true,
      },
      {
        soundEnabled: preferences.notificationSound,
        onClick: () => showAndFocusMainWindow(),
      },
    ),
  );

  ipcMain.handle('weagent:focusWindow', async () => {
    showAndFocusMainWindow();
  });

  ipcMain.handle('weagent:restartDaemon', async () => restartDaemon());

  ipcMain.handle('weagent:openDaemonLog', async () => {
    const logPath = getDaemonLogPath();
    if (!fs.existsSync(logPath)) {
      fs.writeFileSync(logPath, '');
    }
    await shell.openPath(logPath);
  });
}

app.whenReady().then(async () => {
  preferences = loadDesktopPreferences();
  applyGlobalShortcut(preferences.globalShortcut);
  registerIpcHandlers();
  await ensureDaemonRunning();
  createMainWindow();
  trayController = createAppTray(
    () => mainWindow,
    {
      onToggleWindow: () => toggleMainWindow(),
      onOpenPendingApproval: (chatId) => {
        if (chatId) {
          navigateToChat(chatId);
        } else {
          showAndFocusMainWindow();
        }
      },
      onToggleNotifications: (enabled) => {
        preferences = saveDesktopPreferences({ notificationsEnabled: enabled });
        syncNativeIndicators();
        mainWindow?.webContents.send(
          'weagent:preferencesChanged',
          getPreferencesResponse(),
        );
      },
      onQuit: () => {
        isQuitting = true;
        app.quit();
      },
      onRestartDaemon: () => {
        void restartDaemon();
      },
      onOpenDaemonLog: () => {
        const logPath = getDaemonLogPath();
        if (!fs.existsSync(logPath)) {
          fs.writeFileSync(logPath, '');
        }
        void shell.openPath(logPath);
      },
    },
    getTrayStatusState(),
  );

  app.on('activate', () => {
    showAndFocusMainWindow();
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('before-quit', () => {
  isQuitting = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (managedDaemonProc && !managedDaemonProc.killed) {
    managedDaemonProc.kill('SIGTERM');
  }
  trayController?.destroy();
  trayController = null;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
