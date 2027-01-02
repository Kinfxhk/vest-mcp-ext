// Vest MCP Bridge — MCP JSON-RPC 2.0 Protocol Router (Pure ES module)
import { EXTENSION_VERSION, MCP_PROTOCOL_VERSION } from './constants.js';
import { evaluateToolPermission } from './guardrails.js';
import { RESOURCE_DEFINITIONS, TOOL_DEFINITIONS } from './tools.js';

export const JSONRPC_ERRORS = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  PERMISSION_DENIED: -32001,
});

export function makeJsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

export function makeJsonRpcError(id, code, message, data = undefined) {
  const error = { code, message: String(message || 'Error') };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error };
}

/**
 * List tools currently enabled by settings (or all tools if includeDisabled=true).
 */
export function listEnabledTools(settings, { includeDisabled = false, source = 'local-mcp' } = {}) {
  return TOOL_DEFINITIONS.filter((tool) => {
    if (includeDisabled) return true;
    return evaluateToolPermission(tool.name, settings, { source }).allowed;
  }).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
}

/**
 * Create a pure MCP JSON-RPC 2.0 request handler.
 * @param {{
 *   getSettings: () => object,
 *   executeTool: (name: string, args: object, meta: object) => Promise<{ ok: boolean, data?: any, error?: string, code?: string }>,
 *   readResource: (uri: string) => Promise<{ ok: boolean, data?: any, error?: string }>,
 *   serverName?: string,
 * }} deps
 */
export function createMcpRouter({
  getSettings,
  executeTool,
  readResource,
  serverName = 'vest-mcp-bridge',
}) {
  return async function handleJsonRpc(message, meta = {}) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return makeJsonRpcError(message?.id ?? null, JSONRPC_ERRORS.INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request');
    }

    const { id, method, params } = message;
    const isNotification = id === undefined;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return isNotification ? null : makeJsonRpcResult(id, {});
    }

    if (method === 'ping') {
      return makeJsonRpcResult(id, { ts: Date.now() });
    }

    if (method === 'initialize') {
      return makeJsonRpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: true },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: {
          name: serverName,
          version: EXTENSION_VERSION,
        },
      });
    }

    if (method === 'tools/list') {
      const settings = typeof getSettings === 'function' ? await getSettings() : null;
      const tools = listEnabledTools(settings, { source: meta.source || 'local-mcp' });
      return makeJsonRpcResult(id, { tools });
    }

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name.trim() : '';
      const toolArgs = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      if (!toolName) {
        return makeJsonRpcError(id, JSONRPC_ERRORS.INVALID_PARAMS, 'Missing tool name');
      }
      try {
        const res = await executeTool(toolName, toolArgs, meta);
        if (!res || res.ok !== true) {
          return makeJsonRpcResult(id, {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  code: res?.code || 'TOOL_ERROR',
                  error: res?.error || 'Tool execution failed',
                  ...(res?.data ? { data: res.data } : {}),
                }),
              },
            ],
          });
        }
        return makeJsonRpcResult(id, {
          isError: false,
          content: [
            {
              type: 'text',
              text: JSON.stringify(res.data ?? {}),
            },
          ],
        });
      } catch (err) {
        return makeJsonRpcError(id, JSONRPC_ERRORS.INTERNAL_ERROR, err?.message || 'Internal tool error');
      }
    }

    if (method === 'resources/list') {
      return makeJsonRpcResult(id, { resources: RESOURCE_DEFINITIONS });
    }

    if (method === 'resources/read') {
      const uri = typeof params?.uri === 'string' ? params.uri.trim() : '';
      if (!uri) {
        return makeJsonRpcError(id, JSONRPC_ERRORS.INVALID_PARAMS, 'Missing resource uri');
      }
      const def = RESOURCE_DEFINITIONS.find((r) => r.uri === uri);
      if (!def) {
        return makeJsonRpcError(id, JSONRPC_ERRORS.INVALID_PARAMS, `Unknown resource: ${uri}`);
      }
      try {
        const res = await readResource(uri);
        if (!res || res.ok !== true) {
          return makeJsonRpcError(id, JSONRPC_ERRORS.INTERNAL_ERROR, res?.error || 'Resource read failed');
        }
        return makeJsonRpcResult(id, {
          contents: [
            {
              uri: def.uri,
              mimeType: def.mimeType,
              text: JSON.stringify(res.data ?? {}, null, 2),
            },
          ],
        });
      } catch (err) {
        return makeJsonRpcError(id, JSONRPC_ERRORS.INTERNAL_ERROR, err?.message || 'Resource read failed');
      }
    }

    return makeJsonRpcError(id, JSONRPC_ERRORS.METHOD_NOT_FOUND, `Method not found: ${method}`);
  };
}
