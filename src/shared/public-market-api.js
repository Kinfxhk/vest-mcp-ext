// Vest MCP Bridge — Public Vest Market API (/v2/*) Client (Pure ES module)
// Runs directly in the MV3 Service Worker (host_permissions: https://server-prod.hz.vestmarkets.com/*)
// so public market queries never touch the Vest page DOM or MAIN-world bridge.
import { VEST_MARKET_API_ORIGIN } from './constants.js';

const FETCH_TIMEOUT_MS = 18_000;
const PUBLIC_OPS = new Set([
  'get-ticker-24hr',
  'get-ticker-latest',
  'get-orderbook',
  'get-klines',
  'get-funding-rates',
]);

export function isPublicMarketOp(op) {
  return PUBLIC_OPS.has(op);
}

export function resolvePublicMarketUrl(op, payload = {}) {
  const sym = typeof payload.symbol === 'string' ? payload.symbol.trim().toUpperCase() : '';
  const safeSym = /^[A-Z0-9._-]{1,32}$/.test(sym) ? sym : '';
  const limit = Math.max(1, Math.min(500, Math.floor(Number(payload.limit) || 50)));
  const interval =
    typeof payload.interval === 'string' && /^[0-9]+[mhdwM]$/.test(payload.interval.trim())
      ? payload.interval.trim()
      : '15m';

  switch (op) {
    case 'get-ticker-24hr':
      return safeSym
        ? `${VEST_MARKET_API_ORIGIN}/v2/ticker/24hr?symbols=${encodeURIComponent(safeSym)}`
        : `${VEST_MARKET_API_ORIGIN}/v2/ticker/24hr`;
    case 'get-ticker-latest':
    case 'get-funding-rates':
      return safeSym
        ? `${VEST_MARKET_API_ORIGIN}/v2/ticker/latest?symbols=${encodeURIComponent(safeSym)}`
        : `${VEST_MARKET_API_ORIGIN}/v2/ticker/latest`;
    case 'get-orderbook':
      if (!safeSym) return null;
      return `${VEST_MARKET_API_ORIGIN}/v2/depth?symbol=${encodeURIComponent(safeSym)}&limit=${Math.min(100, limit)}`;
    case 'get-klines':
      if (!safeSym) return null;
      return `${VEST_MARKET_API_ORIGIN}/v2/klines?symbol=${encodeURIComponent(safeSym)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
    default:
      return null;
  }
}

export async function fetchPublicMarketApi(op, payload = {}, fetchImpl = globalThis.fetch) {
  const url = resolvePublicMarketUrl(op, payload);
  if (!url) {
    return { ok: false, status: 400, data: null, error: 'INVALID_PUBLIC_MARKET_PARAMS' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 500, data: null, error: 'FETCH_UNAVAILABLE' };
  }

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const data = await res.json().catch(() => null);
    return {
      ok: res.ok,
      status: res.status,
      data,
      error: res.ok ? null : data?.detail || data?.message || data?.error || `HTTP_${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: String(err?.message || err).slice(0, 160),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
