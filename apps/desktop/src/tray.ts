import { Menu, Tray, nativeImage, type BrowserWindow } from 'electron';

// Minimal 16x16 template PNG icon (transparent with green-ish/monochrome dot)
const TRAY_ICON_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWUlEQVR42mNgGAXDFfz///8/A8MDhv8MDAwM////Z4AykABMDQwMDAz///8H2sCAzQCsLsDmAmwuQHYBLhcQcgGyC0i6gJgLSLeAmAuIuYCUC0aBgQAAABqVHQhQ3V8kAAAAAElFTkSuQmCC';

export interface AppTrayActions {
  onQuit: () => void;
  onRestartDaemon: () => void;
  onOpenDaemonLog: () => void;
}

export function createAppTray(
  getWindow: () => BrowserWindow | null,
  actions: AppTrayActions,
): Tray {
  const icon = nativeImage.createFromDataURL(
    `data:image/png;base64,${TRAY_ICON_BASE64}`,
  );
  icon.setTemplateImage(true);
  const tray = new Tray(icon);
  tray.setToolTip('WeAgent 多 Agent 协同工作台');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示 WeAgent 主窗口',
      click: () => {
        const win = getWindow();
        if (win) {
          win.show();
          win.focus();
        }
      },
    },
    { type: 'separator' },
    {
      label: '重启本地 Daemon 服务',
      click: () => actions.onRestartDaemon(),
    },
    {
      label: '查看 Daemon 运行日志',
      click: () => actions.onOpenDaemonLog(),
    },
    { type: 'separator' },
    {
      label: '退出 WeAgent',
      click: () => actions.onQuit(),
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('click', () => {
    const win = getWindow();
    if (win) {
      if (win.isVisible()) win.focus();
      else win.show();
    }
  });

  return tray;
}
