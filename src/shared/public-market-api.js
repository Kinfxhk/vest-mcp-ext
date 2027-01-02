// Vest MCP Bridge — Public Vest Market API Client (Pure ES module)
// Runs directly in the MV3 Service Worker so public market queries never touch the Vest page
// DOM or MAIN-world bridge. The legacy server-prod.hz.vestmarkets.com host is retired:
// tickers and candles come from the API gateway, depth from the public market-data socket.
import { VEST_MARKET_API_ORIGIN, VEST_MARKET_WS_URL } from './constants.js';

const FETCH_TIMEOUT_MS = 8_000;
const DEPTH_TIMEOUT_MS = 8_000;
const UNKNOWN_SYMBOL_CODE = 1121;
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

function parseParams(payload = {}) {
  const sym = typeof payload.symbol === 'string' ? payload.symbol.trim().toUpperCase() : '';
  const rawInterval = typeof payload.interval === 'string' ? payload.interval.trim() : '';
  return {
    hasSymbol: sym !== '',
    symbol: /^[A-Z0-9._-]{1,32}$/.test(sym) ? sym : '',
    limit: Math.max(1, Math.min(500, Math.floor(Number(payload.limit) || 50))),
    interval: rawInterval === '' ? '15m' : /^[0-9]+[mhdwM]$/.test(rawInterval) ? rawInterval : '',
  };
}

