#!/usr/bin/env node
// Vest MCP Bridge — Companion Local MCP Server (stdio JSON-RPC 2.0 <-> localhost WebSocket)
// Zero external dependencies. Requires Node.js >= 18 and VEST_MCP_TOKEN env var.
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { EXTENSION_VERSION, MCP_PROTOCOL_VERSION } from '../src/shared/constants.js';
import { JSONRPC_ERRORS, makeJsonRpcError, makeJsonRpcResult } from '../src/shared/mcp-protocol.js';
import { TOOL_BY_NAME } from '../src/shared/tools.js';
import { createLoopbackWsServer } from './ws-server.js';

export function createLocalMcpBridgeServer({
  port = Number(process.env.VEST_MCP_PORT || 3847),
  token = process.env.VEST_MCP_TOKEN || '',
  requestTimeoutMs,
} = {}) {
  let reqSeq = 0;
  const pending = new Map(); // requestId -> { client, rpcId, resolve, timer }

  const wsServer = createLoopbackWsServer({
    port,
    token,
    onClientMessage(client, rawText) {
      let msg;
      try {
        msg = JSON.parse(rawText);
      } catch {
        return;
      }
      if (msg?.type === 'ping') {
        client.send({ type: 'pong', ts: Date.now() });
        return;
      }
      if (msg?.type === 'mcp_response' && msg.requestId && pending.has(msg.requestId)) {
        const entry = pending.get(msg.requestId);
        if (entry.client !== client) return;
        clearTimeout(entry.timer);
        pending.delete(msg.requestId);
        entry.resolve(msg.payload);
      }
    },
    onClientClose(client) {
      for (const [id, entry] of pending) {
        if (entry.client !== client) continue;
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.resolve(makeJsonRpcError(entry.rpcId, JSONRPC_ERRORS.INTERNAL_ERROR, 'Vest Chrome tab disconnected'));
      }
    },
  });

  async function forwardToExtension(rpcMessage) {
    const client = wsServer.getActiveClient();
    if (!client) {
      return makeJsonRpcError(
        rpcMessage.id ?? null,
        JSONRPC_ERRORS.INTERNAL_ERROR,
        'No active Vest Markets Chrome tab connected. Open https://next.vestmarkets.com with Vest MCP Bridge enabled.',
      );
    }

    // Writes may need a 60-second confirmation plus ticker and account-token lookups.
    const isWrite = rpcMessage.method === 'tools/call' && TOOL_BY_NAME[rpcMessage.params?.name]?.category === 'write';
    const timeoutMs = requestTimeoutMs ?? (isWrite ? 120_000 : 30_000);
    const expiresAt = Date.now() + timeoutMs;
    const requestId = `srv-${Date.now()}-${++reqSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        resolve(
          makeJsonRpcError(rpcMessage.id ?? null, JSONRPC_ERRORS.INTERNAL_ERROR, 'Extension bridge timed out'),
        );
      }, timeoutMs);

      pending.set(requestId, { client, rpcId: rpcMessage.id, resolve, timer });
      client.send({
        type: 'mcp_request',
        requestId,
        expiresAt,
        payload: rpcMessage,
      });
    });
  }

  async function handleStdioRpc(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return makeJsonRpcError(message?.id ?? null, JSONRPC_ERRORS.INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request');
    }

    if (message.method === 'notifications/cancelled' && message.params?.requestId !== undefined) {
      for (const [requestId, entry] of pending) {
        if (entry.rpcId !== message.params.requestId) continue;
        clearTimeout(entry.timer);
        pending.delete(requestId);
        entry.client.send({ type: 'mcp_cancel', requestId });
        entry.resolve(null);
      }
    }
    if (message.method === 'notifications/initialized' || message.method === 'notifications/cancelled') {
      return message.id === undefined ? null : makeJsonRpcResult(message.id, {});
    }

    if (message.method === 'ping') {
      return makeJsonRpcResult(message.id, { ts: Date.now(), connectedTabs: wsServer.getClientCount() });
    }

    if (message.method === 'initialize') {
      return makeJsonRpcResult(message.id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: true },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: {
          name: 'vest-mcp-bridge',
          version: EXTENSION_VERSION,
        },
      });
    }

    return forwardToExtension(message);
  }

  return {
    start: () => wsServer.start(),
    stop: () => wsServer.stop(),
    getClientCount: () => wsServer.getClientCount(),
    handleStdioRpc,
  };
}

// CLI entry point (stdio MCP transport)
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const token = process.env.VEST_MCP_TOKEN || '';
  const port = Number(process.env.VEST_MCP_PORT || 3847);

  if (!token || token.length < 32) {
    process.stderr.write(
      '[vest-mcp-bridge] ERROR: VEST_MCP_TOKEN env var (>= 32 chars) is required.\n' +
        'Copy it from the Vest MCP Bridge extension Settings page.\n',
    );
    process.exit(1);
  }

  const server = createLocalMcpBridgeServer({ port, token });
  server
    .start()
    .then(({ host, port: boundPort }) => {
      process.stderr.write(`[vest-mcp-bridge] Listening on ws://${host}:${boundPort} (stdio MCP ready)\n`);
    })
    .catch((err) => {
      process.stderr.write(`[vest-mcp-bridge] Failed to start WS bridge: ${err.message}\n`);
      process.exit(1);
    });

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify(makeJsonRpcError(null, JSONRPC_ERRORS.PARSE_ERROR, 'Parse error'))}\n`);
      return;
    }
    const resp = await server.handleStdioRpc(parsed);
    if (resp) {
      process.stdout.write(`${JSON.stringify(resp)}\n`);
    }
  });

  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  rl.on('close', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
