import assert from 'node:assert/strict';
import test from 'node:test';
import { MSG, STORAGE_KEYS } from '../src/shared/constants.js';

test('worker serializes first-run settings, independent UI edits, audit appends and clears', async () => {
  const store = {};
  let listener;
  let tokenWrites = 0;
  let alarmCreates = 0;
  const event = { addListener() {} };
  globalThis.chrome = {
    runtime: {
      id: 'test', onInstalled: event, onStartup: event,
      onMessage: { addListener(fn) { listener = fn; } },
    },
    storage: { local: {
      async get(key) { return { [key]: structuredClone(store[key]) }; },
      async set(patch) {
        if (patch[STORAGE_KEYS.SETTINGS]) tokenWrites++;
        Object.assign(store, structuredClone(patch));
      },
    } },
    windows: { onRemoved: event },
    tabs: { onUpdated: event, onRemoved: event, query: async () => [], update: async () => {} },
    alarms: { onAlarm: event, create: async () => { alarmCreates++; }, clear: async () => {} },
  };
  globalThis.WebSocket = class { close() {} };
  await import('../src/background/service-worker.js');
  const send = (type, props = {}) => new Promise((resolve) => {
    assert.equal(listener({ type, ...props }, { id: 'test', tab: { id: 1 } }, resolve), true);
  });
  const [first, second] = await Promise.all([send(MSG.GET_STATE), send(MSG.GET_STATE)]);
  assert.equal(first.state.settings.mcp.token, second.state.settings.mcp.token);
  assert.equal(tokenWrites, 1);
  const alarmCount = alarmCreates;
  await send(MSG.HEARTBEAT);
  assert.equal(alarmCreates, alarmCount, 'heartbeat must not postpone the next sweep');

  const [rotated] = await Promise.all([
    send(MSG.REGENERATE_TOKEN),
    send(MSG.TOGGLE_KILL_SWITCH, { active: true }),
    send(MSG.SAVE_SETTINGS, { patch: { permissions: { readEnabled: false } } }),
    send(MSG.SAVE_SETTINGS, { patch: { permissions: { tools: { vest_get_workspace: false } } } }),
  ]);
  const current = (await send(MSG.GET_STATE)).state.settings;
  assert.notEqual(current.mcp.token, first.state.settings.mcp.token);
  assert.equal(current.mcp.token, rotated.settings.mcp.token);
  assert.equal(current.safety.killSwitch, true);
  assert.equal(current.permissions.readEnabled, false);
  assert.equal(current.permissions.tools.vest_get_workspace, false);
  assert.equal(current.permissions.tools.vest_get_accounts, true);

  const record = (id) => send(MSG.RECORD_AUDIT, { entry: { id } });
  await Promise.all([record('a'), record('b'), record('c')]);
  assert.deepEqual(store[STORAGE_KEYS.AUDIT_LOG].map((e) => e.id), ['c', 'b', 'a']);
  await Promise.all([record('d'), send(MSG.CLEAR_AUDIT_LOG), record('e')]);
  assert.deepEqual(store[STORAGE_KEYS.AUDIT_LOG], [{ id: 'e' }]);
});

test('passive observations resume after worker sleep even if Vest reuses its bearer', async () => {
  const { runInNewContext } = await import('node:vm');
  const { readFileSync } = await import('node:fs');
  const messages = [];
  let now = 0;
  const window = {
    location: { origin: 'https://next.vestmarkets.com' },
    fetch: async () => ({}),
    postMessage: (msg) => messages.push(msg),
  };
  const source = readFileSync(new URL('../src/content/vest-page-bridge.js', import.meta.url), 'utf8');
  runInNewContext(source, { window, URL, Date: { now: () => now } });
  const request = () => window.fetch('https://api-gateway.hz.vestmarkets.com/v3/accounts', {
    headers: { Authorization: 'Bearer session' },
  });
  await request();
  await request();
  assert.equal(messages.length, 1);
  now += 60_000;
  await request();
  assert.equal(messages.length, 2);
});