export function resolvePublicMarketUrl(op, payload = {}) {
  const { hasSymbol, symbol, limit, interval } = parseParams(payload);
  // A malformed filter must fail instead of silently widening to every market.
  if (hasSymbol && !symbol) return null;
  const query = symbol ? `?symbols=${encodeURIComponent(symbol)}` : '';

  switch (op) {
    case 'get-ticker-24hr':
      return `${VEST_MARKET_API_ORIGIN}/v3/ticker/24hr${query}`;
    case 'get-ticker-latest':
    case 'get-funding-rates':
      return `${VEST_MARKET_API_ORIGIN}/v3/ticker/latest${query}`;
    case 'get-orderbook':
      return symbol ? VEST_MARKET_WS_URL : null;
    case 'get-klines':
      if (!symbol || !interval) return null;
      return `${VEST_MARKET_API_ORIGIN}/v2/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
    default:
      return null;
  }
}

const fail = (status, error, data = null) => ({ ok: false, status, data, error });
const succeed = (data) => ({ ok: true, status: 200, data, error: null });

async function getJson(url, fetchImpl) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const data = await res.json().catch(() => null);
    if (res.ok) return data === null ? fail(502, 'INVALID_MARKET_RESPONSE') : succeed(data);
    return fail(res.status, data?.msg || data?.detail || data?.message || data?.error || `HTTP_${res.status}`, data);
  } catch (err) {
    return fail(0, String(err?.message || err).slice(0, 160));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Read one full top-of-book snapshot from `<symbol>@depth`, then close the socket. */
function fetchDepthSnapshot(symbol, limit, WebSocketImpl) {
  if (typeof WebSocketImpl !== 'function') return Promise.resolve(fail(500, 'WEBSOCKET_UNAVAILABLE'));
  const channel = `${symbol}@depth`;
  return new Promise((resolve) => {
    let sock = null;
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (sock) {
        sock.onopen = sock.onmessage = sock.onerror = sock.onclose = null;
        try {
          sock.close();
        } catch {
          /* already closed */
        }
      }
      resolve(result);
    };
    const timer = setTimeout(
      () => finish(fail(504, `No orderbook snapshot for ${symbol}; the market may be closed.`)),
      DEPTH_TIMEOUT_MS,
    );
    try {
      sock = new WebSocketImpl(VEST_MARKET_WS_URL);
    } catch (err) {
      finish(fail(0, String(err?.message || err).slice(0, 160)));
      return;
    }
    sock.onopen = () => sock.send(JSON.stringify({ method: 'SUBSCRIBE', params: [channel], id: 1 }));
    sock.onerror = () => finish(fail(0, 'ORDERBOOK_SOCKET_ERROR'));
    sock.onclose = () => finish(fail(0, 'ORDERBOOK_SOCKET_CLOSED'));
    sock.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event?.data ?? ''));
      } catch {
        return;
      }
      const outcome = Array.isArray(msg?.subscription_outcomes) ? msg.subscription_outcomes[0] : null;
      if (outcome && outcome.status !== 'registered') {
        finish(fail(400, `Orderbook unavailable for ${symbol}: ${outcome.reason || outcome.status}`, { code: UNKNOWN_SYMBOL_CODE }));
        return;
      }
      if (msg?.channel !== channel || !Array.isArray(msg.data?.bids) || !Array.isArray(msg.data?.asks)) return;
      finish(succeed({
        ...msg.data,
        bids: msg.data.bids.slice(0, limit),
        asks: msg.data.asks.slice(0, limit),
        ts_ms: msg.tsMs ?? null,
      }));
    };
  });
}

/** /v3/ticker/24hr carries only change and volume; prices live on /v3/ticker/latest. */
async function fetchTickers(url, payload, fetchImpl) {
  const [daily, latest] = await Promise.all([
    getJson(url, fetchImpl),
    getJson(resolvePublicMarketUrl('get-ticker-latest', payload), fetchImpl),
  ]);
  if (!daily.ok) return daily;
  if (!latest.ok) return latest;
  if (!Array.isArray(daily.data.tickers) || !Array.isArray(latest.data.tickers)) return daily;
  const bySymbol = new Map(latest.data.tickers.map((t) => [t?.symbol, t]));
  const tickers = daily.data.tickers.map((t) => {
    const live = bySymbol.get(t?.symbol);
    bySymbol.delete(t?.symbol);
    return live ? { ...live, ...t } : t;
  });
  return succeed({ ...daily.data, tickers: [...tickers, ...bySymbol.values()] });
}

function runOp(op, payload, fetchImpl, WebSocketImpl) {
  const url = resolvePublicMarketUrl(op, payload);
  if (!url) return Promise.resolve(fail(400, 'INVALID_PUBLIC_MARKET_PARAMS'));
  const { symbol, limit } = parseParams(payload);
  if (op === 'get-orderbook') return fetchDepthSnapshot(symbol, Math.min(100, limit), WebSocketImpl);
  if (op === 'get-ticker-24hr') return fetchTickers(url, payload, fetchImpl);
  return getJson(url, fetchImpl);
}

/** Map a name shown in the Vest UI (AAPL-PERP, GOLD-PERP, BTC) to its API symbol. */
async function resolveApiSymbol(symbol, fetchImpl) {
  const info = await getJson(`${VEST_MARKET_API_ORIGIN}/v3/exchangeInfo`, fetchImpl);
  const list = info.ok && Array.isArray(info.data.symbols) ? info.data.symbols : [];
  const wanted = [symbol, `${symbol}-PERP`];
  const hit = list.find((s) => wanted.includes(String(s?.symbol).toUpperCase()) ||
    wanted.includes(String(s?.displaySymbol).toUpperCase()));
  return hit ? String(hit.symbol).toUpperCase() : '';
}

export async function fetchPublicMarketApi(
  op,
  payload = {},
  fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket,
) {
  if (!resolvePublicMarketUrl(op, payload)) return fail(400, 'INVALID_PUBLIC_MARKET_PARAMS');
  if (typeof fetchImpl !== 'function') return fail(500, 'FETCH_UNAVAILABLE');

  const res = await runOp(op, payload, fetchImpl, WebSocketImpl);
  const { symbol } = parseParams(payload);
  if (res.ok || !symbol || res.data?.code !== UNKNOWN_SYMBOL_CODE) return res;

  const apiSymbol = await resolveApiSymbol(symbol, fetchImpl);
  if (!apiSymbol || apiSymbol === symbol) return res;
  const retried = await runOp(op, { ...payload, symbol: apiSymbol }, fetchImpl, WebSocketImpl);
  return retried.ok ? { ...retried, symbol: apiSymbol } : retried;
}
