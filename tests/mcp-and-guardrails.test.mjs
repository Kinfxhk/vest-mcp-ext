import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpExecutor } from '../src/content/mcp-executor.js';
import {
  createAuditEntry,
  evaluateToolPermission,
  redactArgsForAudit,
  validateWriteGuardrails,
} from '../src/shared/guardrails.js';
import { createMcpRouter, JSONRPC_ERRORS } from '../src/shared/mcp-protocol.js';
import {
  buildLoopbackWsUrl,
  createDefaultSettings,
  generateAuthToken,
  isStrictLoopbackWsUrl,
  verifyAuthToken,
} from '../src/shared/settings.js';
import { READ_TOOLS, WRITE_TOOLS } from '../src/shared/tools.js';

test('default settings: read tools ON, write tools OFF, kill switch OFF', () => {
  const s = createDefaultSettings();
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
  assert.equal(verifyAuthToken(token, `${token.slice(0, 63)}0`), false);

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
