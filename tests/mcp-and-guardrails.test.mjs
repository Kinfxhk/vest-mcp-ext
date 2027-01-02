import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpExecutor, resolveTickerPrice } from '../src/background/mcp-executor.js';
import {
  createAuditEntry,
  evaluateToolPermission,
  redactArgsForAudit,
  validateWriteGuardrails,
} from '../src/shared/guardrails.js';
import { createMcpRouter, JSONRPC_ERRORS, listEnabledTools } from '../src/shared/mcp-protocol.js';
import {
  fetchPublicMarketApi,
  isPublicMarketOp,
  resolvePublicMarketUrl,
} from '../src/shared/public-market-api.js';
import {
  buildLoopbackWsUrl,
  createDefaultSettings,
  generateAuthToken,
  isStrictLoopbackWsUrl,
  verifyAuthToken,
} from '../src/shared/settings.js';
import { READ_TOOLS, WRITE_TOOLS } from '../src/shared/tools.js';
import { createVestGatewayClient } from '../src/shared/vest-gateway-api.js';

test('default settings: read tools ON, write tools OFF, webMcpEnabled OFF, kill switch OFF', () => {
  const s = createDefaultSettings();
  assert.equal(s.mcp.webMcpEnabled, false);
  assert.equal(s.permissions.readEnabled, true);
  assert.equal(s.permissions.writeEnabled, false);
  assert.equal(s.safety.killSwitch, false);
  assert.equal(s.keepAwake.enabled, true);
  assert.equal(s.promoHelper.enabled, true);
  assert.equal(s.promoHelper.autoFillEmpty, false);

  for (const rt of READ_TOOLS) {
    assert.equal(evaluateToolPermission(rt.name, s).allowed, true);
  }
  for (const wt of WRITE_TOOLS) {
    const res = evaluateToolPermission(wt.name, s);
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'WRITE_CATEGORY_DISABLED');
  }
});

test('page-level WebMCP is strictly READ-ONLY even when write tools are enabled for local MCP', async () => {
  const s = createDefaultSettings();
  s.mcp.webMcpEnabled = true;
  s.permissions.writeEnabled = true;
  for (const wt of WRITE_TOOLS) {
    s.permissions.tools[wt.name] = true;
  }

  assert.equal(listEnabledTools(s, { source: 'local-mcp' }).length, READ_TOOLS.length + WRITE_TOOLS.length);
  assert.equal(listEnabledTools(s, { source: 'webmcp' }).length, READ_TOOLS.length);

  for (const wt of WRITE_TOOLS) {
    const res = evaluateToolPermission(wt.name, s, { source: 'webmcp' });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'WEBMCP_WRITE_FORBIDDEN');
  }

  const executor = createMcpExecutor({
    getSettings: () => s,
    bridgeCall: async () => {
      throw new Error('bridgeCall must NEVER be reached for WebMCP write');
    },
    confirmWrite: async () => true,
  });

  const router = createMcpRouter({
    getSettings: () => s,
    executeTool: executor.executeTool,
    readResource: executor.readResource,
  });

  const webMcpList = await router({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { source: 'webmcp' });
  assert.equal(webMcpList.result.tools.length, READ_TOOLS.length);

  const webMcpWrite = await router(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'vest_place_order', arguments: { symbol: 'BTC-PERP', side: 'long', qty: 0.001, notionalUsd: 50 } },
    },
    { source: 'webmcp' },
  );
  assert.equal(webMcpWrite.result.isError, true);
  assert.equal(JSON.parse(webMcpWrite.result.content[0].text).code, 'WEBMCP_WRITE_FORBIDDEN');
});

test('per-tool toggle & kill switch override write permissions', () => {
  const s = createDefaultSettings();
  s.permissions.writeEnabled = true;
  s.permissions.tools.vest_place_order = true;
  assert.equal(evaluateToolPermission('vest_place_order', s).allowed, true);
  assert.equal(evaluateToolPermission('vest_cancel_order', s).allowed, false);

  // Emergency Kill Switch immediately blocks all write tools
  s.safety.killSwitch = true;
  const blocked = evaluateToolPermission('vest_place_order', s);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, 'KILL_SWITCH_ACTIVE');
});

