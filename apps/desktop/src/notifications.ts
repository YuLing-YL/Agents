import { Notification } from 'electron';

export function showDesktopNotification(
  title: string,
  body: string,
  onClick?: () => void,
): void {
  if (!Notification.isSupported()) return;
  const notif = new Notification({ title, body });
  if (onClick) {
    notif.on('click', onClick);
  }
  notif.show();
}
