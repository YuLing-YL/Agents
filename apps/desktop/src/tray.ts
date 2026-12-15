import {
  Menu,
  Tray,
  nativeImage,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from 'electron';
import {
  formatTrayTitle,
  formatTrayTooltip,
  type TrayStatusState,
} from './native-helpers.js';

// Minimal 16x16 template PNG icon (transparent with green-ish/monochrome dot)
const TRAY_ICON_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWUlEQVR42mNgGAXDFfz///8/A8MDhv8MDAwM////Z4AykABMDQwMDAz///8H2sCAzQCsLsDmAmwuQHYBLhcQcgGyC0i6gJgLSLeAmAuIuYCUC0aBgQAAABqVHQhQ3V8kAAAAAElFTkSuQmCC';

export interface AppTrayActions {
  onToggleWindow: () => void;
  onOpenPendingApproval: (chatId?: string | null) => void;
  onToggleNotifications: (enabled: boolean) => void;
  onQuit: () => void;
  onRestartDaemon: () => void;
  onOpenDaemonLog: () => void;
}

export interface AppTrayController {
  tray: Tray;
  updateStatus: (status: TrayStatusState) => void;
  destroy: () => void;
}

function buildMenuSignature(status: TrayStatusState): string {
  return JSON.stringify({
    d: status.daemonConnected,
    p: status.pendingApprovalCount,
    pc: status.pendingApprovalChatId || '',
    u: status.unreadCount,
    r: status.runningCount,
    s: status.globalShortcut,
    sr: status.shortcutRegistered,
    n: status.notificationsEnabled,
  });
}

function buildStatusSummaryLabel(status: TrayStatusState): string {
  const parts = [status.daemonConnected ? 'Daemon 在线' : 'Daemon 离线'];
  if (status.pendingApprovalCount > 0) {
    parts.push(`待审批 ${status.pendingApprovalCount}`);
  }
  if (status.unreadCount > 0) {
    parts.push(`未读 ${status.unreadCount}`);
  }
  if (status.runningCount > 0) {
    parts.push(`运行中 ${status.runningCount}`);
  }
  return parts.join(' · ');
}

export function createAppTray(
  getWindow: () => BrowserWindow | null,
  actions: AppTrayActions,
  initialStatus: TrayStatusState,
): AppTrayController {
  const icon = nativeImage.createFromDataURL(
    `data:image/png;base64,${TRAY_ICON_BASE64}`,
  );
  icon.setTemplateImage(true);
  const tray = new Tray(icon);

  let lastSignature = '';

  const rebuildMenu = (status: TrayStatusState) => {
    const template: MenuItemConstructorOptions[] = [
      {
        label: buildStatusSummaryLabel(status),
        enabled: false,
      },
      { type: 'separator' },
    ];

    if (status.pendingApprovalCount > 0) {
      template.push({
        label: `立即处理待审批 (${status.pendingApprovalCount})`,
        click: () => actions.onOpenPendingApproval(status.pendingApprovalChatId),
      });
    }

    template.push(
      {
        label: '显示 / 隐藏 WeAgent',
        ...(status.globalShortcut && status.shortcutRegistered
          ? { accelerator: status.globalShortcut }
          : {}),
        click: () => actions.onToggleWindow(),
      },
      {
        label: '启用桌面系统通知',
        type: 'checkbox',
        checked: status.notificationsEnabled,
        click: (menuItem) => actions.onToggleNotifications(menuItem.checked),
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
    );

    tray.setContextMenu(Menu.buildFromTemplate(template));
  };

  const updateStatus = (status: TrayStatusState) => {
    if (process.platform === 'darwin') {
      tray.setTitle(formatTrayTitle(status));
    }
    tray.setToolTip(formatTrayTooltip(status));

    const sig = buildMenuSignature(status);
    if (sig !== lastSignature) {
      lastSignature = sig;
      rebuildMenu(status);
    }
  };

  updateStatus(initialStatus);

  tray.on('click', () => {
    const win = getWindow();
    if (win) {
      if (win.isVisible()) {
        win.focus();
      } else {
        actions.onToggleWindow();
      }
    } else {
      actions.onToggleWindow();
    }
  });

  return {
    tray,
    updateStatus,
    destroy: () => {
      tray.destroy();
    },
  };
}