test('write safety guardrails enforce notional cap, leverage cap, and fail-closed unknown notional', () => {
  const s = createDefaultSettings();
  s.permissions.writeEnabled = true;
  s.permissions.tools.vest_place_order = true;
  s.safety.maxOrderNotionalUsd = 500;
  s.safety.maxLeverage = 10;

  // Unknown notional -> fail closed
  assert.equal(
    validateWriteGuardrails({ toolName: 'vest_place_order', args: { symbol: 'BTC-PERP', side: 'long', qty: 0.01 }, settings: s }).code,
    'NOTIONAL_UNKNOWN',
  );

  // Exceeds notional cap
  assert.equal(
    validateWriteGuardrails({
      toolName: 'vest_place_order',
      args: { symbol: 'BTC-PERP', side: 'long', qty: 1 },
      settings: s,
      resolvedNotionalUsd: 650,
    }).code,
    'NOTIONAL_LIMIT_EXCEEDED',
  );

  // Exceeds leverage cap
  assert.equal(
    validateWriteGuardrails({
      toolName: 'vest_place_order',
      args: { symbol: 'BTC-PERP', side: 'long', qty: 0.005, leverage: 25 },
      settings: s,
      resolvedNotionalUsd: 250,
    }).code,
    'LEVERAGE_LIMIT_EXCEEDED',
  );

  // Within limits
  const ok = validateWriteGuardrails({
    toolName: 'vest_place_order',
    args: { symbol: 'BTC-PERP', side: 'long', qty: 0.005, leverage: 5 },
    settings: s,
    resolvedNotionalUsd: 250,
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.requireConfirmation, true);
});

test('MCP JSON-RPC 2.0 router handles initialize, tools/list, tools/call, resources, and confirmation modal', async () => {
  const s = createDefaultSettings();
  const audit = [];
  let confirmResponse = false;

  const bridgeCalls = [];
  const executor = createMcpExecutor({
    getSettings: () => s,
    bridgeCall: async (op, payload) => {
      bridgeCalls.push({ op, payload });
      if (op === 'get-ticker-24hr') {
        return { ok: true, data: [{ symbol: 'BTC-PERP', markPrice: 50000, fundingRate: 0.0001 }] };
      }
      if (op === 'positions-open') {
        return { ok: true, data: { orderId: 'ord-123', status: 'filled' } };
      }
      return { ok: true, data: [] };
    },
    getWorkspaceSnapshot: () => ({ url: 'https://next.vestmarkets.com/trade/BTC-PERP', symbol: 'BTC-PERP', hasSession: true }),
    getAuditLog: async () => audit,
    recordAudit: async (entry) => audit.unshift(entry),
    confirmWrite: async () => confirmResponse,
  });

  const router = createMcpRouter({
    getSettings: () => s,
    executeTool: executor.executeTool,
    readResource: executor.readResource,
  });

  // initialize
  const initRes = await router({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(initRes.result.serverInfo.name, 'vest-mcp-bridge');

  // tools/list returns 9 read tools by default (0 write tools)
  const listRes = await router({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listRes.result.tools.length, READ_TOOLS.length);

  // tools/call read tool succeeds
  const tickRes = await router({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'vest_get_tickers', arguments: { symbol: 'BTC-PERP' } },
  });
  assert.equal(tickRes.result.isError, false);
  const parsedTick = JSON.parse(tickRes.result.content[0].text);
  assert.equal(parsedTick.count, 1);

  // tools/call write tool when disabled -> blocked
  const writeBlocked = await router({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'vest_place_order', arguments: { symbol: 'BTC-PERP', side: 'long', qty: 0.002 } },
  });
  assert.equal(writeBlocked.result.isError, true);
  assert.equal(JSON.parse(writeBlocked.result.content[0].text).code, 'WRITE_CATEGORY_DISABLED');

  // Enable write tool, user rejects confirmation modal
  s.permissions.writeEnabled = true;
  s.permissions.tools.vest_place_order = true;
  confirmResponse = false;
  const rejected = await router({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'vest_place_order', arguments: { symbol: 'BTC-PERP', side: 'long', qty: 0.002 } },
  });
  assert.equal(rejected.result.isError, true);
  assert.equal(JSON.parse(rejected.result.content[0].text).code, 'USER_REJECTED');

  // User approves confirmation modal -> executes order (notional = 0.002 * 50000 = $100 <= $500)
  confirmResponse = true;
  const approved = await router({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'vest_place_order', arguments: { symbol: 'BTC-PERP', side: 'long', qty: 0.002 } },
  });
  assert.equal(approved.result.isError, false);
  assert.equal(JSON.parse(approved.result.content[0].text).order.orderId, 'ord-123');

  // resources/list & resources/read
  const resList = await router({ jsonrpc: '2.0', id: 7, method: 'resources/list' });
  assert.equal(resList.result.resources.length, 5);
  const wsRead = await router({ jsonrpc: '2.0', id: 8, method: 'resources/read', params: { uri: 'vest://workspace' } });
  assert.equal(JSON.parse(wsRead.result.contents[0].text).symbol, 'BTC-PERP');

  // Unknown method
  const badMethod = await router({ jsonrpc: '2.0', id: 9, method: 'nonexistent/method' });
  assert.equal(badMethod.error.code, JSONRPC_ERRORS.METHOD_NOT_FOUND);
});

