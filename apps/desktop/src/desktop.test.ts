import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  NotificationDeduper,
  computeDockBadgeCount,
  formatTrayTitle,
  formatTrayTooltip,
} from './native-helpers.js';
import {
  DEFAULT_DESKTOP_PREFERENCES,
  detectReservedShortcutConflict,
  loadDesktopPreferences,
  normalizeAccelerator,
  saveDesktopPreferences,
} from './settings.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weagent-desktop-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('@weagent/desktop settings & native helpers', () => {
  it('normalizes accelerator shortcuts and persists preferences safely', () => {
    expect(normalizeAccelerator('cmd + shift + space')).toBe(
      'CommandOrControl+Shift+Space',
    );
    expect(normalizeAccelerator('ctrl+alt+w')).toBe('Control+Alt+W');
    expect(normalizeAccelerator('   ')).toBe('');

    const dir = createTempDir();
    expect(loadDesktopPreferences(dir)).toEqual(DEFAULT_DESKTOP_PREFERENCES);

    const saved = saveDesktopPreferences(
      {
        globalShortcut: 'cmd+option+w',
        notificationsEnabled: false,
        notificationSound: false,
      },
      dir,
    );
    expect(saved.globalShortcut).toBe('CommandOrControl+Alt+W');
    expect(saved.notificationsEnabled).toBe(false);
    expect(saved.notificationSound).toBe(false);
    expect(saved.notifyOnApproval).toBe(true);

    expect(loadDesktopPreferences(dir)).toEqual(saved);

    // Corrupted JSON safely falls back to defaults
    fs.writeFileSync(path.join(dir, 'desktop-settings.json'), '{broken json', 'utf8');
    expect(loadDesktopPreferences(dir)).toEqual(DEFAULT_DESKTOP_PREFERENCES);
  });

  it('detects macOS reserved system shortcuts such as Cmd+Shift+5 screenshot', () => {
    expect(
      detectReservedShortcutConflict('CommandOrControl+Shift+5', 'darwin'),
    ).toContain('截图');
    expect(
      detectReservedShortcutConflict('CommandOrControl+Space', 'darwin'),
    ).toContain('Spotlight');
    expect(
      detectReservedShortcutConflict('Control+Space', 'darwin'),
    ).toContain('输入法');
    expect(detectReservedShortcutConflict('Shift+A', 'darwin')).toContain(
      '修饰键',
    );
    expect(
      detectReservedShortcutConflict('CommandOrControl+Shift+Space', 'darwin'),
    ).toBeNull();
    expect(
      detectReservedShortcutConflict('CommandOrControl+Alt+W', 'darwin'),
    ).toBeNull();
  });

  it('computes Dock badge, tray title, and tooltip accurately', () => {
    expect(computeDockBadgeCount({ unreadCount: 3, pendingApprovalCount: 1 })).toBe(3);
    expect(computeDockBadgeCount({ unreadCount: 0, pendingApprovalCount: 2 })).toBe(2);
    expect(computeDockBadgeCount({ unreadCount: -1, pendingApprovalCount: 0 })).toBe(0);

    expect(
      formatTrayTitle({ unreadCount: 2, pendingApprovalCount: 1, runningCount: 1 }),
    ).toBe(' ⚠1 · 2');
    expect(
      formatTrayTitle({ unreadCount: 0, pendingApprovalCount: 2, runningCount: 0 }),
    ).toBe(' ⚠2');
    expect(
      formatTrayTitle({ unreadCount: 120, pendingApprovalCount: 0, runningCount: 0 }),
    ).toBe(' 99+');
    expect(
      formatTrayTitle({ unreadCount: 0, pendingApprovalCount: 0, runningCount: 3 }),
    ).toBe(' ⏳3');
    expect(
      formatTrayTitle({ unreadCount: 0, pendingApprovalCount: 0, runningCount: 0 }),
    ).toBe('');

    const tooltip = formatTrayTooltip({
      daemonConnected: true,
      pendingApprovalCount: 1,
      unreadCount: 4,
      runningCount: 2,
      globalShortcut: 'CommandOrControl+Shift+Space',
      shortcutRegistered: true,
      notificationsEnabled: true,
    });
    expect(tooltip).toContain('Daemon 在线');
    expect(tooltip).toContain('待审批 1 · 未读 4 · 运行中 2');
    expect(tooltip).toContain('CommandOrControl+Shift+Space');
  });

  it('deduplicates repeated notifications within cooldown while keeping distinct IDs and forced sends', () => {
    const deduper = new NotificationDeduper(4000);
    expect(
      deduper.shouldNotify(
        { id: 'apr_1', kind: 'approval', chatId: 'chat_1', title: '审批' },
        1000,
      ),
    ).toBe(true);
    // Duplicate within 4000ms
    expect(
      deduper.shouldNotify(
        { id: 'apr_1', kind: 'approval', chatId: 'chat_1', title: '审批' },
        2000,
      ),
    ).toBe(false);
    // Distinct approval id in same chat is NOT deduplicated
    expect(
      deduper.shouldNotify(
        { id: 'apr_2', kind: 'approval', chatId: 'chat_1', title: '审批' },
        2500,
      ),
    ).toBe(true);
    // Forced test notification bypasses deduper
    expect(
      deduper.shouldNotify(
        { id: 'apr_1', kind: 'approval', chatId: 'chat_1', title: '审批', force: true },
        2600,
      ),
    ).toBe(true);
    // Past cooldown
    expect(
      deduper.shouldNotify(
        { id: 'apr_1', kind: 'approval', chatId: 'chat_1', title: '审批' },
        5500,
      ),
    ).toBe(true);
  });
});
