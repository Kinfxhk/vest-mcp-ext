// Vest MCP Bridge — Tool & Resource Executor with Permission & Guardrail Enforcement (Pure ES module)
// Runs strictly inside the isolated MV3 Service Worker.
import {
  createAuditEntry,
  evaluateToolPermission,
  validateWriteGuardrails,
} from '../shared/guardrails.js';
import { TOOL_BY_NAME } from '../shared/tools.js';

function normalizeSymbol(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase();
}

function normalizeSide(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'long' || s === 'buy') return 'long';
  if (s === 'short' || s === 'sell') return 'short';
  return '';
}

function unwrapArray(resp, keys = ['items', 'results', 'data']) {
  if (Array.isArray(resp)) return resp;
  if (!resp || typeof resp !== 'object') return [];
  for (const k of keys) {
    if (Array.isArray(resp[k])) return resp[k];
    if (resp.data && Array.isArray(resp.data[k])) return resp.data[k];
  }
  return [];
}

export function resolveTickerPrice(tickerData, symbol) {
  const target = normalizeSymbol(symbol);
  if (!target || !tickerData) return NaN;
  const list = unwrapArray(tickerData, ['tickers', 'items', 'results']);
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const sym = normalizeSymbol(item.symbol || '');
    if (sym === target || sym === `${target}-PERP` || `${sym}-PERP` === target) {
      const candidates = [item.markPrice, item.closePrice, item.lastPrice, item.indexPrice, item.price];
      for (const raw of candidates) {
        const px = Number(raw);
        if (Number.isFinite(px) && px > 0) return px;
      }
    }
  }
  return NaN;
}

/**
 * Create a pure, unit-testable MCP tool & resource executor.
 */