test('auth token validation, strict loopback WS URL enforcement, and audit redaction', () => {
  const token = generateAuthToken();
  assert.equal(token.length, 64);
  assert.equal(verifyAuthToken(token, token), true);
  const differentLastDigit = token.endsWith('0') ? '1' : '0';
  assert.equal(verifyAuthToken(token, token.slice(0, -1) + differentLastDigit), false);

  const validUrl = buildLoopbackWsUrl({ port: 3847, token });
  assert.equal(isStrictLoopbackWsUrl(validUrl), true);
  assert.equal(isStrictLoopbackWsUrl(`ws://0.0.0.0:3847/?token=${token}`), false);
  assert.equal(isStrictLoopbackWsUrl(`ws://evil.example.com:3847/?token=${token}`), false);
  assert.equal(isStrictLoopbackWsUrl(`wss://127.0.0.1:3847/?token=${token}`), false);
  assert.equal(isStrictLoopbackWsUrl('ws://127.0.0.1:3847/?token=short'), false);

  const redacted = redactArgsForAudit({
    symbol: 'BTC-PERP',
    token: 'super-secret-value',
    authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.abc.def',
    nested: 'Bearer xyz123',
  });
  assert.equal(redacted.symbol, 'BTC-PERP');
  assert.equal(redacted.token, '[REDACTED]');
  assert.equal(redacted.authorization, '[REDACTED]');
  assert.equal(redacted.nested, '[REDACTED]');

  const entry = createAuditEntry({ toolName: 'vest_get_positions', status: 'allowed' });
  assert.equal(entry.toolName, 'vest_get_positions');
});

