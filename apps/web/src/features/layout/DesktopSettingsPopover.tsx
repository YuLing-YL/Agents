import { useEffect, useState } from 'react';
import { Bell, BellOff, Keyboard, Send, Volume2, X } from 'lucide-react';
import { useAppStore } from '../../stores/useAppStore';

interface DesktopSettingsPopoverProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_PRESETS = [
  { label: 'Cmd+Shift+Space（推荐）', value: 'CommandOrControl+Shift+Space' },
  { label: 'Cmd+Option+W', value: 'CommandOrControl+Alt+W' },
  { label: 'Cmd+Shift+A', value: 'CommandOrControl+Shift+A' },
  { label: '禁用全局快捷键', value: '' },
];

export function DesktopSettingsPopover({
  open,
  onClose,
}: DesktopSettingsPopoverProps) {
  const {
    desktopPrefs,
    desktopShortcutRegistered,
    desktopShortcutError,
    updateDesktopPreferences,
    pushToast,
  } = useAppStore();

  const isElectron = Boolean(window.weagentDesktop?.isElectron);
  const [customShortcut, setCustomShortcut] = useState(
    desktopPrefs.globalShortcut,
  );
  const [browserPermission, setBrowserPermission] = useState<
    NotificationPermission | 'unsupported'
  >(
    typeof Notification !== 'undefined'
      ? Notification.permission
      : 'unsupported',
  );

  useEffect(() => {
    setCustomShortcut(desktopPrefs.globalShortcut);
  }, [desktopPrefs.globalShortcut]);

  useEffect(() => {
    if (open && typeof Notification !== 'undefined') {
      setBrowserPermission(Notification.permission);
    }
  }, [open]);

  if (!open) return null;

  const handleApplyShortcut = async (value: string) => {
    await updateDesktopPreferences({ globalShortcut: value });
    const state = useAppStore.getState();
    if (!value.trim()) {
      pushToast('已禁用全局呼出快捷键', 'info');
    } else if (state.desktopShortcutRegistered) {
      pushToast(`全局快捷键已生效：${state.desktopPrefs.globalShortcut}`, 'success');
    } else if (state.desktopShortcutError) {
      pushToast(state.desktopShortcutError, 'error');
    }
  };

  const handleRequestWebPermission = async () => {
    if (typeof Notification === 'undefined') return;
    const result = await Notification.requestPermission();
    setBrowserPermission(result);
    if (result === 'granted') {
      pushToast('已授权浏览器系统通知', 'success');
    } else {
      pushToast('浏览器通知权限未开启', 'error');
    }
  };

  const handleSendTest = async () => {
    if (isElectron && window.weagentDesktop?.sendTestNotification) {
      const ok = await window.weagentDesktop.sendTestNotification();
      if (ok) {
        pushToast('已发送桌面测试通知，请留意屏幕右上角', 'success');
      } else {
        pushToast('桌面通知未触发（请检查系统通知权限）', 'error');
      }
      return;
    }
    if (
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    ) {
      const n = new Notification('WeAgent 浏览器通知测试', {
        body: '后台审批与任务完成时将通过系统通知提醒您。',
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
      pushToast('已发送测试通知', 'success');
    } else {
      pushToast('请先授权浏览器通知权限', 'info');
    }
  };

  const ToggleRow = ({
    label,
    desc,
    checked,
    disabled,
    onChange,
  }: {
    label: string;
    desc?: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (next: boolean) => void;
  }) => (
    <label
      className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs ${
        disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
      }`}
      style={{
        background: 'var(--bg-sidebar)',
        borderColor: 'var(--border-color)',
      }}
    >
      <div className="min-w-0">
        <div className="font-medium">{label}</div>
        {desc && (
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {desc}
          </div>
        )}
      </div>
      <input
        type="checkbox"
        disabled={disabled}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-[#07c160] shrink-0"
      />
    </label>
  );

  return (
    <div
      className="fixed bottom-4 left-20 z-50 flex max-h-[80vh] w-96 flex-col rounded-2xl border shadow-2xl overflow-hidden"
      style={{
        background: 'var(--bg-panel)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
    >
      <div
        className="flex items-center justify-between border-b px-4 py-3"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center gap-2">
          {desktopPrefs.notificationsEnabled ? (
            <Bell className="h-4 w-4 text-[#07c160]" />
          ) : (
            <BellOff className="h-4 w-4 text-amber-500" />
          )}
          <div>
            <div className="text-xs font-semibold">桌面提醒与快捷键</div>
            <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {isElectron
                ? 'macOS 原生通知、Dock 角标与全局呼出'
                : '浏览器标签页徽标与 Web 通知提醒'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 hover:bg-black/10 cursor-pointer"
          title="关闭"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        <ToggleRow
          label="启用主动系统通知"
          desc="待审批到达或任务完成时弹出系统通知，点击直达对应会话"
          checked={desktopPrefs.notificationsEnabled}
          onChange={(v) => void updateDesktopPreferences({ notificationsEnabled: v })}
        />

        <div className="space-y-1.5">
          <ToggleRow
            label="待审批 / 交接确认立即提醒"
            desc="在后台或浏览其他对话时立即提醒并弹跳 Dock"
            checked={desktopPrefs.notifyOnApproval}
            disabled={!desktopPrefs.notificationsEnabled}
            onChange={(v) => void updateDesktopPreferences({ notifyOnApproval: v })}
          />
          <ToggleRow
            label="任务完成提醒"
            desc="Agent 回复完成并生成结果时提醒"
            checked={desktopPrefs.notifyOnTaskComplete}
            disabled={!desktopPrefs.notificationsEnabled}
            onChange={(v) =>
              void updateDesktopPreferences({ notifyOnTaskComplete: v })
            }
          />
          <ToggleRow
            label="任务异常 / 出错提醒"
            checked={desktopPrefs.notifyOnTaskError}
            disabled={!desktopPrefs.notificationsEnabled}
            onChange={(v) => void updateDesktopPreferences({ notifyOnTaskError: v })}
          />
          <ToggleRow
            label="仅窗口在后台时提醒（完成/出错）"
            desc="当前窗口已聚焦时免打扰；其他对话的待审批仍会提醒"
            checked={desktopPrefs.notifyOnlyWhenUnfocused}
            disabled={!desktopPrefs.notificationsEnabled}
            onChange={(v) =>
              void updateDesktopPreferences({ notifyOnlyWhenUnfocused: v })
            }
          />
          {isElectron && (
            <ToggleRow
              label="通知提示音"
              checked={desktopPrefs.notificationSound}
              disabled={!desktopPrefs.notificationsEnabled}
              onChange={(v) =>
                void updateDesktopPreferences({ notificationSound: v })
              }
            />
          )}
        </div>

        {isElectron ? (
          <div
            className="rounded-xl border p-3 text-xs space-y-2"
            style={{
              background: 'var(--bg-sidebar)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Keyboard className="h-3.5 w-3.5 text-[#07c160]" />
                全局呼出 / 隐藏快捷键
              </span>
              <span
                className="rounded px-1.5 py-0.5 text-[10px]"
                style={{
                  background: !desktopPrefs.globalShortcut
                    ? 'rgba(120, 120, 120, 0.12)'
                    : desktopShortcutRegistered
                      ? 'rgba(7, 193, 96, 0.12)'
                      : 'rgba(250, 81, 81, 0.12)',
                  color: !desktopPrefs.globalShortcut
                    ? 'var(--text-muted)'
                    : desktopShortcutRegistered
                      ? '#07c160'
                      : '#fa5151',
                }}
              >
                {!desktopPrefs.globalShortcut
                  ? '已禁用'
                  : desktopShortcutRegistered
                    ? '已注册'
                    : '冲突/失败'}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {SHORTCUT_PRESETS.map((preset) => {
                const active = desktopPrefs.globalShortcut === preset.value;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => void handleApplyShortcut(preset.value)}
                    className="rounded-md border px-2 py-1 text-[10px] cursor-pointer transition-colors"
                    style={{
                      borderColor: active
                        ? 'var(--accent-green)'
                        : 'var(--border-color)',
                      background: active
                        ? 'rgba(7, 193, 96, 0.12)'
                        : 'var(--bg-panel)',
                      color: active ? '#07c160' : 'var(--text-secondary)',
                    }}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="flex gap-1.5">
              <input
                value={customShortcut}
                onChange={(e) => setCustomShortcut(e.target.value)}
                placeholder="例如 CommandOrControl+Shift+Space"
                className="flex-1 rounded-md border px-2 py-1 text-[11px] outline-none"
                style={{
                  background: 'var(--bg-input)',
                  borderColor: 'var(--border-color)',
                }}
              />
              <button
                type="button"
                onClick={() => void handleApplyShortcut(customShortcut)}
                className="rounded-md px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
                style={{ background: 'var(--accent-green)' }}
              >
                应用
              </button>
            </div>

            {desktopShortcutError && (
              <div className="text-[10px] text-red-500">
                {desktopShortcutError}
              </div>
            )}
          </div>
        ) : (
          <div
            className="rounded-xl border p-3 text-xs space-y-2"
            style={{
              background: 'var(--bg-sidebar)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Volume2 className="h-3.5 w-3.5 text-[#07c160]" />
                浏览器通知权限
              </span>
              <span
                className="text-[10px]"
                style={{ color: 'var(--text-muted)' }}
              >
                {browserPermission === 'granted'
                  ? '已授权'
                  : browserPermission === 'denied'
                    ? '已拒绝'
                    : browserPermission === 'unsupported'
                      ? '不支持'
                      : '未授权'}
              </span>
            </div>
            {browserPermission !== 'granted' &&
              browserPermission !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => void handleRequestWebPermission()}
                  className="w-full rounded-md border py-1.5 text-[11px] font-medium hover:bg-black/5 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)' }}
                >
                  请求浏览器系统通知权限
                </button>
              )}
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleSendTest()}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium hover:bg-black/5 cursor-pointer"
          style={{ borderColor: 'var(--border-color)' }}
        >
          <Send className="h-3.5 w-3.5 text-[#07c160]" />
          <span>发送测试通知</span>
        </button>
      </div>
    </div>
  );
}
