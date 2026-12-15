import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface DesktopPreferences {
  globalShortcut: string;
  notificationsEnabled: boolean;
  notifyOnApproval: boolean;
  notifyOnTaskComplete: boolean;
  notifyOnTaskError: boolean;
  notifyOnlyWhenUnfocused: boolean;
  notificationSound: boolean;
}

export const DEFAULT_DESKTOP_PREFERENCES: DesktopPreferences = {
  globalShortcut: 'CommandOrControl+Shift+Space',
  notificationsEnabled: true,
  notifyOnApproval: true,
  notifyOnTaskComplete: true,
  notifyOnTaskError: true,
  notifyOnlyWhenUnfocused: true,
  notificationSound: true,
};

export function normalizeAccelerator(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  return trimmed
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (
        lower === 'cmdorctrl' ||
        lower === 'commandorcontrol' ||
        lower === 'cmd' ||
        lower === 'command' ||
        lower === 'meta'
      ) {
        return 'CommandOrControl';
      }
      if (lower === 'ctrl' || lower === 'control') return 'Control';
      if (lower === 'opt' || lower === 'option' || lower === 'alt') return 'Alt';
      if (lower === 'shift') return 'Shift';
      if (lower === 'space') return 'Space';
      if (lower === 'esc' || lower === 'escape') return 'Escape';
      if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) return part.toUpperCase();
      if (part.length === 1) return part.toUpperCase();
      return part[0].toUpperCase() + part.slice(1);
    })
    .join('+');
}

const MODIFIER_TOKENS = new Set([
  'CommandOrControl',
  'Control',
  'Alt',
  'Shift',
  'Super',
]);

const MAC_RESERVED_SHORTCUTS: Record<string, string> = {
  'CommandOrControl+Shift+3': '与 macOS 系统全屏截图快捷键（Cmd+Shift+3）冲突',
  'CommandOrControl+Shift+4': '与 macOS 系统区域截图快捷键（Cmd+Shift+4）冲突',
  'CommandOrControl+Shift+5': '与 macOS 系统截图与录屏工具（Cmd+Shift+5）冲突',
  'CommandOrControl+Shift+6': '与 macOS 系统触控栏截图快捷键（Cmd+Shift+6）冲突',
  'CommandOrControl+Space': '与 macOS 聚焦搜索（Spotlight）快捷键冲突',
  'Control+Space': '与 macOS 输入法切换快捷键冲突',
  'CommandOrControl+Tab': '与 macOS 系统应用切换快捷键冲突',
  'CommandOrControl+Shift+Tab': '与 macOS 系统应用切换快捷键冲突',
  'CommandOrControl+Q': '与 macOS 系统退出应用快捷键（Cmd+Q）冲突',
  'CommandOrControl+W': '与 macOS 系统关闭窗口快捷键（Cmd+W）冲突',
  'CommandOrControl+H': '与 macOS 系统隐藏窗口快捷键（Cmd+H）冲突',
  'CommandOrControl+M': '与 macOS 系统最小化窗口快捷键（Cmd+M）冲突',
  'CommandOrControl+C': '与系统复制快捷键（Cmd+C）冲突',
  'CommandOrControl+V': '与系统粘贴快捷键（Cmd+V）冲突',
  'CommandOrControl+X': '与系统剪切快捷键（Cmd+X）冲突',
  'CommandOrControl+Z': '与系统撤销快捷键（Cmd+Z）冲突',
  'CommandOrControl+A': '与系统全选快捷键（Cmd+A）冲突',
  'CommandOrControl+Alt+Escape': '与 macOS 强制退出应用快捷键冲突',
};

export function detectReservedShortcutConflict(
  accelerator: string,
  platform: string = process.platform,
): string | null {
  const normalized = normalizeAccelerator(accelerator);
  if (!normalized) return null;

  const parts = normalized.split('+').filter(Boolean);
  const modifiers = parts.filter((p) => MODIFIER_TOKENS.has(p));
  const keys = parts.filter((p) => !MODIFIER_TOKENS.has(p));

  if (keys.length === 0) {
    return '快捷键缺少主键，请按下如 Cmd+Shift+Space 的组合键';
  }
  const hasPrimaryModifier = modifiers.some((m) => m !== 'Shift');
  const isFunctionKey = keys.length === 1 && /^F([1-9]|1[0-9]|2[0-4])$/.test(keys[0]);
  if (!hasPrimaryModifier && !isFunctionKey) {
    return '全局快捷键需包含 Cmd / Ctrl / Option 修饰键（或使用 F1-F24 功能键）';
  }

  if (platform === 'darwin') {
    const macReason = MAC_RESERVED_SHORTCUTS[normalized];
    if (macReason) return macReason;
  }

  return null;
}

export function getDesktopDataDir(dataDir?: string): string {
  return dataDir || process.env.WEAGENT_DATA_DIR || path.join(os.homedir(), '.weagent');
}

export function getDesktopSettingsPath(dataDir?: string): string {
  return path.join(getDesktopDataDir(dataDir), 'desktop-settings.json');
}

function sanitizePreferences(raw: unknown): DesktopPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_DESKTOP_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  return {
    globalShortcut:
      typeof obj.globalShortcut === 'string'
        ? normalizeAccelerator(obj.globalShortcut)
        : DEFAULT_DESKTOP_PREFERENCES.globalShortcut,
    notificationsEnabled:
      typeof obj.notificationsEnabled === 'boolean'
        ? obj.notificationsEnabled
        : DEFAULT_DESKTOP_PREFERENCES.notificationsEnabled,
    notifyOnApproval:
      typeof obj.notifyOnApproval === 'boolean'
        ? obj.notifyOnApproval
        : DEFAULT_DESKTOP_PREFERENCES.notifyOnApproval,
    notifyOnTaskComplete:
      typeof obj.notifyOnTaskComplete === 'boolean'
        ? obj.notifyOnTaskComplete
        : DEFAULT_DESKTOP_PREFERENCES.notifyOnTaskComplete,
    notifyOnTaskError:
      typeof obj.notifyOnTaskError === 'boolean'
        ? obj.notifyOnTaskError
        : DEFAULT_DESKTOP_PREFERENCES.notifyOnTaskError,
    notifyOnlyWhenUnfocused:
      typeof obj.notifyOnlyWhenUnfocused === 'boolean'
        ? obj.notifyOnlyWhenUnfocused
        : DEFAULT_DESKTOP_PREFERENCES.notifyOnlyWhenUnfocused,
    notificationSound:
      typeof obj.notificationSound === 'boolean'
        ? obj.notificationSound
        : DEFAULT_DESKTOP_PREFERENCES.notificationSound,
  };
}

export function loadDesktopPreferences(dataDir?: string): DesktopPreferences {
  const filePath = getDesktopSettingsPath(dataDir);
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_DESKTOP_PREFERENCES };
    }
    const content = fs.readFileSync(filePath, 'utf8');
    return sanitizePreferences(JSON.parse(content));
  } catch {
    return { ...DEFAULT_DESKTOP_PREFERENCES };
  }
}

export function saveDesktopPreferences(
  patch: Partial<DesktopPreferences>,
  dataDir?: string,
): DesktopPreferences {
  const current = loadDesktopPreferences(dataDir);
  const next = sanitizePreferences({
    ...current,
    ...patch,
    ...(patch.globalShortcut !== undefined
      ? { globalShortcut: normalizeAccelerator(patch.globalShortcut) }
      : {}),
  });

  const filePath = getDesktopSettingsPath(dataDir);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return next;
}