test('public market API URLs, closePrice/markPrice notional resolution, funding honesty, workspace switch & close_position validation', async () => {
  assert.equal(isPublicMarketOp('get-orderbook'), true);
  assert.equal(isPublicMarketOp('positions-open'), false);
  assert.equal(
    resolvePublicMarketUrl('get-orderbook', { symbol: 'BTC-PERP', limit: 20 }),
    'wss://ws.hz.vestmarkets.com/ws?version=1.0',
  );
  assert.equal(
    resolvePublicMarketUrl('get-klines', { symbol: 'BTC-PERP', interval: '1h', limit: 50 }),
    'https://api-gateway.hz.vestmarkets.com/v2/klines?symbol=BTC-PERP&interval=1h&limit=50',
  );
  assert.equal(
    resolvePublicMarketUrl('get-ticker-24hr', { symbol: 'BTC-PERP' }),
    'https://api-gateway.hz.vestmarkets.com/v3/ticker/24hr?symbols=BTC-PERP',
  );
  assert.equal(
    resolvePublicMarketUrl('get-funding-rates', { symbol: 'BTC-PERP' }),
    'https://api-gateway.hz.vestmarkets.com/v3/ticker/latest?symbols=BTC-PERP',
  );

  assert.equal(
    resolveTickerPrice({ tickers: [{ symbol: 'BTC-PERP', openPrice: '0', closePrice: '48190.490000' }] }, 'BTC-PERP'),
    48190.49,
  );
  assert.equal(
    resolveTickerPrice({ tickers: [{ symbol: 'BTC-PERP', markPrice: '48638.20' }] }, 'BTC-PERP'),
    48638.2,
  );
  assert.equal(
    Number.isNaN(resolveTickerPrice({ tickers: [{ symbol: 'NVDA-USD-PERP', closePrice: '0' }] }, 'NVDA-USD-PERP')),
    true,
  );

  const mockFetch = async (url) => {
    if (url.includes('/v2/klines')) {
      return { ok: true, status: 200, json: async () => ({ data: [[1, 10, 11, 9, 10.5], [2, 10.5, 12, 10, 11], [3, 11, 13, 10, 12]] }) };
    }
    if (url.includes('/v3/ticker/latest')) {
      if (url.includes('NOFUND-PERP')) {
        return { ok: true, status: 200, json: async () => ({ tickers: [{ symbol: 'NOFUND-PERP', markPrice: '100' }] }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tickers: [
            {
              symbol: 'BTC-PERP',
              markPrice: '50000.00',
              indexPrice: '50010.00',
              oneHrFundingRate: '-0.00000162',
              cumFunding: '39379.38',
              status: 'TRADING',
            },
          ],
        }),
      };
    }
    if (url.includes('/v3/ticker/24hr')) {
      return { ok: true, status: 200, json: async () => ({ tickers: [{ symbol: 'BTC-PERP', closePrice: '49900.00' }] }) };
    }
    return { ok: false, status: 404, json: async () => ({ detail: 'Not Found' }) };
  };

  const s = createDefaultSettings();
  s.permissions.writeEnabled = true;
  for (const wt of WRITE_TOOLS) s.permissions.tools[wt.name] = true;

  const executor = createMcpExecutor({
    getSettings: () => s,
    bridgeCall: async (op, payload) => {
      if (isPublicMarketOp(op)) return fetchPublicMarketApi(op, payload, mockFetch, FakeDepthSocket);
      if (op === 'navigate-symbol') return { ok: true, data: { navigatedTo: `/trade/${payload.symbol}` } };
      if (op === 'positions-close') return { ok: true, data: { closed: true, positionId: payload.body.positionId } };
      return { ok: true, data: {} };
    },
    confirmWrite: async () => true,
  });

  const ob = await executor.executeTool('vest_get_orderbook', { symbol: 'BTC-PERP', limit: 5 });
  assert.equal(ob.ok, true);
  assert.equal(ob.data.orderbook.bids[0][0], '48624.23');

  const kl = await executor.executeTool('vest_get_klines', { symbol: 'BTC-PERP', interval: '1h', limit: 2 });
  assert.equal(kl.ok, true);
  assert.equal(kl.data.count, 2);
  assert.equal(kl.data.klines.length, 2);

  const fr = await executor.executeTool('vest_get_funding_rates', { symbol: 'BTC-PERP' });
  assert.equal(fr.ok, true);
  assert.equal(fr.data.rates[0].oneHrFundingRate, '-0.00000162');

  const frMissing = await executor.executeTool('vest_get_funding_rates', { symbol: 'NOFUND-PERP' });
  assert.equal(frMissing.ok, false);
  assert.equal(frMissing.code, 'FUNDING_RATE_UNAVAILABLE');

  const swAcct = await executor.executeTool('vest_switch_workspace', { accountId: 'acct-1' });
  assert.equal(swAcct.ok, false);
  assert.equal(swAcct.code, 'ACCOUNT_SWITCH_UNSUPPORTED');

  const swAcctNum = await executor.executeTool('vest_switch_workspace', { accountId: 123, symbol: 'ETH-PERP' });
  assert.equal(swAcctNum.ok, false);
  assert.equal(swAcctNum.code, 'ACCOUNT_SWITCH_UNSUPPORTED');

  const swAcctZero = await executor.executeTool('vest_switch_workspace', { accountId: 0, symbol: 'ETH-PERP' });
  assert.equal(swAcctZero.ok, false);
  assert.equal(swAcctZero.code, 'ACCOUNT_SWITCH_UNSUPPORTED');

  const swAcctObj = await executor.executeTool('vest_switch_workspace', { accountId: { id: 'a1' }, symbol: 'ETH-PERP' });
  assert.equal(swAcctObj.ok, false);
  assert.equal(swAcctObj.code, 'ACCOUNT_SWITCH_UNSUPPORTED');

  const swSym = await executor.executeTool('vest_switch_workspace', { symbol: 'ETH-PERP' });
  assert.equal(swSym.ok, true);
  assert.equal(swSym.data.navigated.navigatedTo, '/trade/ETH-PERP');

  const closeNoId = await executor.executeTool('vest_close_position', { symbol: 'BTC-PERP' });
  assert.equal(closeNoId.ok, false);
  assert.equal(closeNoId.code, 'INVALID_PARAMS');

  const closeWithId = await executor.executeTool('vest_close_position', { positionId: 'pos-99', symbol: 'BTC-PERP' });
  assert.equal(closeWithId.ok, true);
  assert.equal(closeWithId.data.positionId, 'pos-99');
});

