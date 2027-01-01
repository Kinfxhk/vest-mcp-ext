// Vest MCP Bridge — Localhost WebSocket Bridge Client (Pure ES module)
// Runs inside the MV3 Service Worker (Chrome 116+ native WebSocket -> sends Origin: chrome-extension://<32-char-id>).
// Strictly connects ONLY to ws://127.0.0.1:<port>/?token=<VEST_MCP_TOKEN>.
import { buildLoopbackWsUrl, isStrictLoopbackWsUrl } from '../shared/settings.js';

export const WS_BACKOFF_INITIAL_MS = 1000;
export const WS_BACKOFF_MAX_MS = 20_000;
export const WS_PING_INTERVAL_MS = 20_000;

export function createLocalWsBridge({
  getSettings,
  handleJsonRpc,
  WebSocketImpl = undefined,
  pingIntervalMs = WS_PING_INTERVAL_MS,
  setTimeoutFn = (...args) => globalThis.setTimeout(...args),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
  setIntervalFn = (...args) => globalThis.setInterval(...args),
  clearIntervalFn = (id) => globalThis.clearInterval(id),
  onStatusChange = () => {},
}) {
  let ws = null;
  let activeUrl = null;
  let status = 'disconnected'; // 'disconnected' | 'connecting' | 'connected'
  let shouldRun = false;
  let reconnectTimer = null;
  let pingTimer = null;
  let backoffMs = WS_BACKOFF_INITIAL_MS;

  function setStatus(next) {
    if (status === next) return;
    status = next;
    try {
      onStatusChange(status);
    } catch {
      /* ignore */
    }
  }

  function clearReconnect() {
    if (reconnectTimer !== null) {
      clearTimeoutFn(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function clearPing() {
    if (pingTimer !== null) {
      clearIntervalFn(pingTimer);
      pingTimer = null;
    }
  }

  function startPing(sock) {
    clearPing();
    if (!pingIntervalMs || pingIntervalMs <= 0) return;
    pingTimer = setIntervalFn(() => {
      if (ws !== sock) {
        clearPing();
        return;
      }
      try {
        sock.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      } catch {
        /* ignore */
      }
    }, pingIntervalMs);
  }

  function closeSocket() {
    clearPing();
    const sock = ws;
    ws = null;
    activeUrl = null;
    if (sock) {
      try {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        sock.close?.();
      } catch {
        /* ignore */
      }
    }
  }

  function resolveUrl() {
    const s = typeof getSettings === 'function' ? getSettings() : null;
    if (!s?.mcp?.localBridgeEnabled || !s?.mcp?.token) return null;
    return buildLoopbackWsUrl({ port: s.mcp.port, token: s.mcp.token });
  }

  function scheduleReconnect() {
    if (!shouldRun || reconnectTimer !== null) return;
    const wait = backoffMs;
    backoffMs = Math.min(WS_BACKOFF_MAX_MS, backoffMs * 2);
    reconnectTimer = setTimeoutFn(() => {
      reconnectTimer = null;
      if (shouldRun) connectNow();
    }, wait);
  }

  function connectNow() {
    clearReconnect();
    const url = resolveUrl();
    if (!url || !isStrictLoopbackWsUrl(url)) {
      shouldRun = false;
      closeSocket();
      setStatus('disconnected');
      return;
    }
    const WsCtor = WebSocketImpl || globalThis.WebSocket;
    if (typeof WsCtor !== 'function') {
      setStatus('disconnected');
      return;
    }
    if (ws && activeUrl === url && (status === 'connecting' || status === 'connected')) {
      return;
    }
    closeSocket();
    activeUrl = url;
    setStatus('connecting');

    try {
      const sock = new WsCtor(url);
      ws = sock;

      const requests = new Set();

      sock.onopen = () => {
        if (ws !== sock) return;
        backoffMs = WS_BACKOFF_INITIAL_MS;
        setStatus('connected');
        startPing(sock);
      };

      sock.onmessage = async (event) => {
        if (ws !== sock) return;
        let msg = null;
        try {
          msg = JSON.parse(String(event?.data ?? ''));
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'pong') return;
        if (msg.type === 'ping') {
          try {
            sock.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
          } catch {
            /* ignore */
          }
          return;
        }
        if (msg.type === 'mcp_cancel') {
          requests.delete(msg.requestId);
          return;
        }
        if (msg.type === 'mcp_request' && msg.requestId && msg.payload) {
          const isActive = () => ws === sock && requests.has(msg.requestId) &&
            (!Number.isFinite(msg.expiresAt) || Date.now() < msg.expiresAt);
          requests.add(msg.requestId);
          try {
            const response = await handleJsonRpc(msg.payload, { source: 'local-mcp', isActive });
            if (!isActive()) return;
            sock.send(JSON.stringify({
              type: 'mcp_response',
              requestId: msg.requestId,
              payload: response,
            }));
          } catch {
            /* connection closed during the request */
          } finally {
            requests.delete(msg.requestId);
          }
        }
      };

      sock.onerror = () => {
        /* followed by onclose; keep console quiet when local server isn't started yet */
      };

      sock.onclose = () => {
        if (ws !== sock) return;
        clearPing();
        ws = null;
        setStatus('disconnected');
        if (shouldRun) scheduleReconnect();
      };
    } catch {
      clearPing();
      ws = null;
      setStatus('disconnected');
      if (shouldRun) scheduleReconnect();
    }
  }

  return {
    sync() {
      const url = resolveUrl();
      if (!url) {
        shouldRun = false;
        clearReconnect();
        closeSocket();
        setStatus('disconnected');
        return;
      }
      shouldRun = true;
      if (activeUrl !== url || (!ws && reconnectTimer === null)) {
        backoffMs = WS_BACKOFF_INITIAL_MS;
        connectNow();
      }
    },
    stop() {
      shouldRun = false;
      clearReconnect();
      closeSocket();
      setStatus('disconnected');
    },
    getStatus() {
      return status;
    },
  };
}
