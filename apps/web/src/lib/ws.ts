import type { UnifiedEvent } from '@weagent/shared';
import { DAEMON_BASE_URL } from './api';

export function connectDaemonWs(
  onEvent: (event: UnifiedEvent) => void,
  onStatus: (connected: boolean) => void,
): () => void {
  const wsUrl = DAEMON_BASE_URL.replace(/^http/, 'ws') + '/ws';
  let ws: WebSocket | null = null;
  let closed = false;
  let pingTimer: number | null = null;
  let reconnectTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      onStatus(true);
      pingTimer = window.setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 15_000);
    };

    ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as UnifiedEvent;
        onEvent(parsed);
      } catch {
        // ignore invalid payload
      }
    };

    ws.onclose = () => {
      onStatus(false);
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (!closed) {
        reconnectTimer = window.setTimeout(connect, 2000);
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    closed = true;
    if (pingTimer) clearInterval(pingTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
