// Vest MCP Bridge — Anti-Tab-Sleep / Keep-Awake Controller (Pure ES module)
// Zero network calls, zero audio, minimal CPU, 100% clean teardown on stop().
import { MSG } from '../shared/constants.js';

export const HEARTBEAT_INTERVAL_MS = 25_000;
export const KEEP_AWAKE_LOCK_NAME = 'vmb-keep-awake';

export function createKeepAwake({
  doc = () => globalThis.document,
  nav = () => globalThis.navigator,
  runtime = () => globalThis.chrome?.runtime,
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
  setIntervalFn = (...args) => globalThis.setInterval(...args),
  clearIntervalFn = (id) => globalThis.clearInterval(id),
} = {}) {
  let running = false;
  let wakeSentinel = null;
  let wakeInFlight = false;
  let releaseWebLock = null;
  let webLockAbort = null;
  let heartbeatTimer = null;
  let visibilityAttached = false;
  let lastHeartbeatAt = 0;

  async function acquireWakeLock() {
    if (!running || wakeSentinel || wakeInFlight) return;
    const d = typeof doc === 'function' ? doc() : doc;
    if (d?.visibilityState && d.visibilityState !== 'visible') return;
    const n = typeof nav === 'function' ? nav() : nav;
    if (!n?.wakeLock || typeof n.wakeLock.request !== 'function') return;
    wakeInFlight = true;
    try {
      const sentinel = await n.wakeLock.request('screen');
      if (!running) {
        await sentinel?.release?.().catch?.(() => {});
        return;
      }
      wakeSentinel = sentinel;
      sentinel?.addEventListener?.(
        'release',
        () => {
          if (wakeSentinel === sentinel) wakeSentinel = null;
        },
        { once: true },
      );
    } catch {
      /* browser may deny wake lock under battery saver or unfocused tab */
    } finally {
      wakeInFlight = false;
    }
  }

  function releaseWakeLock() {
    const s = wakeSentinel;
    wakeSentinel = null;
    if (s?.release) {
      try {
        Promise.resolve(s.release()).catch(() => {});
      } catch {
        /* ignore */
      }
    }
  }

  function acquireWebLock() {
    if (!running || releaseWebLock) return;
    const n = typeof nav === 'function' ? nav() : nav;
    if (!n?.locks || typeof n.locks.request !== 'function') return;
    try {
      const ctrl = typeof globalThis.AbortController === 'function' ? new globalThis.AbortController() : null;
      webLockAbort = ctrl;
      const hold = () =>
        new Promise((resolve) => {
          if (!running) {
            resolve();
            return;
          }
          releaseWebLock = resolve;
        });
      const req = ctrl
        ? n.locks.request(KEEP_AWAKE_LOCK_NAME, { signal: ctrl.signal }, hold)
        : n.locks.request(KEEP_AWAKE_LOCK_NAME, hold);
      Promise.resolve(req).catch(() => {});
    } catch {
      /* ignore */
    }
  }

  function releaseHeldWebLock() {
    if (typeof releaseWebLock === 'function') {
      const fn = releaseWebLock;
      releaseWebLock = null;
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    if (webLockAbort) {
      const ctrl = webLockAbort;
      webLockAbort = null;
      try {
        ctrl.abort();
      } catch {
        /* ignore */
      }
    }
  }

  function sendHeartbeat() {
    if (!running) return;
    const rt = typeof runtime === 'function' ? runtime() : runtime;
    if (!rt || typeof rt.sendMessage !== 'function') return;
    if ('id' in rt && !rt.id) return;
    try {
      lastHeartbeatAt = Date.now();
      Promise.resolve(rt.sendMessage({ type: MSG.HEARTBEAT })).catch(() => {});
    } catch {
      /* ignore */
    }
  }

  function onVisibilityChange() {
    if (!running) return;
    const d = typeof doc === 'function' ? doc() : doc;
    if (d?.visibilityState === 'visible') {
      void acquireWakeLock();
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      const d = typeof doc === 'function' ? doc() : doc;
      if (d?.addEventListener && !visibilityAttached) {
        d.addEventListener('visibilitychange', onVisibilityChange);
        visibilityAttached = true;
      }
      void acquireWakeLock();
      acquireWebLock();
      sendHeartbeat();
      const interval =
        Number.isFinite(heartbeatIntervalMs) && heartbeatIntervalMs > 0
          ? Math.floor(heartbeatIntervalMs)
          : HEARTBEAT_INTERVAL_MS;
      heartbeatTimer = setIntervalFn(sendHeartbeat, interval);
    },

    stop() {
      if (!running && !wakeSentinel && !releaseWebLock && !heartbeatTimer && !visibilityAttached) return;
      running = false;
      if (heartbeatTimer !== null) {
        clearIntervalFn(heartbeatTimer);
        heartbeatTimer = null;
      }
      const d = typeof doc === 'function' ? doc() : doc;
      if (visibilityAttached && d?.removeEventListener) {
        d.removeEventListener('visibilitychange', onVisibilityChange);
      }
      visibilityAttached = false;
      releaseWakeLock();
      releaseHeldWebLock();
    },

    isRunning() {
      return running;
    },

    getState() {
      return {
        running,
        hasWakeLock: Boolean(wakeSentinel),
        hasWebLock: Boolean(releaseWebLock || webLockAbort),
        hasHeartbeatTimer: heartbeatTimer !== null,
        lastHeartbeatAt,
      };
    },
  };
}
