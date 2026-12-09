import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalMcpBridgeServer } from '../mcp-server/index.js';
import { createLocalWsBridge } from '../src/content/ws-bridge.js';
import { createMcpRouter } from '../src/shared/mcp-protocol.js';
import { createDefaultSettings, generateAuthToken } from '../src/shared/settings.js';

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
