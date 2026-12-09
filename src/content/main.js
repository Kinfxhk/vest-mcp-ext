// Vest MCP Bridge — Isolated Content Script Orchestrator
// Zero bloated panels or overlays injected into Vest Markets.
import { MSG } from '../shared/constants.js';
import { createMcpRouter, listEnabledTools } from '../shared/mcp-protocol.js';
import { loadSettingsFromStorage } from '../shared/settings.js';
import { requestWriteConfirmation } from './confirm-modal.js';
import { createKeepAwake } from './keep-awake.js';
import { createMcpExecutor } from './mcp-executor.js';
import { createPromoHelper } from './promo-helper.js';
import { createLocalWsBridge } from './ws-bridge.js';

function generateNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function detectSymbolFromPage() {
  const m = window.location.pathname.match(/\/trade\/([A-Za-z0-9._-]+)/i);
  if (m) return decodeURIComponent(m[1]).toUpperCase();
  const titleMatch = document.title.match(/\|\s*([A-Za-z0-9._-]+)\s*\|/);
  return titleMatch ? titleMatch[1].toUpperCase() : '';
}

export async function bootstrapVestMcpContent() {
  if (window.__VMB_CONTENT_STARTED__) return;
  window.__VMB_CONTENT_STARTED__ = true;

  let settings = await loadSettingsFromStorage();
  let hasSession = false;
  const bridgeNonce = generateNonce();
  let apiSeq = 0;
  const apiPending = new Map();

  // Inject MAIN-world page bridge with one-time 128-bit nonce
  const script = document.createElement('script');
  script.src = chrome.runtime.getURL('src/content/vest-page-bridge.js');
  script.async = false;
  script.dataset.vmbNonce = bridgeNonce;
  script.addEventListener('load', () => script.remove(), { once: true });
  (document.head || document.documentElement).appendChild(script);

  function sendToPage(eventName, payload) {
    window.dispatchEvent(
      new CustomEvent(eventName, {
        detail: JSON.stringify({ ...payload, nonce: bridgeNonce }),
      }),
    );
  }

  function bridgeCall(op, payload = {}) {
    const reqId = `vmb-${Date.now()}-${++apiSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        apiPending.delete(reqId);
        resolve({ ok: false, status: 408, data: null, error: 'BRIDGE_TIMEOUT' });
      }, 20_000);
      apiPending.set(reqId, { resolve, timer });
      sendToPage('vmb:api-request', { reqId, op, payload });
    });
  }

  window.addEventListener('vmb:api-response', (ev) => {
    let parsed = null;
    try {
      parsed = JSON.parse(String(ev?.detail || ''));
    } catch {
      return;
    }
    if (!parsed?.reqId) return;
    const entry = apiPending.get(parsed.reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    apiPending.delete(parsed.reqId);
    entry.resolve(parsed);
  });

  window.addEventListener('vmb:session-state', (ev) => {
    try {
      const parsed = JSON.parse(String(ev?.detail || ''));
      if (parsed?.hasSession === true) {
        hasSession = true;
        reportStatus();
      }
    } catch {
      /* ignore */
    }
  });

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
    confirmWrite: ({ toolName, args, locale }) =>
      requestWriteConfirmation({ toolName, args, locale, doc: document }),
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

  // Handle gated WebMCP calls coming from MAIN world window.__VEST_MCP__
  window.addEventListener('vmb:webmcp-request', async (ev) => {
    let parsed = null;
    try {
      parsed = JSON.parse(String(ev?.detail || ''));
    } catch {
      return;
    }
    if (!parsed?.reqId || !parsed?.method) return;
    if (!settings?.mcp?.webMcpEnabled) {
      sendToPage('vmb:webmcp-response', { reqId: parsed.reqId, error: 'WEBMCP_DISABLED' });
      return;
    }
    const rpcRes = await handleJsonRpc(
      { jsonrpc: '2.0', id: parsed.reqId, method: parsed.method, params: parsed.params || {} },
      { source: 'webmcp' },
    );
    if (rpcRes?.error) {
      sendToPage('vmb:webmcp-response', { reqId: parsed.reqId, error: rpcRes.error.message });
    } else {
      sendToPage('vmb:webmcp-response', { reqId: parsed.reqId, result: rpcRes?.result ?? null });
    }
  });

  function syncWebMcp() {
    sendToPage('vmb:webmcp-sync', {
      enabled: settings?.mcp?.webMcpEnabled === true,
      tools: listEnabledTools(settings),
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

  // Start after DOM is ready enough for promoHelper / WebMCP sync
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => applySettings(settings), { once: true });
  } else {
    applySettings(settings);
  }

  // Periodic status refresh
  setInterval(reportStatus, 15_000);
}