test('SW-owned Vest Gateway API client caches Bearer in RAM only, calls api-gateway directly, and scrubs secrets', async () => {
  const calls = [];
  const client = createVestGatewayClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          accounts: [{ id: 'acc-1', equity: '1000' }],
          accessToken: 'should-be-scrubbed',
          note: 'Bearer secret-jwt',
        }),
      };
    },
  });

  assert.equal(client.hasSession(), false);
  const unauth = await client.callGatewayApi('get-active-accounts');
  assert.equal(unauth.ok, false);
  assert.equal(unauth.status, 401);
  assert.equal(unauth.error, 'NO_VEST_SESSION');

  // Non-primary path without sub-account JWT is ignored
  assert.equal(client.observeBearer('Bearer primary-tok-123', '/v3/positions/opened'), false);
  assert.equal(client.hasSession(), false);

  // Primary path populates ephemeral in-memory session
  assert.equal(client.observeBearer('Bearer primary-tok-123', '/v3/accounts'), true);
  assert.equal(client.hasSession(), true);

  const res = await client.callGatewayApi('get-active-accounts');
  assert.equal(res.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api-gateway.hz.vestmarkets.com/v3/capital/accounts/active');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer primary-tok-123');
  assert.equal(res.data.accessToken, undefined);
  assert.equal(res.data.note, '[REDACTED]');

  client.clearSession();
  assert.equal(client.hasSession(), false);
});

function writeFixture(confirmWrite = async () => true) {
  const settings = createDefaultSettings();
  settings.permissions.writeEnabled = true;
  for (const tool of WRITE_TOOLS) settings.permissions.tools[tool.name] = true;
  const writes = [];
  const executor = createMcpExecutor({
    getSettings: () => settings,
    confirmWrite,
    bridgeCall: async (op, payload) => {
      if (op.startsWith('get-ticker')) return { ok: true, data: { data: [{ symbol: 'BTC', markPrice: 1000 }] } };
      if (op === 'get-opened-positions') return { ok: true, data: [] };
      writes.push([op, payload]);
      return { ok: true, data: {} };
    },
  });
  return { ...executor, writes, settings };
}