export function createMcpExecutor({
  getSettings,
  bridgeCall,
  getWorkspaceSnapshot = () => ({ url: '', symbol: '', hasSession: false, keepAwakeRunning: false }),
  getAuditLog = async () => [],
  recordAudit = async () => {},
  confirmWrite = async () => false,
}) {
  async function executeTool(toolName, rawArgs = {}, meta = {}) {
    const start = Date.now();
    const source = meta.source || 'local-mcp';
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const settings = typeof getSettings === 'function' ? await getSettings() : null;
    const toolDef = TOOL_BY_NAME[toolName];
    const category = toolDef?.category || 'read';

    const finish = async (res, auditStatus) => {
      await recordAudit(
        createAuditEntry({
          toolName,
          category,
          status: auditStatus,
          args,
          durationMs: Date.now() - start,
          error: res.ok ? null : res.error || res.code,
          source,
        }),
      );
      return res;
    };

    const perm = evaluateToolPermission(toolName, settings, { source });
    if (!perm.allowed) {
      return finish({ ok: false, code: perm.code, error: perm.reason }, 'blocked');
    }

    // ---- READ TOOLS ----
    try {
      if (toolName === 'vest_get_workspace') {
        const snap = await getWorkspaceSnapshot();
        return finish({ ok: true, data: snap }, 'allowed');
      }

      if (toolName === 'vest_get_accounts') {
        const [activeRes, balRes] = await Promise.all([
          bridgeCall('get-active-accounts', {}),
          bridgeCall('get-accounts-balances', {}).catch(() => ({ ok: false, data: null })),
        ]);
        if (!activeRes?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: activeRes?.error || 'Failed to fetch accounts' }, 'error');
        }
        return finish(
          {
            ok: true,
            data: {
              accounts: unwrapArray(activeRes.data, ['accounts', 'items', 'results']),
              balances: balRes?.ok ? unwrapArray(balRes.data, ['accounts', 'items', 'results']) : [],
            },
          },
          'allowed',
        );
      }

      if (toolName === 'vest_get_positions') {
        const res = await bridgeCall('get-opened-positions', { accountId: args.accountId });
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Failed to fetch positions' }, 'error');
        }
        let positions = unwrapArray(res.data, ['positions', 'items', 'results']);
        const symFilter = normalizeSymbol(args.symbol);
        if (symFilter) {
          positions = positions.filter((p) => normalizeSymbol(p?.symbol) === symFilter);
        }
        return finish({ ok: true, data: { count: positions.length, positions } }, 'allowed');
      }

      if (toolName === 'vest_get_open_orders') {
        const res = await bridgeCall('get-opened-orders', { accountId: args.accountId });
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Failed to fetch open orders' }, 'error');
        }
        let orders = unwrapArray(res.data, ['orders', 'items', 'results']);
        const symFilter = normalizeSymbol(args.symbol);
        if (symFilter) {
          orders = orders.filter((o) => normalizeSymbol(o?.symbol) === symFilter);
        }
        return finish({ ok: true, data: { count: orders.length, orders } }, 'allowed');
      }

      if (toolName === 'vest_get_trade_history') {
        const limit = Math.max(1, Math.min(200, Math.floor(Number(args.limit) || 50)));
        const res = await bridgeCall('get-trade-history', { accountId: args.accountId, limit });
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Failed to fetch trade history' }, 'error');
        }
        let trades = unwrapArray(res.data, ['positions', 'trades', 'fills', 'items', 'results']);
        const symFilter = normalizeSymbol(args.symbol);
        if (symFilter) {
          trades = trades.filter((tr) => normalizeSymbol(tr?.symbol) === symFilter);
        }
        return finish({ ok: true, data: { count: trades.length, trades: trades.slice(0, limit) } }, 'allowed');
      }

      if (toolName === 'vest_get_tickers') {
        const symFilter = normalizeSymbol(args.symbol);
        const res = await bridgeCall('get-ticker-24hr', symFilter ? { symbol: symFilter } : {});
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Failed to fetch tickers' }, 'error');
        }
        let tickers = unwrapArray(res.data, ['tickers', 'items', 'results']);
        if (symFilter) {
          tickers = tickers.filter((tk) => normalizeSymbol(tk?.symbol) === symFilter);
        }
        return finish({ ok: true, data: { count: tickers.length, tickers } }, 'allowed');
      }

      if (toolName === 'vest_get_orderbook') {
        const symbol = normalizeSymbol(args.symbol);
        if (!symbol) return finish({ ok: false, code: 'INVALID_PARAMS', error: 'symbol is required' }, 'error');
        const limit = Math.max(5, Math.min(100, Math.floor(Number(args.limit) || 20)));
        const res = await bridgeCall('get-orderbook', { symbol, limit });
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Failed to fetch orderbook' }, 'error');
        }
        return finish({ ok: true, data: { symbol, orderbook: res.data } }, 'allowed');
      }

      if (toolName === 'vest_get_klines') {
        const symbol = normalizeSymbol(args.symbol);
        if (!symbol) return finish({ ok: false, code: 'INVALID_PARAMS', error: 'symbol is required' }, 'error');
        const interval = typeof args.interval === 'string' && args.interval.trim() ? args.interval.trim() : '15m';
        const limit = Math.max(1, Math.min(500, Math.floor(Number(args.limit) || 100)));
        const res = await bridgeCall('get-klines', { symbol, interval, limit });
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Failed to fetch klines' }, 'error');
        }
        const rawCandles = Array.isArray(res.data)
          ? res.data
          : Array.isArray(res.data?.data)
            ? res.data.data
            : null;
        const klines = rawCandles ? rawCandles.slice(0, limit) : res.data;
        return finish({ ok: true, data: { symbol, interval, count: Array.isArray(klines) ? klines.length : 0, klines } }, 'allowed');
      }

      if (toolName === 'vest_get_funding_rates') {
        const symFilter = normalizeSymbol(args.symbol);
        const res = await bridgeCall('get-funding-rates', symFilter ? { symbol: symFilter } : {});
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Failed to fetch funding rates' }, 'error');
        }
        const tickers = unwrapArray(res.data, ['tickers', 'items', 'results']);
        const matched = tickers.filter((tk) => !symFilter || normalizeSymbol(tk?.symbol) === symFilter);
        const rates = [];
        const unavailable = [];
        for (const tk of matched) {
          const rawRate = tk.oneHrFundingRate ?? tk.fundingRate ?? tk.lastFundingRate ?? tk.predictedFundingRate;
          if (rawRate === null || rawRate === undefined || rawRate === '' || !Number.isFinite(Number(rawRate))) {
            unavailable.push(tk.symbol || 'UNKNOWN');
            continue;
          }
          rates.push({
            symbol: tk.symbol,
            oneHrFundingRate: String(rawRate),
            fundingRate: String(rawRate),
            cumFunding: tk.cumFunding ?? null,
            markPrice: tk.markPrice ?? tk.closePrice ?? tk.lastPrice ?? null,
            indexPrice: tk.indexPrice ?? null,
            status: tk.status ?? null,
          });
        }
        if (rates.length === 0) {
          return finish(
            {
              ok: false,
              code: 'FUNDING_RATE_UNAVAILABLE',
              error: symFilter
                ? `Funding rate unavailable for symbol "${symFilter}".`
                : 'No funding rate data returned by Vest market API.',
            },
            'error',
          );
        }
        return finish(
          {
            ok: true,
            data: {
              count: rates.length,
              rates,
              ...(unavailable.length > 0 ? { unavailableSymbols: unavailable } : {}),
            },
          },
          'allowed',
        );
      }

      // ---- WRITE / EXECUTION TOOLS ----
      let resolvedNotionalUsd = Number(args.notionalUsd);
      if (toolName === 'vest_place_order') {
        const symbol = normalizeSymbol(args.symbol);
        const side = normalizeSide(args.side);
        const qty = Number(args.qty);
        if (!symbol) return finish({ ok: false, code: 'INVALID_PARAMS', error: 'Valid symbol is required' }, 'error');
        if (!side) return finish({ ok: false, code: 'INVALID_PARAMS', error: 'Valid side (long/short) is required' }, 'error');
        if (!Number.isFinite(qty) || qty <= 0) {
          return finish({ ok: false, code: 'INVALID_PARAMS', error: 'Positive qty is required' }, 'error');
        }
        if (!(Number.isFinite(resolvedNotionalUsd) && resolvedNotionalUsd > 0)) {
          let refPrice = Number(args.price);
          if (!(Number.isFinite(refPrice) && refPrice > 0)) {
            const latestRes = await bridgeCall('get-ticker-latest', { symbol }).catch(() => null);
            if (latestRes?.ok) refPrice = resolveTickerPrice(latestRes.data, symbol);
          }
          if (!(Number.isFinite(refPrice) && refPrice > 0)) {
            const tRes = await bridgeCall('get-ticker-24hr', { symbol }).catch(() => null);
            if (tRes?.ok) refPrice = resolveTickerPrice(tRes.data, symbol);
          }
          if (Number.isFinite(refPrice) && refPrice > 0) {
            resolvedNotionalUsd = qty * refPrice;
          }
        }
      }

      const guard = validateWriteGuardrails({
        toolName,
        args,
        settings,
        resolvedNotionalUsd,
        source,
      });
      if (!guard.allowed) {
        return finish({ ok: false, code: guard.code, error: guard.reason }, 'blocked');
      }

      if (guard.requireConfirmation) {
        const approved = await confirmWrite({
          toolName,
          args,
          locale: settings?.locale || 'en',
        });
        if (!approved) {
          return finish(
            { ok: false, code: 'USER_REJECTED', error: 'Action rejected by user in confirmation window.' },
            'rejected',
          );
        }
      }

      const auditOkStatus = guard.requireConfirmation ? 'confirmed' : 'allowed';

      if (toolName === 'vest_place_order') {
        const symbol = normalizeSymbol(args.symbol);
        const side = normalizeSide(args.side);
        const orderType = String(args.orderType || 'market').toLowerCase() === 'limit' ? 'limit' : 'market';
        const body = {
          symbol,
          side,
          orderType,
          quantity: String(args.qty),
          timeInForce: args.timeInForce || (orderType === 'market' ? 'IOC' : 'GTC'),
        };
        if (Number(args.price) > 0) body.price = String(args.price);
        if (Number(args.leverage) > 0) body.leverage = String(args.leverage);
        const res = await bridgeCall('positions-open', { accountId: args.accountId, body });
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Order placement failed' }, 'error');
        }
        return finish({ ok: true, data: { notionalUsd: resolvedNotionalUsd, order: res.data } }, auditOkStatus);
      }

      if (toolName === 'vest_cancel_order') {
        const orderId = String(args.orderId || '').trim();
        if (!orderId) return finish({ ok: false, code: 'INVALID_PARAMS', error: 'orderId is required' }, 'error');
        const body = { orderId };
        if (args.symbol) body.symbol = normalizeSymbol(args.symbol);
        const res = await bridgeCall('positions-cancel-order', { accountId: args.accountId, body });
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Cancel order failed' }, 'error');
        }
        return finish({ ok: true, data: res.data }, auditOkStatus);
      }

      if (toolName === 'vest_close_position') {
        const symbol = normalizeSymbol(args.symbol);
        const positionId = String(args.positionId || '').trim();
        if (!positionId) {
          return finish({ ok: false, code: 'INVALID_PARAMS', error: 'positionId is required' }, 'error');
        }
        const orderType = String(args.orderType || 'market').toLowerCase() === 'limit' ? 'limit' : 'market';
        const isPartial = Number(args.qty) > 0;
        const op = isPartial ? 'positions-reduce' : 'positions-close';
        const body = isPartial
          ? {
              positionId,
              ...(symbol ? { symbol } : {}),
              orderType,
              quantity: String(args.qty),
              reduceOnly: true,
              ...(Number(args.price) > 0 ? { price: String(args.price) } : {}),
            }
          : {
              positionId,
              ...(symbol ? { symbol } : {}),
              orderType,
              ...(Number(args.price) > 0 ? { limitPrice: String(args.price) } : {}),
            };
        const res = await bridgeCall(op, { accountId: args.accountId, body });
        if (!res?.ok) {
          return finish({ ok: false, code: 'VEST_API_ERROR', error: res?.error || 'Close position failed' }, 'error');
        }
        return finish({ ok: true, data: res.data }, auditOkStatus);
      }

      if (toolName === 'vest_set_tp_sl') {
        const positionId = String(args.positionId || '').trim();
        if (!positionId) return finish({ ok: false, code: 'INVALID_PARAMS', error: 'positionId is required' }, 'error');

        let stopPrice = Number(args.stopPrice);
        if (args.autoBreakeven === true && !(stopPrice > 0)) {
          const posRes = await bridgeCall('get-opened-positions', { accountId: args.accountId });
          const list = unwrapArray(posRes?.data, ['positions', 'items', 'results']);
          const pos = list.find((p) => String(p?.positionId ?? p?.id ?? '') === positionId);
          stopPrice = Number(pos?.openPrice ?? pos?.entryPrice ?? pos?.avgEntryPrice);
        }

        const results = {};
        if (Number.isFinite(stopPrice) && stopPrice > 0) {
          const op = args.stopLossId ? 'stop-loss-update' : 'stop-loss-create';
          const slBody = {
            positionId,
            executionType: String(args.executionType || 'market').toLowerCase() === 'limit' ? 'limit' : 'market',
            triggerPrice: String(stopPrice),
            ...(args.stopLossId ? { stopLossId: String(args.stopLossId) } : {}),
          };
          const slRes = await bridgeCall(op, { accountId: args.accountId, body: slBody });
          if (!slRes?.ok) {
            return finish({ ok: false, code: 'VEST_API_ERROR', error: slRes?.error || 'Set SL failed' }, 'error');
          }
          results.stopLoss = slRes.data;
        }

        if (Number(args.takeProfitPrice) > 0) {
          const tpBody = {
            positionId,
            executionType: String(args.executionType || 'market').toLowerCase() === 'limit' ? 'limit' : 'market',
            triggerPrice: String(args.takeProfitPrice),
          };
          const tpRes = await bridgeCall('take-profit-create', { accountId: args.accountId, body: tpBody });
          if (!tpRes?.ok) {
            return finish({ ok: false, code: 'VEST_API_ERROR', error: tpRes?.error || 'Set TP failed' }, 'error');
          }
          results.takeProfit = tpRes.data;
        }

        return finish({ ok: true, data: results }, auditOkStatus);
      }

      if (toolName === 'vest_switch_workspace') {
        const symbol = normalizeSymbol(args.symbol);
        const hasAccountId =
          args.accountId !== undefined &&
          args.accountId !== null &&
          (typeof args.accountId !== 'string' || args.accountId.trim() !== '');
        if (hasAccountId) {
          return finish(
            {
              ok: false,
              code: 'ACCOUNT_SWITCH_UNSUPPORTED',
              error:
                'Programmatic UI account switching is not supported on Vest Markets. Pass accountId directly to individual read/write tools instead.',
            },
            'error',
          );
        }
        if (!symbol) {
          return finish({ ok: false, code: 'INVALID_PARAMS', error: 'symbol is required' }, 'error');
        }
        const navRes = await bridgeCall('navigate-symbol', { symbol });
        if (!navRes?.ok) {
          return finish({ ok: false, code: 'NAVIGATE_FAILED', error: navRes?.error || 'Navigation failed' }, 'error');
        }
        return finish({ ok: true, data: { symbol, navigated: navRes.data } }, auditOkStatus);
      }

      return finish({ ok: false, code: 'UNKNOWN_TOOL', error: `Unsupported tool: ${toolName}` }, 'error');
    } catch (err) {
      return finish({ ok: false, code: 'INTERNAL_ERROR', error: String(err?.message || err) }, 'error');
    }
  }

  async function readResource(uri) {
    if (uri === 'vest://workspace') {
      return { ok: true, data: await getWorkspaceSnapshot() };
    }
    if (uri === 'vest://accounts') {
      return executeTool('vest_get_accounts', {}, { source: 'resource' });
    }
    if (uri === 'vest://positions') {
      return executeTool('vest_get_positions', {}, { source: 'resource' });
    }
    if (uri === 'vest://orders') {
      return executeTool('vest_get_open_orders', {}, { source: 'resource' });
    }
    if (uri === 'vest://audit-log') {
      return { ok: true, data: await getAuditLog() };
    }
    return { ok: false, error: `Unknown resource: ${uri}` };
  }

  return { executeTool, readResource };
}
