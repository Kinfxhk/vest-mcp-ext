// Vest MCP Bridge — Isolated Content Script Orchestrator
// Zero bloated panels, zero in-page confirmation modals, zero window CustomEvents or nonces.
import { MSG } from '../shared/constants.js';
import { createMcpRouter, listEnabledTools } from '../shared/mcp-protocol.js';
import { isPublicMarketOp } from '../shared/public-market-api.js';
import { loadSettingsFromStorage } from '../shared/settings.js';
import { createKeepAwake } from './keep-awake.js';
import { createMcpExecutor } from './mcp-executor.js';
import { createPromoHelper } from './promo-helper.js';
import { createLocalWsBridge } from './ws-bridge.js';

function detectSymbolFromPage() {
  const m = window.location.pathname.match(/\/trade\/([A-Za-z0-9._-]+)/i);
  if (m) return decodeURIComponent(m[1]).toUpperCase();
  const titleMatch = document.title.match(/\|\s*([A-Za-z0-9._-]+)\s*\|/);
  return titleMatch ? titleMatch[1].toUpperCase() : '';
}

export async function bootstrapVestMcpContent({ bridgePort = null } = {}) {
  if (window.__VMB_CONTENT_STARTED__) return;
  window.__VMB_CONTENT_STARTED__ = true;

  let settings = await loadSettingsFromStorage();
  let hasSession = false;
  let apiSeq = 0;
  const apiPending = new Map();

  function postToMainBridge(msg) {
    if (!bridgePort) return false;
    try {
      bridgePort.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }

  function bridgeCall(op, payload = {}) {
    // Public /v2/* market endpoints are fetched directly by the MV3 service worker
    if (isPublicMarketOp(op)) {
      return chrome.runtime
        .sendMessage({ type: MSG.PUBLIC_API_FETCH, op, payload })
        .catch((err) => ({ ok: false, status: 0, data: null, error: String(err?.message || err) }));
    }

    if (!bridgePort) {
      return Promise.resolve({ ok: false, status: 500, data: null, error: 'BRIDGE_PORT_UNAVAILABLE' });
    }

    const reqId = `vmb-${Date.now()}-${++apiSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        apiPending.delete(reqId);
        resolve({ ok: false, status: 408, data: null, error: 'BRIDGE_TIMEOUT' });
      }, 20_000);
      apiPending.set(reqId, { resolve, timer });
      postToMainBridge({ type: 'api-request', reqId, op, payload });
    });
  }

  const keepAwake = createKeepAwake();
  const promoHelper = createPromoHelper({ getSettings: () => settings });

  const executor = createMcpExecutor({
    getSettings: () => settings,
    bridgeCall,
    getWorkspaceSnapshot: () => ({
      url: window.location.href,
      title: document.title,
      symbol: detectSymbolFromPage(),
      hasSession,
      keepAwakeRunning: keepAwake.isRunning(),
      wsStatus: wsBridge.getStatus(),
    }),
    getAuditLog: async () => {
      const res = await chrome.runtime.sendMessage({ type: MSG.GET_STATE }).catch(() => null);
      return res?.state?.auditLog || [];
    },
    recordAudit: async (entry) => {
      await chrome.runtime.sendMessage({ type: MSG.RECORD_AUDIT, entry }).catch(() => {});
    },
    confirmWrite: async ({ toolName, args, locale }) => {
      // Opens an isolated chrome-extension:// confirmation popup window owned by service-worker.js
      const res = await chrome.runtime
        .sendMessage({
          type: MSG.REQUEST_WRITE_CONFIRM,
          toolName,
          args,
          locale,
        })
        .catch(() => null);
      return res?.ok === true && res.approved === true;
    },
  });

  const handleJsonRpc = createMcpRouter({
    getSettings: () => settings,
    executeTool: executor.executeTool,
    readResource: executor.readResource,
  });

  const wsBridge = createLocalWsBridge({
    getSettings: () => settings,
    handleJsonRpc,
    onStatusChange: () => reportStatus(),
  });

  if (bridgePort) {
    bridgePort.onmessage = async (ev) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'api-response' && msg.reqId) {
        const entry = apiPending.get(msg.reqId);
        if (!entry) return;
        clearTimeout(entry.timer);
        apiPending.delete(msg.reqId);
        entry.resolve(msg);
        return;
      }

      if (msg.type === 'session-state') {
        if (msg.hasSession === true) {
          hasSession = true;
          reportStatus();
        }
        return;
      }

      if (msg.type === 'webmcp-request' && msg.reqId && msg.method) {
        if (settings?.mcp?.webMcpEnabled !== true) {
          postToMainBridge({ type: 'webmcp-response', reqId: msg.reqId, error: 'WEBMCP_DISABLED' });
          return;
        }
        const rpcRes = await handleJsonRpc(
          { jsonrpc: '2.0', id: msg.reqId, method: msg.method, params: msg.params || {} },
          { source: 'webmcp' },
        );
        if (rpcRes?.error) {
          postToMainBridge({ type: 'webmcp-response', reqId: msg.reqId, error: rpcRes.error.message });
        } else {
          postToMainBridge({ type: 'webmcp-response', reqId: msg.reqId, result: rpcRes?.result ?? null });
        }
      }
    };
  }

  function syncWebMcp() {
    postToMainBridge({
      type: 'webmcp-sync',
      enabled: settings?.mcp?.webMcpEnabled === true,
      // Strictly READ-only tools are ever exposed to page-level WebMCP
      tools: listEnabledTools(settings, { source: 'webmcp' }),
    });
  }

  function reportStatus() {
    if (!chrome.runtime?.id) return;
    chrome.runtime
      .sendMessage({
        type: MSG.TAB_STATUS_UPDATE,
        status: {
          url: window.location.href,
          symbol: detectSymbolFromPage(),
          hasSession,
          keepAwakeRunning: keepAwake.isRunning(),
          wsStatus: wsBridge.getStatus(),
        },
      })
      .catch(() => {});
  }

  function applySettings(next) {
    settings = next;
    if (settings.keepAwake?.enabled) keepAwake.start();
    else keepAwake.stop();

    if (settings.promoHelper?.enabled) promoHelper.start();
    else promoHelper.stop();

    wsBridge.sync();
    syncWebMcp();
    reportStatus();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === MSG.SETTINGS_UPDATED && msg.settings) {
      applySettings(msg.settings);
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => applySettings(settings), { once: true });
  } else {
    applySettings(settings);
  }

  setInterval(reportStatus, 15_000);
}