test('order caps use quantity and the limit or live price even with a lower estimate', async () => {
  const { executeTool, writes } = writeFixture();
  const args = { symbol: 'BTC', qty: 1, side: 'long', notionalUsd: 10 };
  for (const extra of [{ orderType: 'limit', price: 600 }, { orderType: 'market', price: 10 }]) {
    assert.equal((await executeTool('vest_place_order', { ...args, ...extra })).code, 'NOTIONAL_LIMIT_EXCEEDED');
  }
  assert.equal((await executeTool('vest_place_order', { ...args, orderType: 'limit' })).code, 'INVALID_PARAMS');
  assert.equal((await executeTool('vest_place_order', { ...args, orderType: 'typo' })).code, 'INVALID_PARAMS');
  assert.equal((await executeTool('vest_place_order', { ...args, symbol: 'UNKNOWN' })).code, 'NOTIONAL_UNKNOWN');
  assert.equal(writes.length, 0);
  const ok = await executeTool('vest_place_order', { ...args, qty: 0.25 });
  assert.equal(ok.data.notionalUsd, 250);
  assert.equal(writes.length, 1);
});

test('only omitted quantity requests a full close, and unresolved stops cannot report success', async () => {
  const { executeTool, writes } = writeFixture();
  const position = { positionId: 'pos' };
  for (const qty of [0, -1, null, 'invalid', true]) {
    assert.equal((await executeTool('vest_close_position', { ...position, qty })).code, 'INVALID_PARAMS');
  }
  for (const extra of [{}, { autoBreakeven: true }, { autoBreakeven: true, takeProfitPrice: 22 }]) {
    assert.equal((await executeTool('vest_set_tp_sl', { ...position, ...extra })).ok, false);
  }
  assert.equal(writes.length, 0);
  await executeTool('vest_close_position', { ...position, qty: 1 });
  await executeTool('vest_close_position', position);
  assert.deepEqual(writes.map(([op]) => op), ['positions-reduce', 'positions-close']);
});

test('revocation or request expiry during confirmation prevents a late write', async () => {
  for (const change of ['killSwitch', 'expired']) {
    let active = true;
    const { executeTool, writes, settings } = writeFixture(async () => {
      if (change === 'killSwitch') settings.safety.killSwitch = true;
      else active = false;
      return true;
    });
    const res = await executeTool('vest_cancel_order', { orderId: 'order' }, { isActive: () => active });
    assert.equal(res.ok, false);
    assert.equal(writes.length, 0);
  }
});

test('nested data arrays are available to history and count reflects the requested limit', async () => {
  const { executeTool } = createMcpExecutor({
    getSettings: () => createDefaultSettings(),
    bridgeCall: async () => ({ ok: true, data: { data: [{ id: 1 }, { id: 2 }] } }),
  });
  const res = await executeTool('vest_get_trade_history', { limit: 1 });
  assert.deepEqual(res.data, { trades: [{ id: 1 }], count: 1 });
});

test('delayed page account JWTs cannot seed or replace the worker session cache', async () => {
  const calls = [];
  const issued = generateAuthToken();
  const client = createVestGatewayClient({ fetchImpl: async (url, { headers }) => {
    calls.push(headers.Authorization);
    return { ok: true, json: async () => url.endsWith('/account-token') ? { token: issued } : {} };
  } });
  const payload = Buffer.from(JSON.stringify({ accountId: 'a' })).toString('base64url');
  const observeAccount = (path) => client.observeBearer(`Bearer test.${payload}.fixture`, path);
  const read = () => client.callGatewayApi('get-opened-positions', { accountId: 'a' });
  client.observeBearer('Bearer prior', '/v3/accounts');
  client.observeBearer('Bearer current', '/v3/accounts');
  observeAccount('/v3/positions/opened');
  assert.equal((await read()).ok, true);
  observeAccount('/v3/accounts');
  assert.equal((await read()).ok, true);
  assert.deepEqual(calls, ['Bearer current', `Bearer ${issued}`, `Bearer ${issued}`]);
  client.clearSession();
  assert.equal(observeAccount('/v3/accounts'), false);
  assert.equal(client.hasSession(), false);
});

