export interface KeyEventLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export interface ShortcutParseResult {
  accelerator: string | null;
  isModifierOnly: boolean;
  error?: string;
}

const MODIFIER_KEYS = new Set([
  'Meta',
  'Control',
  'Alt',
  'Shift',
  'OS',
  'CapsLock',
]);

const CODE_TO_KEY: Record<string, string> = {
  Space: 'Space',
  Enter: 'Return',
  Tab: 'Tab',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Delete: 'Delete',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

function resolveMainKeyFromEvent(e: KeyEventLike): string | null {
  if (e.code) {
    if (/^Key([A-Z])$/.test(e.code)) {
      return e.code.slice(3);
    }
    if (/^Digit([0-9])$/.test(e.code)) {
      return e.code.slice(5);
    }
    if (/^Numpad([0-9])$/.test(e.code)) {
      return e.code.slice(6);
    }
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) {
      return e.code;
    }
    if (CODE_TO_KEY[e.code]) {
      return CODE_TO_KEY[e.code];
    }
  }

  const raw = (e.key || '').trim();
  if (!raw || raw === 'Dead' || raw === 'Process' || raw === 'Unidentified') {
    return null;
  }
  if (raw === ' ') return 'Space';
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toUpperCase();
  if (raw.length === 1 && /^[a-z0-9]$/i.test(raw)) return raw.toUpperCase();
  return null;
}

export function keyboardEventToAccelerator(
  e: KeyEventLike,
  isMac: boolean = typeof navigator !== 'undefined' &&
    /mac/i.test(navigator.platform || navigator.userAgent),
): ShortcutParseResult {
  if (MODIFIER_KEYS.has(e.key)) {
    return { accelerator: null, isModifierOnly: true };
  }

  const mainKey = resolveMainKeyFromEvent(e);
  if (!mainKey) {
    return {
      accelerator: null,
      isModifierOnly: false,
      error: '暂不支持该按键作为全局快捷键主按键',
    };
  }

  const modifiers: string[] = [];
  if (isMac) {
    if (e.metaKey) modifiers.push('CommandOrControl');
    if (e.ctrlKey) modifiers.push('Control');
  } else {
    if (e.ctrlKey || e.metaKey) modifiers.push('CommandOrControl');
  }
  if (e.altKey) modifiers.push('Alt');
  if (e.shiftKey) modifiers.push('Shift');

  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(mainKey);
  const hasPrimaryModifier = isMac
    ? e.metaKey || e.ctrlKey || e.altKey
    : e.ctrlKey || e.metaKey || e.altKey;

  if (!hasPrimaryModifier && !isFunctionKey) {
    return {
      accelerator: null,
      isModifierOnly: false,
      error: isMac
        ? '请至少搭配 Cmd / Ctrl / Option 修饰键（或使用 F1-F12）'
        : '请至少搭配 Ctrl / Alt 修饰键（或使用 F1-F12）',
    };
  }

  return {
    accelerator: [...modifiers, mainKey].join('+'),
    isModifierOnly: false,
  };
}

export function formatAcceleratorForDisplay(
  acc: string,
  isMac: boolean = typeof navigator !== 'undefined' &&
    /mac/i.test(navigator.platform || navigator.userAgent),
): string {
  if (!acc.trim()) return '已禁用';
  const parts = acc
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);

  return parts
    .map((part) => {
      if (part === 'CommandOrControl') return isMac ? '⌘' : 'Ctrl';
      if (part === 'Control') return isMac ? '⌃' : 'Ctrl';
      if (part === 'Alt') return isMac ? '⌥' : 'Alt';
      if (part === 'Shift') return isMac ? '⇧' : 'Shift';
      if (part === 'Space') return 'Space';
      return part;
    })
    .join(' + ');
}
