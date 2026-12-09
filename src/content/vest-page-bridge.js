// Vest MCP Bridge — MAIN-world Vest v3 Session & WebMCP Bridge
// SECURITY INVARIANTS:
// - Captures Authorization: Bearer tokens ONLY for https://api-gateway.hz.vestmarkets.com.
// - Stores primary and per-account tokens STRICTLY in private closure RAM (never on window,
//   never persisted, never logged, never emitted in CustomEvent payloads).
// - Authenticates every inbound API command from the isolated content script via a one-time
//   128-bit random nonce stripped from the DOM immediately on load.
// - Only calls strictly allowlisted Vest v3 endpoints.
(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!root || root.dataset.vmbBridgeReady === '1') return;

  const currentScript = document.currentScript;
  let activeNonce =
    currentScript?.dataset && typeof currentScript.dataset.vmbNonce === 'string'
      ? currentScript.dataset.vmbNonce.trim()
      : '';
  if (currentScript) {
    try {
      delete currentScript.dataset.vmbNonce;
      currentScript.removeAttribute('data-vmb-nonce');
    } catch {
      /* ignore */
    }
  }
  if (!activeNonce) return;
  root.dataset.vmbBridgeReady = '1';

  const GATEWAY_ORIGIN = 'https://api-gateway.hz.vestmarkets.com';
  const ACCOUNT_TOKEN_TTL_MS = 4 * 60 * 1000;
  const FETCH_TIMEOUT_MS = 18_000;
  const SENSITIVE_KEY_RE = /^(?:authorization|token|access_?token|account_?token|refresh_?token|jwt|cookie|set-cookie|secret|api_?key)$/i;

  let tornDown = false;
  let primaryBearer = null;
  const accountTokenCache = new Map(); // accountId -> { token, expiresAt }
  const accountTokenInflight = new Map(); // accountId -> Promise<string>

  function dispatchOut(eventName, payload) {
    if (tornDown) return;
    try {
      const clean = payload && typeof payload === 'object' ? { ...payload } : {};
      delete clean.nonce;
      window.dispatchEvent(new CustomEvent(eventName, { detail: JSON.stringify(clean) }));
    } catch {
      /* ignore */
    }
  }

  function parseIn(event) {
    if (tornDown || typeof event?.detail !== 'string') return null;
    try {
      const parsed = JSON.parse(event.detail);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function verifyNonce(parsed) {
    if (tornDown || !activeNonce || typeof parsed?.nonce !== 'string') return false;
    if (parsed.nonce.length !== activeNonce.length) return false;
    let diff = 0;
    for (let i = 0; i < activeNonce.length; i += 1) {
      diff |= activeNonce.charCodeAt(i) ^ parsed.nonce.charCodeAt(i);
    }
    return diff === 0;
  }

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

  function decodeJwtPayload(bearer) {
    if (typeof bearer !== 'string') return null;
    const parts = bearer.replace(/^\s*Bearer\s+/i, '').trim().split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    try {
      let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64.length % 4;
      if (pad === 2) b64 += '==';
      else if (pad === 3) b64 += '=';
      else if (pad === 1) return null;
      const parsed = JSON.parse(atob(b64));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  function extractJwtAccountId(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const c = payload.accountId ?? payload.account_id ?? payload.sub_account_id ?? payload.subAccountId ?? null;
    if (typeof c === 'number' && Number.isFinite(c)) return String(c);
    if (typeof c === 'string' && c.trim()) return c.trim();
    return null;
  }

  function isPrimaryPath(pathname) {
    return (
      typeof pathname === 'string' &&
      (pathname === '/v3/accounts' ||
        pathname.startsWith('/v3/accounts/') ||
        pathname.startsWith('/v3/auth/') ||
        pathname === '/v3/capital/accounts' ||
        pathname.startsWith('/v3/capital/accounts/') ||
        pathname.startsWith('/v3/user-state/'))
    );
  }

  function captureBearer(bearer, pathname) {
    if (tornDown || !bearer || !/^Bearer\s+\S+/i.test(bearer)) return;
    const subAcct = extractJwtAccountId(decodeJwtPayload(bearer));
    if (subAcct) {
      accountTokenCache.set(subAcct, { token: bearer, expiresAt: Date.now() + ACCOUNT_TOKEN_TTL_MS });
      return;
    }
    if (!isPrimaryPath(pathname)) return;
    const wasEmpty = !primaryBearer;
    primaryBearer = bearer;
    if (wasEmpty) {
      dispatchOut('vmb:session-state', { hasSession: true });
    }
  }

  function scrubPayload(val, depth = 0) {
    if (val === null || val === undefined || depth > 6) return null;
    if (typeof val === 'string') {
      if (/^\s*Bearer\s+\S+/i.test(val) || /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(val.trim())) {
        return '[REDACTED]';
      }
      return val.length > 4000 ? val.slice(0, 4000) : val;
    }
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    if (Array.isArray(val)) return val.slice(0, 500).map((x) => scrubPayload(x, depth + 1));
    if (typeof val === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        if (SENSITIVE_KEY_RE.test(k)) continue;
        out[k] = scrubPayload(v, depth + 1);
      }
      return out;
    }
    return null;
  }

  const rawOrigFetch = typeof window.fetch === 'function' ? window.fetch : null;
  const origFetch = rawOrigFetch ? rawOrigFetch.bind(window) : null;

  if (origFetch) {
    window.fetch = function vmbPatchedFetch(input, init) {
      if (tornDown) return origFetch(input, init);
      const parsed = parseGatewayUrl(input);
      if (parsed) {
        const bearer =
          extractBearer(init?.headers) || extractBearer(typeof input === 'object' ? input?.headers : null);
        if (bearer) captureBearer(bearer, parsed.pathname);
      }
      return origFetch(input, init);
    };
  }

  const XHR = window.XMLHttpRequest;
  const origXhrOpen = XHR?.prototype?.open;
  const origXhrSetHeader = XHR?.prototype?.setRequestHeader;
  if (XHR?.prototype && origXhrOpen && origXhrSetHeader) {
    XHR.prototype.open = function vmbXhrOpen(method, url) {
      this.__vmbGateway = parseGatewayUrl(url);
      return origXhrOpen.apply(this, arguments);
    };
    XHR.prototype.setRequestHeader = function vmbXhrSetHeader(name, value) {
      if (!tornDown && this.__vmbGateway && String(name).toLowerCase() === 'authorization') {
        const v = String(value || '').trim();
        if (/^Bearer\s+\S+/i.test(v)) captureBearer(v, this.__vmbGateway.pathname);
      }
      return origXhrSetHeader.apply(this, arguments);
    };
  }

  async function fetchWithTimeout(url, init) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
    try {
      return await origFetch(url, ctrl ? { ...init, signal: ctrl.signal } : init);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function getAccountToken(accountId, { forceRefresh = false } = {}) {
    const id = String(accountId || '').trim();
    if (!id) return primaryBearer;
    const now = Date.now();
    const cached = accountTokenCache.get(id);
    if (!forceRefresh && cached && cached.expiresAt > now) {
      return cached.token;
    }
    if (accountTokenInflight.has(id)) {
      return accountTokenInflight.get(id);
    }
    const p = (async () => {
      const res = await fetchWithTimeout(`${GATEWAY_ORIGIN}/v3/auth/account-token`, {
        method: 'POST',
        headers: {
          Authorization: primaryBearer,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ accountId: id }),
      });
      if (!res.ok) throw new Error(`ACCOUNT_TOKEN_HTTP_${res.status}`);
      const data = await res.json().catch(() => null);
      const raw = data?.token || data?.accountToken || data?.accessToken || data?.data?.token || '';
      if (!raw || typeof raw !== 'string') throw new Error('ACCOUNT_TOKEN_EMPTY');
      const bearer = /^Bearer\s+/i.test(raw) ? raw.trim() : `Bearer ${raw.trim()}`;
      accountTokenCache.set(id, { token: bearer, expiresAt: Date.now() + ACCOUNT_TOKEN_TTL_MS });
      return bearer;
    })().finally(() => {
      accountTokenInflight.delete(id);
    });
    accountTokenInflight.set(id, p);
    return p;
  }

  function resolveEndpoint(op, payload = {}) {
    const sym = typeof payload.symbol === 'string' ? payload.symbol.trim().toUpperCase() : '';
    const safeSym = /^[A-Z0-9._-]{1,32}$/.test(sym) ? sym : '';
    const limit = Math.max(1, Math.min(500, Math.floor(Number(payload.limit) || 50)));
    const interval = typeof payload.interval === 'string' && /^[0-9]+[mhdwM]$/.test(payload.interval.trim())
      ? payload.interval.trim()
      : '15m';

    switch (op) {
      case 'get-active-accounts':
        return { method: 'GET', path: '/v3/capital/accounts/active', useAccountToken: false };
      case 'get-accounts-balances':
        return { method: 'GET', path: '/v3/accounts?active=true&limit=500', useAccountToken: false };
      case 'get-opened-positions':
        return { method: 'GET', path: '/v3/positions/opened', useAccountToken: !!payload.accountId };
      case 'get-opened-orders':
        return { method: 'GET', path: '/v3/positions/opened-orders', useAccountToken: !!payload.accountId };
      case 'get-trade-history':
        return { method: 'GET', path: `/v3/positions/closed?limit=${limit}`, useAccountToken: !!payload.accountId };
      case 'get-ticker-24hr':
        return { method: 'GET', path: '/v3/ticker/24hr', useAccountToken: false, publicOk: true };
      case 'get-orderbook':
        if (!safeSym) return null;
        return { method: 'GET', path: `/v3/depth?symbol=${encodeURIComponent(safeSym)}&limit=${Math.min(100, limit)}`, useAccountToken: false, publicOk: true };
      case 'get-klines':
        if (!safeSym) return null;
        return { method: 'GET', path: `/v3/klines?symbol=${encodeURIComponent(safeSym)}&interval=${encodeURIComponent(interval)}&limit=${limit}`, useAccountToken: false, publicOk: true };
      case 'get-funding-rates':
        return { method: 'GET', path: '/v3/ticker/24hr', useAccountToken: false, publicOk: true };
      case 'positions-open':
        return { method: 'POST', path: '/v3/positions/open', useAccountToken: !!payload.accountId };
      case 'positions-reduce':
        return { method: 'POST', path: '/v3/positions/reduce', useAccountToken: !!payload.accountId };
      case 'positions-close':
        return { method: 'POST', path: '/v3/positions/close', useAccountToken: !!payload.accountId };
      case 'positions-cancel-order':
        return { method: 'POST', path: '/v3/positions/cancel-order', useAccountToken: !!payload.accountId };
      case 'stop-loss-create':
        return { method: 'POST', path: '/v3/positions/stop-loss', useAccountToken: !!payload.accountId };
      case 'stop-loss-update':
        return { method: 'PUT', path: '/v3/positions/stop-loss', useAccountToken: !!payload.accountId };
      case 'take-profit-create':
        return { method: 'POST', path: '/v3/positions/take-profit', useAccountToken: !!payload.accountId };
      default:
        return null;
    }
  }

  async function handleApiRequest(reqId, op, payload) {
    if (op === 'session-status') {
      dispatchOut('vmb:api-response', {
        reqId,
        ok: true,
        status: 200,
        data: { hasSession: !!primaryBearer, url: window.location.href, title: document.title },
        error: null,
      });
      return;
    }

    if (op === 'navigate-symbol') {
      const sym = typeof payload?.symbol === 'string' ? payload.symbol.trim().toUpperCase() : '';
      if (!sym || !/^[A-Z0-9._-]{1,32}$/.test(sym)) {
        dispatchOut('vmb:api-response', { reqId, ok: false, status: 400, data: null, error: 'INVALID_SYMBOL' });
        return;
      }
      const nextPath = `/trade/${encodeURIComponent(sym)}`;
      try {
        window.history.pushState({}, '', nextPath);
        window.dispatchEvent(new PopStateEvent('popstate'));
        dispatchOut('vmb:api-response', { reqId, ok: true, status: 200, data: { navigatedTo: nextPath }, error: null });
      } catch (err) {
        dispatchOut('vmb:api-response', { reqId, ok: false, status: 500, data: null, error: String(err?.message || err) });
      }
      return;
    }

    const spec = resolveEndpoint(op, payload);
    if (!spec) {
      dispatchOut('vmb:api-response', { reqId, ok: false, status: 400, data: null, error: 'UNSUPPORTED_OP' });
      return;
    }
    if (!origFetch) {
      dispatchOut('vmb:api-response', { reqId, ok: false, status: 500, data: null, error: 'FETCH_UNAVAILABLE' });
      return;
    }
    if (!primaryBearer && !spec.publicOk) {
      dispatchOut('vmb:api-response', { reqId, ok: false, status: 401, data: null, error: 'NO_VEST_SESSION' });
      return;
    }

    try {
      const headers = {};
      if (primaryBearer) {
        headers.Authorization = spec.useAccountToken && payload?.accountId
          ? await getAccountToken(payload.accountId)
          : primaryBearer;
      }
      const init = { method: spec.method, headers };
      if (spec.method !== 'GET' && payload?.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(payload.body);
      }
      const res = await fetchWithTimeout(`${GATEWAY_ORIGIN}${spec.path}`, init);
      const data = await res.json().catch(() => null);
      dispatchOut('vmb:api-response', {
        reqId,
        ok: res.ok,
        status: res.status,
        data: scrubPayload(data),
        error: res.ok ? null : data?.message || data?.error || `HTTP_${res.status}`,
      });
    } catch (err) {
      dispatchOut('vmb:api-response', {
        reqId,
        ok: false,
        status: 0,
        data: null,
        error: String(err?.message || err).slice(0, 160),
      });
    }
  }

  // ---- Gated WebMCP surface (routes strictly through isolated content script) ----
  let webMcpSeq = 0;
  const webMcpPending = new Map();

  function sendWebMcpRequest(method, params = {}) {
    if (tornDown) return Promise.reject(new Error('BRIDGE_TORN_DOWN'));
    const reqId = `webmcp-${Date.now()}-${++webMcpSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        webMcpPending.delete(reqId);
        reject(new Error('WEBMCP_TIMEOUT'));
      }, 25_000);
      webMcpPending.set(reqId, { resolve, reject, timer });
      dispatchOut('vmb:webmcp-request', { reqId, method, params });
    });
  }

  function installWebMcpSurface(enabledTools = []) {
    const api = Object.freeze({
      version: '1.0.0',
      listTools: () => sendWebMcpRequest('tools/list'),
      callTool: (name, args = {}) => sendWebMcpRequest('tools/call', { name, arguments: args }),
      listResources: () => sendWebMcpRequest('resources/list'),
      readResource: (uri) => sendWebMcpRequest('resources/read', { uri }),
    });
    try {
      Object.defineProperty(window, '__VEST_MCP__', {
        value: api,
        configurable: true,
        writable: false,
      });
    } catch {
      /* ignore */
    }
    // Optional Chrome WebMCP navigator.modelContext registration if available
    try {
      const mc = navigator?.modelContext;
      if (mc && typeof mc.registerTool === 'function' && Array.isArray(enabledTools)) {
        for (const tool of enabledTools) {
          mc.registerTool({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            execute: (args) => sendWebMcpRequest('tools/call', { name: tool.name, arguments: args || {} }),
          });
        }
      }
    } catch {
      /* ignore if browser does not implement navigator.modelContext */
    }
  }

  function removeWebMcpSurface() {
    try {
      delete window.__VEST_MCP__;
    } catch {
      /* ignore */
    }
  }

  const onApiRequest = (ev) => {
    const parsed = parseIn(ev);
    if (!verifyNonce(parsed)) return;
    void handleApiRequest(parsed.reqId, parsed.op, parsed.payload || {});
  };

  const onWebMcpResponse = (ev) => {
    const parsed = parseIn(ev);
    if (!verifyNonce(parsed) || !parsed.reqId) return;
    const entry = webMcpPending.get(parsed.reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    webMcpPending.delete(parsed.reqId);
    if (parsed.error) entry.reject(new Error(parsed.error));
    else entry.resolve(parsed.result);
  };

  const onWebMcpSync = (ev) => {
    const parsed = parseIn(ev);
    if (!verifyNonce(parsed)) return;
    if (parsed.enabled === true) {
      installWebMcpSurface(parsed.tools || []);
    } else {
      removeWebMcpSurface();
    }
  };

  const onTeardown = (ev) => {
    const parsed = parseIn(ev);
    if (!verifyNonce(parsed)) return;
    tornDown = true;
    activeNonce = '';
    primaryBearer = null;
    accountTokenCache.clear();
    accountTokenInflight.clear();
    removeWebMcpSurface();
    if (rawOrigFetch) window.fetch = rawOrigFetch;
    if (XHR?.prototype && origXhrOpen) XHR.prototype.open = origXhrOpen;
    if (XHR?.prototype && origXhrSetHeader) XHR.prototype.setRequestHeader = origXhrSetHeader;
    window.removeEventListener('vmb:api-request', onApiRequest);
    window.removeEventListener('vmb:webmcp-response', onWebMcpResponse);
    window.removeEventListener('vmb:webmcp-sync', onWebMcpSync);
    window.removeEventListener('vmb:bridge-teardown', onTeardown);
    delete root.dataset.vmbBridgeReady;
  };

  window.addEventListener('vmb:api-request', onApiRequest);
  window.addEventListener('vmb:webmcp-response', onWebMcpResponse);
  window.addEventListener('vmb:webmcp-sync', onWebMcpSync);
  window.addEventListener('vmb:bridge-teardown', onTeardown);
})();
