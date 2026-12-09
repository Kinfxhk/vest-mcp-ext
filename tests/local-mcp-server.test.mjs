import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import test from 'node:test';
import { createLocalMcpBridgeServer } from '../mcp-server/index.js';
import { createLoopbackWsServer, isAllowedWsOrigin } from '../mcp-server/ws-server.js';
import { createLocalWsBridge } from '../src/background/ws-bridge.js';
import { createMcpRouter } from '../src/shared/mcp-protocol.js';
import { createDefaultSettings, generateAuthToken } from '../src/shared/settings.js';

function rawHttpUpgrade({ port, path, headers = {} }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const key = crypto.randomBytes(16).toString('base64');
      const allHeaders = {
        Host: `127.0.0.1:${port}`,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        ...headers,
      };
      const reqLines = [
        `GET ${path} HTTP/1.1`,
        ...Object.entries(allHeaders).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ];
      socket.write(reqLines.join('\r\n'));
    });

    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\r\n\r\n')) {
        const statusLine = buf.split('\r\n')[0];
        socket.destroy();
        resolve(statusLine);
      }
    });
    socket.on('error', reject);
  });
}

test('WS server enforces strict Origin header (403 for web origins) and payload size cap (close 1009)', async () => {
  assert.equal(isAllowedWsOrigin(undefined), true);
  assert.equal(isAllowedWsOrigin('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), true);
  assert.equal(isAllowedWsOrigin('https://next.vestmarkets.com'), false);
  assert.equal(isAllowedWsOrigin('https://evil.example'), false);
  assert.equal(isAllowedWsOrigin('http://127.0.0.1:8080'), false);
  assert.equal(isAllowedWsOrigin('null'), false);

  const token = generateAuthToken();
  const wsServer = createLoopbackWsServer({ port: 0, token, maxPayloadBytes: 256 });
  const { port } = await wsServer.start();

  try {
    // 1. Vest web page origin rejected with HTTP 403 (WS client must run in service worker, never content script)
    const vestPageStatus = await rawHttpUpgrade({
      port,
      path: `/?token=${token}`,
      headers: { Origin: 'https://next.vestmarkets.com' },
    });
    assert.match(vestPageStatus, /^HTTP\/1\.1 403\b/);

    // 2. Foreign web origin rejected with HTTP 403 even with a valid token
    const evilStatus = await rawHttpUpgrade({
      port,
      path: `/?token=${token}`,
      headers: { Origin: 'https://evil.example' },
    });
    assert.match(evilStatus, /^HTTP\/1\.1 403\b/);

    // 2. Local web origin rejected with HTTP 403
    const httpLocalStatus = await rawHttpUpgrade({
      port,
      path: `/?token=${token}`,
      headers: { Origin: 'http://localhost:3000' },
    });
    assert.match(httpLocalStatus, /^HTTP\/1\.1 403\b/);

    // 3. Valid chrome-extension:// origin with valid token succeeds (101)
    const extStatus = await rawHttpUpgrade({
      port,
      path: `/?token=${token}`,
      headers: { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    });
    assert.match(extStatus, /^HTTP\/1\.1 101\b/);

    // 4. Oversized frame (> 256 bytes) triggers RFC 6455 close code 1009
    const closeCode = await new Promise((resolve, reject) => {
      const sock = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
      sock.onopen = () => {
        sock.send('x'.repeat(512));
      };
      sock.onerror = () => {};
      sock.onclose = (ev) => resolve(ev.code);
      setTimeout(() => reject(new Error('Timed out waiting for oversize close')), 3000);
    });
    assert.equal(closeCode, 1009);
  } finally {
    await wsServer.stop();
  }
});

test('local MCP server authenticates WS token, rejects bad tokens, and bridges JSON-RPC end-to-end', async () => {
  const token = generateAuthToken();
  const server = createLocalMcpBridgeServer({ port: 0, token, requestTimeoutMs: 5000 });
  const { port } = await server.start();

  try {
    // 1. Reject bad token
    await new Promise((resolve) => {
      const badWs = new WebSocket(`ws://127.0.0.1:${port}/?token=${'0'.repeat(64)}`);
      let opened = false;
      badWs.onopen = () => {
        opened = true;
      };
      badWs.onerror = () => {};
      badWs.onclose = () => {
        assert.equal(opened, false);
        resolve();
      };
    });

    // 2. Connect extension WS bridge with valid token
    const settings = createDefaultSettings(token);
    settings.mcp.port = port;

    const router = createMcpRouter({
      getSettings: () => settings,
      executeTool: async (name) => ({ ok: true, data: { mockedTool: name, ok: true } }),
      readResource: async (uri) => ({ ok: true, data: { mockedUri: uri } }),
    });

    let connectedResolve;
    const connectedPromise = new Promise((r) => {
      connectedResolve = r;
    });

    const clientBridge = createLocalWsBridge({
      getSettings: () => settings,
      handleJsonRpc: router,
      onStatusChange: (st) => {
        if (st === 'connected') connectedResolve();
      },
    });
    clientBridge.sync();
    await connectedPromise;
    assert.equal(server.getClientCount(), 1);

    // 3. Stdio initialize
    const initRes = await server.handleStdioRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    assert.equal(initRes.result.serverInfo.name, 'vest-mcp-bridge');

    // 4. Forward tools/list through WS to extension router
    const listRes = await server.handleStdioRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.ok(Array.isArray(listRes.result.tools));
    assert.equal(listRes.result.tools.length, 9);

    // 5. Forward tools/call through WS to extension router
    const callRes = await server.handleStdioRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'vest_get_workspace', arguments: {} },
    });
    assert.equal(callRes.result.isError, false);
    assert.equal(JSON.parse(callRes.result.content[0].text).mockedTool, 'vest_get_workspace');

    clientBridge.stop();
  } finally {
    await server.stop();
  }
});
