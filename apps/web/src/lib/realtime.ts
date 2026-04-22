import type { RealtimeMessage } from '@wgs/shared';

const REALTIME_URL = 'ws://localhost:8787/ws';

function emitConnectionStatus(status: 'connecting' | 'connected' | 'disconnected' | 'error') {
  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(
    new CustomEvent('wgs:realtime-status', {
      detail: { status },
    }),
  );
}

export function connectRealtime(onMessage: (message: RealtimeMessage) => void): () => void {
  let disposed = false;
  let socket: WebSocket | null = null;

  emitConnectionStatus('connecting');

  const connectTimer = window.setTimeout(() => {
    if (disposed) {
      return;
    }

    socket = new WebSocket(REALTIME_URL);

    socket.addEventListener('open', () => {
      if (!disposed) {
        emitConnectionStatus('connected');
      }
    });

    socket.addEventListener('message', (event) => {
      try {
        const data = JSON.parse(String(event.data)) as RealtimeMessage;
        onMessage(data);
      } catch (error) {
        console.warn('Failed to parse realtime payload', error);
      }
    });

    socket.addEventListener('error', () => {
      if (!disposed) {
        emitConnectionStatus('error');
      }
    });

    socket.addEventListener('close', () => {
      if (!disposed) {
        emitConnectionStatus('disconnected');
      }
    });
  }, 0);

  return () => {
    disposed = true;
    window.clearTimeout(connectTimer);

    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      socket.close();
    }
  };
}
