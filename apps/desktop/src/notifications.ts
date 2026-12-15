import { Notification, type NotificationConstructorOptions } from 'electron';
import {
  NotificationDeduper,
  type DesktopNotificationPayload,
} from './native-helpers.js';

const activeNotifications = new Set<Notification>();
const deduper = new NotificationDeduper(4000);

export interface ShowNotificationOptions {
  soundEnabled: boolean;
  onClick?: () => void;
}

export function showDesktopNotification(
  payload: DesktopNotificationPayload,
  options: ShowNotificationOptions,
): boolean {
  if (!Notification.isSupported()) return false;
  if (!deduper.shouldNotify(payload)) return false;

  const ctorOptions: NotificationConstructorOptions = {
    title: payload.title,
    body: payload.body,
    silent: !options.soundEnabled,
    ...(process.platform === 'linux'
      ? { urgency: payload.urgent ? 'critical' : 'normal' }
      : {}),
  };

  const notif = new Notification(ctorOptions);
  activeNotifications.add(notif);

  const cleanup = () => {
    activeNotifications.delete(notif);
  };

  notif.on('click', () => {
    cleanup();
    options.onClick?.();
  });
  notif.on('close', cleanup);

  notif.show();
  return true;
}

export function clearNotificationDeduper(): void {
  deduper.clear();
}
