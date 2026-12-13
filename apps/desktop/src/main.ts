import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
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

async function isDaemonHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${DAEMON_URL}/api/health`);
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureDaemonRunning(): Promise<void> {
  if (await isDaemonHealthy()) return;

  const daemonEntry = path.resolve(
    __dirname,
    '../../daemon/dist/index.js',
  );
  if (!fs.existsSync(daemonEntry)) {
    console.warn('[desktop] daemon entry not found at:', daemonEntry);
    return;
  }

  const nodeBin =
    process.env.WEAGENT_NODE_PATH ||
    (fs.existsSync('/usr/local/bin/node') ? '/usr/local/bin/node' : 'node');

  managedDaemonProc = spawn(nodeBin, [daemonEntry], {
    env: {
      ...process.env,
      WEAGENT_PORT: String(DAEMON_PORT),
    },
    stdio: 'ignore',
  });

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await isDaemonHealthy()) return;
    await new Promise((r) => setTimeout(r, 250));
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
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  await ensureDaemonRunning();
  createMainWindow();
  tray = createAppTray(
    () => mainWindow,
    () => {
      isQuitting = true;
      app.quit();
    },
  );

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
