// Vest MCP Bridge — 100% Passive MAIN-World Auth-Header Observer
// SECURITY INVARIANTS:
// - Declared in manifest.json with world: "MAIN", run_at: "document_start".
// - 100% PASSIVE observer ONLY: ZERO command listeners, ZERO API execution, ZERO fetch() initiation.
// - Observes Authorization: Bearer headers on real Vest requests to https://api-gateway.hz.vestmarkets.com
//   and forwards fresh tokens one-way to the isolated content script (which caches them in SW RAM only).
// - Guarded against double-init via non-enumerable Symbol.for property (never touches DOM dataset.*).
(() => {
  if (typeof window === 'undefined') return;
  const GUARD_SYM = Symbol.for('vmb.passiveAuthObserver.v1');
  if (window[GUARD_SYM]) return;
  try {
    Object.defineProperty(window, GUARD_SYM, {
      value: true,
      enumerable: false,
      configurable: false,
      writable: false,
    });
  } catch {
    return;
  }

  const GATEWAY_ORIGIN = 'https://api-gateway.hz.vestmarkets.com';
  const lastSeenByKey = new Map(); // Suppress bursts, but re-observe after a worker restart.

  function parseGatewayUrl(raw) {
    try {
      const s = typeof raw === 'string' ? raw : raw instanceof URL ? raw.href : raw?.url || '';
      if (!s) return null;
      const u = new URL(s, window.location.origin);
      return u.origin === GATEWAY_ORIGIN ? u : null;
    } catch {
      return null;
    }
  }

  function extractBearer(headers) {
    if (!headers) return null;
    try {
      if (typeof Headers !== 'undefined' && headers instanceof Headers) {
        const v = headers.get('authorization') || headers.get('Authorization');
        return typeof v === 'string' && /^\s*Bearer\s+\S+/i.test(v) ? v.trim() : null;
      }
      if (Array.isArray(headers)) {
        for (const pair of headers) {
          if (Array.isArray(pair) && String(pair[0]).toLowerCase() === 'authorization') {
            const v = String(pair[1] || '').trim();
            if (/^Bearer\s+\S+/i.test(v)) return v;
          }
        }
        return null;
      }
      if (typeof headers === 'object') {
        for (const [k, v] of Object.entries(headers)) {
          if (k.toLowerCase() === 'authorization' && typeof v === 'string' && /^\s*Bearer\s+\S+/i.test(v)) {
            return v.trim();
          }
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  function notifyObservedBearer(bearer, pathname) {
    if (!bearer || !/^Bearer\s+\S+/i.test(bearer)) return;
    const key = pathname || '/';
    const last = lastSeenByKey.get(key);
    const now = Date.now();
    if (last?.bearer === bearer && now - last.at < 15_000) return;
    if (lastSeenByKey.size > 64) lastSeenByKey.clear();
    lastSeenByKey.set(key, { bearer, at: now });
    try {
      window.postMessage(
        {
          type: 'vmb:auth-header',
          bearer,
          pathname: key,
        },
        window.location.origin,
      );
    } catch {
      /* ignore */
    }
  }

  const rawOrigFetch = typeof window.fetch === 'function' ? window.fetch : null;
  const origFetch = rawOrigFetch ? rawOrigFetch.bind(window) : null;

  if (origFetch) {
    window.fetch = function vmbObservedFetch(input, init) {
      const parsed = parseGatewayUrl(input);
      if (parsed) {
        const bearer =
          extractBearer(init?.headers) || extractBearer(typeof input === 'object' ? input?.headers : null);
        if (bearer) notifyObservedBearer(bearer, parsed.pathname);
      }
      return origFetch(input, init);
    };
  }

  const XHR = window.XMLHttpRequest;
  const origXhrOpen = XHR?.prototype?.open;
  const origXhrSetHeader = XHR?.prototype?.setRequestHeader;
  if (XHR?.prototype && origXhrOpen && origXhrSetHeader) {
    XHR.prototype.open = function vmbObservedXhrOpen(method, url) {
      this.__vmbGateway = parseGatewayUrl(url);
      return origXhrOpen.apply(this, arguments);
    };
    XHR.prototype.setRequestHeader = function vmbObservedXhrSetHeader(name, value) {
      if (this.__vmbGateway && String(name).toLowerCase() === 'authorization') {
        const v = String(value || '').trim();
        if (/^Bearer\s+\S+/i.test(v)) notifyObservedBearer(v, this.__vmbGateway.pathname);
      }
      return origXhrSetHeader.apply(this, arguments);
    };
  }
})();
