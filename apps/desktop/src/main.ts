import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, shell, type Tray } from 'electron';
import { createAppTray } from './tray.js';

const DAEMON_PORT = Number(process.env.WEAGENT_PORT || 4789);
const DAEMON_URL = `http://127.0.0.1:${DAEMON_PORT}`;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let managedDaemonProc: ChildProcess | null = null;
let isQuitting = false;
let daemonStartedAt = 0;
let consecutiveFailures = 0;
let restartTimer: NodeJS.Timeout | null = null;
let restartingDaemon = false;
let ensurePromise: Promise<boolean> | null = null;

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

function createMainWindow(): void {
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
  });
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
  registerIpcHandlers();
  await ensureDaemonRunning();
  createMainWindow();
  tray = createAppTray(() => mainWindow, {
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
  });

  app.on('activate', () => {
    if (mainWindow) {
      mainWindow.show();
    } else {
      createMainWindow();
    }
  });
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
  tray?.destroy();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