test('swapping the primary session drops cached and in-flight account tokens', async () => {
  let unblock;
  const wait = new Promise((resolve) => { unblock = resolve; });
  const issued = new Map([1, 2, 3].map(id => [`Bearer session${id}`, generateAuthToken()]));
  const sent = [];
  const client = createVestGatewayClient({ fetchImpl: async (url, { headers }) => {
    if (url.endsWith('/account-token')) {
      if (headers.Authorization === 'Bearer session1') await wait;
      return { ok: true, json: async () => ({ token: issued.get(headers.Authorization) }) };
    }
    sent.push(headers.Authorization);
    return { ok: true, json: async () => ({}) };
  } });
  const observe = (id) => client.observeBearer('Bearer session' + id, '/v3/accounts');
  const read = () => client.callGatewayApi('get-opened-positions', { accountId: 'a' });
  observe(1);
  const pending = read();
  observe(2);
  unblock();
  assert.equal((await pending).ok, false);
  await read();
  observe(3);
  await read();
  assert.deepEqual(sent, [`Bearer ${issued.get('Bearer session2')}`, `Bearer ${issued.get('Bearer session3')}`]);
});

class FakeDepthSocket {
  static closed = 0;
  constructor() { queueMicrotask(() => this.onopen?.()); }
  emit(msg) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  send(raw) {
    const { method, params: [channel] } = JSON.parse(raw);
    assert.equal(method, 'SUBSCRIBE');
    const known = ['BTC-PERP@depth', 'AAPL-USD-PERP@depth'].includes(channel);
    this.emit({ id: 1, result: null, subscription_outcomes: [{ status: known ? 'registered' : 'rejected', reason: known ? undefined : 'inactive_or_unknown_market' }] });
    if (known) this.emit({ channel, tsMs: 1, data: { bids: Array(20).fill(['48624.23', '0.01']), asks: Array(20).fill(['48626.01', '0.01']), mid: '48625' } });
  }
  close() { FakeDepthSocket.closed += 1; }
}

const liveShapeFetch = async (url) => {
  const u = new URL(url);
  const sym = u.searchParams.get('symbols') || u.searchParams.get('symbol') || 'BTC-PERP';
  const ok = (data) => ({ ok: true, status: 200, json: async () => data });
  if (u.pathname === '/v3/exchangeInfo') return ok({ symbols: [{ symbol: 'AAPL-USD-PERP', displaySymbol: 'AAPL-PERP' }] });
  if (!['BTC-PERP', 'AAPL-USD-PERP'].includes(sym)) return { ok: false, status: 400, json: async () => ({ code: 1121, msg: `unknown symbol: ${sym}` }) };
  if (u.pathname === '/v3/ticker/24hr') return ok({ tickers: [{ symbol: sym, priceChange: '5', volume: '10' }] });
  if (u.pathname === '/v3/ticker/latest') return ok({ tickers: [{ symbol: sym, markPrice: '1000', oneHrFundingRate: '0.0001' }] });
  if (u.pathname === '/v2/klines') return ok({ data: [[1, 1], [3, 3], [2, 2]] });
  return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
};

function liveShapeExecutor() {
  const settings = createDefaultSettings();
  settings.permissions.writeEnabled = true;
  for (const tool of WRITE_TOOLS) settings.permissions.tools[tool.name] = true;
  return createMcpExecutor({
    getSettings: () => settings,
    confirmWrite: async () => true,
    bridgeCall: async (op, payload) => (isPublicMarketOp(op)
      ? fetchPublicMarketApi(op, payload, liveShapeFetch, FakeDepthSocket)
      : { ok: true, data: {} }),
  });
}

