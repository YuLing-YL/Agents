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
      if (part.length === 1) return part.toUpperCase();
      return part[0].toUpperCase() + part.slice(1);
    })
    .join('+');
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
