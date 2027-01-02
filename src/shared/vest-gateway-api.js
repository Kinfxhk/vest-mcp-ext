// Vest MCP Bridge — Authenticated Vest v3 Gateway API Client (Pure ES module)
// Runs STRICTLY inside the isolated MV3 Service Worker (host_permissions: https://api-gateway.hz.vestmarkets.com/*).
// Page scripts can NEVER invoke this client, intercept its responses, or bypass SW guardrails/confirmation.
// Session Bearer tokens are held strictly in ephemeral RAM (never persisted to chrome.storage or logged).
import { VEST_GATEWAY_ORIGIN } from './constants.js';

const ACCOUNT_TOKEN_TTL_MS = 4 * 60 * 1000;
const FETCH_TIMEOUT_MS = 18_000;
const SENSITIVE_KEY_RE =
  /^(?:authorization|token|access_?token|account_?token|refresh_?token|jwt|cookie|set-cookie|secret|api_?key)$/i;

export function isPrimaryVestPath(pathname) {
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

export function decodeJwtPayload(bearer) {
  if (typeof bearer !== 'string') return null;
  const parts = bearer.replace(/^\s*Bearer\s+/i, '').trim().split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4;
    if (pad === 2) b64 += '==';
    else if (pad === 3) b64 += '=';
    else if (pad === 1) return null;
    const decoded =
      typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function extractJwtAccountId(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const c = payload.accountId ?? payload.account_id ?? payload.sub_account_id ?? payload.subAccountId ?? null;
  if (typeof c === 'number' && Number.isFinite(c)) return String(c);
  if (typeof c === 'string' && c.trim()) return c.trim();
  return null;
}

export function scrubGatewayPayload(val, depth = 0) {
  if (val === null || val === undefined || depth > 6) return null;
  if (typeof val === 'string') {
    if (/^\s*Bearer\s+\S+/i.test(val) || /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(val.trim())) {
      return '[REDACTED]';
    }
    return val.length > 4000 ? val.slice(0, 4000) : val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.slice(0, 500).map((x) => scrubGatewayPayload(x, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_KEY_RE.test(k)) continue;
      out[k] = scrubGatewayPayload(v, depth + 1);
    }
    return out;
  }
  return null;
}

export function resolveGatewayEndpoint(op, payload = {}) {
  const limit = Math.max(1, Math.min(500, Math.floor(Number(payload.limit) || 50)));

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

export function createVestGatewayClient({ fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  let primaryBearer = null;
  const accountTokenCache = new Map(); // accountId -> { token, expiresAt }
  const accountTokenInflight = new Map(); // accountId -> Promise<string>

  async function fetchWithTimeout(url, init) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
    try {
      return await fetchImpl(url, ctrl ? { ...init, signal: ctrl.signal } : init);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function observeBearer(bearer, pathname = '') {
    if (typeof bearer !== 'string') return false;
    const trimmed = bearer.trim();
    if (!/^Bearer\s+\S+/i.test(trimmed)) return false;

    // Page observations can arrive after rotation and carry no reliable session binding.
    // Only a lookup started by this worker under the current primary may seed the cache.
    if (extractJwtAccountId(decodeJwtPayload(trimmed))) return false;
    if (!isPrimaryVestPath(pathname)) return false;
    if (trimmed !== primaryBearer) {
      accountTokenCache.clear();
      accountTokenInflight.clear();
      primaryBearer = trimmed;
    }
    return true;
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
      const res = await fetchWithTimeout(`${VEST_GATEWAY_ORIGIN}/v3/auth/account-token`, {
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
      if (accountTokenInflight.get(id) !== p) throw new Error('VEST_SESSION_CHANGED');
      accountTokenCache.set(id, { token: bearer, expiresAt: Date.now() + ACCOUNT_TOKEN_TTL_MS });
      return bearer;
    })().finally(() => {
      if (accountTokenInflight.get(id) === p) accountTokenInflight.delete(id);
    });
    accountTokenInflight.set(id, p);
    return p;
  }

  async function callGatewayApi(op, payload = {}, checkWrite) {
    const spec = resolveGatewayEndpoint(op, payload);
    if (!spec) {
      return { ok: false, status: 400, data: null, error: 'UNSUPPORTED_OP' };
    }
    if (!primaryBearer) {
      return { ok: false, status: 401, data: null, error: 'NO_VEST_SESSION' };
    }

    try {
      const session = primaryBearer;
      const headers = {
        Authorization:
          spec.useAccountToken && payload?.accountId
            ? await getAccountToken(payload.accountId)
            : primaryBearer,
      };
      if (checkWrite) {
        const blocked = await checkWrite();
        if (blocked) return blocked;
      }
      if (session !== primaryBearer) throw new Error('VEST_SESSION_CHANGED');
      const init = { method: spec.method, headers };
      if (spec.method !== 'GET' && payload?.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(payload.body);
      }
      const res = await fetchWithTimeout(`${VEST_GATEWAY_ORIGIN}${spec.path}`, init);
      const data = await res.json().catch(() => null);
      return {
        ok: res.ok,
        status: res.status,
        data: scrubGatewayPayload(data),
        error: res.ok ? null : data?.msg || data?.message || data?.error || `HTTP_${res.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: null,
        error: String(err?.message || err).slice(0, 160),
      };
    }
  }

  return {
    observeBearer,
    callGatewayApi,
    hasSession() {
      return !!primaryBearer;
    },
    clearSession() {
      primaryBearer = null;
      accountTokenCache.clear();
      accountTokenInflight.clear();
    },
  };
}