test('tickers merge live prices into v3 24h stats and accept UI display symbols', async () => {
  const { executeTool } = liveShapeExecutor();
  const res = await executeTool('vest_get_tickers', { symbol: 'AAPL-PERP' });
  assert.deepEqual(res.data.tickers, [{ symbol: 'AAPL-USD-PERP', markPrice: '1000', oneHrFundingRate: '0.0001', priceChange: '5', volume: '10' }]);
  assert.equal((await executeTool('vest_get_funding_rates', { symbol: 'aapl' })).data.rates[0].symbol, 'AAPL-USD-PERP');
  assert.equal((await executeTool('vest_get_tickers', { symbol: 'NOPE-PERP' })).error, 'unknown symbol: NOPE-PERP');
  assert.equal(resolvePublicMarketUrl('get-ticker-24hr', { symbol: 'BTC/USD' }), null);
  assert.equal(resolvePublicMarketUrl('get-klines', { symbol: 'BTC-PERP', interval: 'hourly' }), null);
  const kl = await executeTool('vest_get_klines', { symbol: 'BTC-PERP', limit: 2 });
  assert.deepEqual(kl.data.klines.map((c) => c[0]), [3, 2]);
});

test('orderbook reads one depth snapshot and closes the socket', async () => {
  const { executeTool } = liveShapeExecutor();
  const before = FakeDepthSocket.closed;
  const res = await executeTool('vest_get_orderbook', { symbol: 'AAPL-PERP', limit: 5 });
  assert.equal(res.data.symbol, 'AAPL-USD-PERP');
  assert.equal(res.data.orderbook.bids.length, 5);
  assert.equal(res.data.orderbook.ts_ms, 1);
  assert.equal(FakeDepthSocket.closed - before, 2);
  assert.match((await executeTool('vest_get_orderbook', { symbol: 'NOPE-PERP' })).error, /inactive_or_unknown_market/);
});

test('marketable short limits are capped at the live price', async () => {
  const { executeTool } = liveShapeExecutor();
  const args = { symbol: 'BTC-PERP', qty: 10, side: 'short', orderType: 'limit', price: 1 };
  assert.equal((await executeTool('vest_place_order', args)).code, 'NOTIONAL_LIMIT_EXCEEDED');
  assert.equal((await executeTool('vest_place_order', { ...args, qty: 0.1 })).data.notionalUsd, 100);
  assert.equal((await executeTool('vest_place_order', { ...args, qty: 0.1, price: 2000 })).data.notionalUsd, 200);
  assert.equal((await executeTool('vest_place_order', { ...args, symbol: 'NOPE-PERP' })).code, 'NOTIONAL_UNKNOWN');
  assert.match((await executeTool('vest_place_order', { ...args, symbol: 'AAPL-PERP' })).error, /AAPL-USD-PERP/);
});

test('market closes drop stray prices and a failed TP reports the stop already placed', async () => {
  const settings = createDefaultSettings();
  settings.permissions.writeEnabled = true;
  for (const tool of WRITE_TOOLS) settings.permissions.tools[tool.name] = true;
  const bodies = [];
  const { executeTool } = createMcpExecutor({
    getSettings: () => settings,
    confirmWrite: async () => true,
    bridgeCall: async (op, { body }) => {
      bodies.push(body);
      return op === 'take-profit-create' ? { ok: false, error: 'bad trigger' } : { ok: true, data: { id: 'sl' } };
    },
  });
  await executeTool('vest_close_position', { positionId: 'p', price: 5 });
  await executeTool('vest_close_position', { positionId: 'p', price: 5, qty: 1 });
  assert.ok(bodies.every((b) => !('price' in b) && !('limitPrice' in b)));
  const res = await executeTool('vest_set_tp_sl', { positionId: 'p', stopPrice: 5, takeProfitPrice: 9 });
  assert.equal(res.code, 'PARTIAL_TP_SL');
  assert.deepEqual(res.data, { stopLoss: { id: 'sl' } });
});
