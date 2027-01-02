// Vest MCP Bridge — MV3 Background Service Worker
// SECURITY ARCHITECTURE:
// - Runs ALL MCP JSON-RPC routing, permission checks, safety guardrails, confirmation popups,
//   authenticated Vest v3 API calls (api-gateway.hz.vestmarkets.com), public /v2 market data
//   (api-gateway and ws.hz.vestmarkets.com), and localhost WebSocket bridging strictly in SW context.
// - Native MV3 Service Worker WebSocket (Chrome 116+) sends Origin: chrome-extension://<32-char-id>,
//   satisfying the local MCP server's strict Origin allowlist.
// - Page scripts have ZERO command surface and can NEVER trigger API calls or bypass guardrails.
import { ALARM_NAMES, MSG, STORAGE_KEYS, VEST_APP_ORIGIN } from '../shared/constants.js';
import { appendAuditEntry, redactArgsForAudit } from '../shared/guardrails.js';
import { createMcpRouter } from '../shared/mcp-protocol.js';
import { fetchPublicMarketApi, isPublicMarketOp } from '../shared/public-market-api.js';
import {
  generateAuthToken,
  loadSettingsFromStorage,
  saveSettingsToStorage,
} from '../shared/settings.js';
import { createVestGatewayClient } from '../shared/vest-gateway-api.js';
import { createMcpExecutor } from './mcp-executor.js';
import { createLocalWsBridge } from './ws-bridge.js';

const VEST_TAB_PATTERN = `${VEST_APP_ORIGIN}/*`;
const CONFIRM_TIMEOUT_MS = 60_000;

// Keep read-modify-write operations in arrival order across tabs and extension pages.
function createQueue() {
  let tail = Promise.resolve();
  return (task) => {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  };
}

const withSettings = createQueue();
const withAuditLog = createQueue();
let cachedSettings = null;

// Ephemeral in-memory Vest Gateway API client (session Bearer tokens live ONLY in SW RAM)
const gatewayClient = createVestGatewayClient();

// Live tab metadata map (in-memory per SW lifetime; refreshed on heartbeat/status updates)
const tabStatuses = new Map(); // tabId -> { url, title, symbol, keepAwakeRunning, updatedAt }

// Pending extension-owned write confirmations (page DOM has ZERO access)
const pendingConfirmations = new Map(); // reqId -> { toolName, args, locale, resolve, timer, windowId }

function detectSymbolFromTab(url = '', title = '') {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\/trade\/([A-Za-z0-9._-]+)/i);
    if (m) return decodeURIComponent(m[1]).toUpperCase();
  } catch {
    /* ignore */
  }
  const titleMatch = String(title || '').match(/\|\s*([A-Za-z0-9._-]+)\s*\|/);
  return titleMatch ? titleMatch[1].toUpperCase() : '';
}

function isConfirmPageSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const confirmPrefix = chrome.runtime.getURL('src/confirm/confirm.html');
  return typeof sender.url === 'string' && sender.url.startsWith(confirmPrefix);
}

function isVestTabSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const url = sender.tab?.url || sender.url || '';
  return typeof url === 'string' && url.startsWith(VEST_APP_ORIGIN);
}

function settleConfirmation(reqId, approved) {
  const entry = pendingConfirmations.get(reqId);
  if (!entry) return false;
  pendingConfirmations.delete(reqId);
  clearTimeout(entry.timer);
  const winId = entry.windowId;
  entry.resolve(approved === true);
  if (typeof winId === 'number') {
    chrome.windows.remove(winId).catch(() => {});
  }
  return true;
}

async function openConfirmationWindow({ toolName, args, locale = 'en' }) {
  const reqId =
    typeof crypto?.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      settleConfirmation(reqId, false);
    }, CONFIRM_TIMEOUT_MS);

    const entry = {
      toolName: String(toolName || 'unknown'),
      args: redactArgsForAudit(args),
      locale: locale === 'zh_TW' ? 'zh_TW' : 'en',
      resolve,
      timer,
      windowId: null,
    };
    pendingConfirmations.set(reqId, entry);

    const url = chrome.runtime.getURL(`src/confirm/confirm.html?reqId=${encodeURIComponent(reqId)}`);
    chrome.windows
      .create({
        url,
        type: 'popup',
        width: 440,
        height: 520,
        focused: true,
      })
      .then((win) => {
        if (pendingConfirmations.has(reqId) && typeof win?.id === 'number') {
          entry.windowId = win.id;
        }
      })
      .catch(() => {
        settleConfirmation(reqId, false);
      });
  });
}

async function getAuditLog() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.AUDIT_LOG);
  return Array.isArray(res?.[STORAGE_KEYS.AUDIT_LOG]) ? res[STORAGE_KEYS.AUDIT_LOG] : [];
}

async function setAuditLog(entries) {
  await chrome.storage.local.set({ [STORAGE_KEYS.AUDIT_LOG]: entries });
}

async function recordAuditEntry(entry) {
  if (!entry || typeof entry !== 'object') return;
  await withAuditLog(async () => setAuditLog(appendAuditEntry(await getAuditLog(), entry)));
}

async function getActiveVestTab() {
  const tabs = await chrome.tabs.query({ url: VEST_TAB_PATTERN }).catch(() => []);
  return tabs.find((t) => t.active) || tabs[0] || null;
}

async function navigateVestSymbol(symbol, checkWrite) {
  const sym = typeof symbol === 'string' ? symbol.trim().toUpperCase() : '';
  if (!sym || !/^[A-Z0-9._-]{1,32}$/.test(sym)) {
    return { ok: false, status: 400, data: null, error: 'INVALID_SYMBOL' };
  }
  const tab = await getActiveVestTab();
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, status: 404, data: null, error: 'NO_VEST_TAB' };
  }
  const nextPath = `/trade/${encodeURIComponent(sym)}`;
  const nextUrl = `${VEST_APP_ORIGIN}${nextPath}`;
  try {
    const blocked = await checkWrite?.();
    if (blocked) return blocked;
    await chrome.tabs.update(tab.id, { url: nextUrl });
    return { ok: true, status: 200, data: { navigatedTo: nextPath, tabId: tab.id }, error: null };
  } catch (err) {
    return { ok: false, status: 500, data: null, error: String(err?.message || err) };
  }
}

async function getWorkspaceSnapshot() {
  const activeTab = await getActiveVestTab();
  const status = activeTab && tabStatuses.has(activeTab.id) ? tabStatuses.get(activeTab.id) : null;
  const url = activeTab?.url || status?.url || '';
  const title = activeTab?.title || status?.title || '';
  const symbol = detectSymbolFromTab(url, title) || status?.symbol || '';
  return {
    url,
    title,
    symbol,
    hasSession: gatewayClient.hasSession(),
    keepAwakeRunning: status?.keepAwakeRunning === true,
    wsStatus: wsBridge.getStatus(),
  };
}

async function swBridgeCall(op, payload = {}, checkWrite) {
  if (isPublicMarketOp(op)) {
    return fetchPublicMarketApi(op, payload);
  }
  if (op === 'navigate-symbol') {
    return navigateVestSymbol(payload?.symbol, checkWrite);
  }
  return gatewayClient.callGatewayApi(op, payload, checkWrite);
}

function getFreshSettings() {
  return withSettings(async () => {
    if (!cachedSettings) cachedSettings = await loadSettingsFromStorage();
    return cachedSettings;
  });
}

function contentSettings({ locale, keepAwake, promoHelper }) {
  return { locale, keepAwake, promoHelper };
}

const executor = createMcpExecutor({
  getSettings: getFreshSettings,
  bridgeCall: swBridgeCall,
  getWorkspaceSnapshot,
  getAuditLog,
  recordAudit: recordAuditEntry,
  confirmWrite: ({ toolName, args, locale }) => openConfirmationWindow({ toolName, args, locale }),
});

const handleJsonRpc = createMcpRouter({
  getSettings: getFreshSettings,
  executeTool: executor.executeTool,
  readResource: executor.readResource,
});

const wsBridge = createLocalWsBridge({
  getSettings: () => cachedSettings,
  handleJsonRpc,
});

async function applyKeepAwakeToVestTabs(enabled) {
  try {
    const tabs = await chrome.tabs.query({ url: VEST_TAB_PATTERN });
    await Promise.all(
      tabs.map((tab) => {
        if (typeof tab.id !== 'number') return Promise.resolve();
        return chrome.tabs.update(tab.id, { autoDiscardable: !enabled }).catch(() => {});
      }),
    );
    return tabs;
  } catch {
    return [];
  }
}

async function broadcastSettings(settings) {
  try {
    const tabs = await chrome.tabs.query({ url: VEST_TAB_PATTERN });
    await Promise.all(
      tabs.map((tab) => {
        if (typeof tab.id !== 'number') return Promise.resolve();
        return chrome.tabs.sendMessage(tab.id, { type: MSG.SETTINGS_UPDATED, settings: contentSettings(settings) }).catch(() => {});
      }),
    );
  } catch {
    /* ignore */
  }
}

async function ensureAlarms(settings) {
  try {
    if (settings.keepAwake?.enabled) {
      await chrome.alarms.create(ALARM_NAMES.KEEP_AWAKE_SWEEP, { periodInMinutes: 1 });
    } else {
      await chrome.alarms.clear(ALARM_NAMES.KEEP_AWAKE_SWEEP);
    }
    if (settings.mcp?.localBridgeEnabled) {
      await chrome.alarms.create(ALARM_NAMES.WS_KEEPALIVE, { periodInMinutes: 1 });
    } else {
      await chrome.alarms.clear(ALARM_NAMES.WS_KEEPALIVE);
    }
  } catch {
    /* ignore */
  }
}

function updateSettings(change) {
  return withSettings(async () => {
    const current = cachedSettings || await loadSettingsFromStorage();
    const saved = await saveSettingsToStorage(change(current));
    cachedSettings = saved;
    wsBridge.sync();
    if (saved.keepAwake.enabled !== current.keepAwake.enabled ||
        saved.mcp.localBridgeEnabled !== current.mcp.localBridgeEnabled) {
      await ensureAlarms(saved);
    }
    if (saved.keepAwake.enabled !== current.keepAwake.enabled) {
      await applyKeepAwakeToVestTabs(saved.keepAwake.enabled);
    }
    if (saved.keepAwake.enabled !== current.keepAwake.enabled || saved.locale !== current.locale ||
        saved.promoHelper.enabled !== current.promoHelper.enabled ||
        saved.promoHelper.autoFillEmpty !== current.promoHelper.autoFillEmpty) {
      await broadcastSettings(saved);
    }
    return saved;
  });
}

function applyPatch(current, patch) {
  return {
    locale: patch.locale ?? current.locale,
    keepAwake: { ...current.keepAwake, ...patch.keepAwake },
    promoHelper: { ...current.promoHelper, ...patch.promoHelper },
    mcp: { ...current.mcp, ...patch.mcp, token: current.mcp.token },
    safety: { ...current.safety, ...patch.safety, killSwitch: current.safety.killSwitch },
    permissions: {
      ...current.permissions, ...patch.permissions,
      tools: { ...current.permissions.tools, ...patch.permissions?.tools },
    },
  };
}

async function buildExtensionState() {
  const [settings, auditLog, vestTabs] = await Promise.all([
    getFreshSettings(),
    withAuditLog(getAuditLog),
    chrome.tabs.query({ url: VEST_TAB_PATTERN }).catch(() => []),
  ]);
  // Clean stale tab status entries
  const openIds = new Set(vestTabs.map((t) => t.id));
  for (const id of tabStatuses.keys()) {
    if (!openIds.has(id)) tabStatuses.delete(id);
  }

  const activeTab = vestTabs.find((t) => t.active) || vestTabs[0] || null;
  const activeStatus = activeTab && tabStatuses.has(activeTab.id) ? tabStatuses.get(activeTab.id) : null;
  const wsStatus = wsBridge.getStatus();
  const hasSession = gatewayClient.hasSession();

  return {
    settings,
    auditLog,
    vestTabCount: vestTabs.length,
    wsStatus,
    hasSession,
    activeTab: activeTab
      ? {
          id: activeTab.id,
          url: activeTab.url || '',
          title: activeTab.title || '',
          autoDiscardable: activeTab.autoDiscardable,
          symbol: detectSymbolFromTab(activeTab.url, activeTab.title) || activeStatus?.symbol || '',
          hasSession,
          keepAwakeRunning: activeStatus?.keepAwakeRunning === true,
          wsStatus,
          updatedAt: activeStatus?.updatedAt || 0,
        }
      : null,
  };
}

// Initialize WS bridge and alarms immediately when service worker wakes
void getFreshSettings().then((settings) => {
  wsBridge.sync();
  return ensureAlarms(settings);
});

chrome.runtime.onInstalled.addListener(async () => {
  const settings = await getFreshSettings();
  await applyKeepAwakeToVestTabs(settings.keepAwake.enabled);
});

chrome.runtime.onStartup.addListener(async () => {
  const settings = await getFreshSettings();
  await applyKeepAwakeToVestTabs(settings.keepAwake.enabled);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  const settings = await getFreshSettings();
  if (alarm?.name === ALARM_NAMES.KEEP_AWAKE_SWEEP && settings.keepAwake.enabled) {
    await applyKeepAwakeToVestTabs(true);
  }
  if (alarm?.name === ALARM_NAMES.WS_KEEPALIVE) {
    wsBridge.sync();
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;
  if (!tab?.url || !tab.url.startsWith(VEST_APP_ORIGIN)) return;
  const settings = await getFreshSettings();
  if (settings.keepAwake.enabled) {
    await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStatuses.delete(tabId);
});

chrome.windows.onRemoved.addListener((windowId) => {
  for (const [reqId, entry] of pendingConfirmations.entries()) {
    if (entry.windowId === windowId) {
      entry.windowId = null; // already closed
      settleConfirmation(reqId, false);
    }
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return false;
  if (sender?.id !== chrome.runtime.id) return false;

  (async () => {
    switch (msg.type) {
      case MSG.GET_CONTENT_SETTINGS: {
        sendResponse({ ok: true, settings: contentSettings(await getFreshSettings()) });
        return;
      }

      case MSG.GET_STATE: {
        const state = await buildExtensionState();
        sendResponse({ ok: true, state });
        return;
      }

      case MSG.SAVE_SETTINGS: {
        if (!msg.patch || typeof msg.patch !== 'object') {
          sendResponse({ ok: false, error: 'INVALID_SETTINGS_PATCH' });
          return;
        }
        const saved = await updateSettings((current) => applyPatch(current, msg.patch));
        sendResponse({ ok: true, settings: saved });
        return;
      }

      case MSG.REGENERATE_TOKEN: {
        const next = await updateSettings((current) => ({
          ...current,
          mcp: { ...current.mcp, token: generateAuthToken() },
        }));
        sendResponse({ ok: true, settings: next });
        return;
      }

      case MSG.TOGGLE_KILL_SWITCH: {
        const next = await updateSettings((current) => ({
          ...current,
          safety: {
            ...current.safety,
            killSwitch: typeof msg.active === 'boolean' ? msg.active : !current.safety.killSwitch,
          },
        }));
        sendResponse({ ok: true, settings: next });
        return;
      }

      case MSG.RECORD_AUDIT: {
        if (msg.entry && typeof msg.entry === 'object') {
          await recordAuditEntry(msg.entry);
          const updated = await getAuditLog();
          sendResponse({ ok: true, count: updated.length });
          return;
        }
        sendResponse({ ok: false, error: 'INVALID_AUDIT_ENTRY' });
        return;
      }

      case MSG.CLEAR_AUDIT_LOG: {
        await withAuditLog(() => setAuditLog([]));
        sendResponse({ ok: true });
        return;
      }

      case MSG.AUTH_OBSERVED: {
        if (!isVestTabSender(sender)) {
          sendResponse({ ok: false, error: 'FORBIDDEN' });
          return;
        }
        gatewayClient.observeBearer(msg.bearer, msg.pathname);
        sendResponse({ ok: true, hasSession: gatewayClient.hasSession() });
        return;
      }

      case MSG.GET_CONFIRM_REQUEST: {
        if (!isConfirmPageSender(sender)) {
          sendResponse({ ok: false, error: 'FORBIDDEN' });
          return;
        }
        const entry = pendingConfirmations.get(String(msg.reqId || ''));
        if (!entry) {
          sendResponse({ ok: false, error: 'NOT_FOUND' });
          return;
        }
        sendResponse({
          ok: true,
          request: {
            toolName: entry.toolName,
            args: entry.args,
            locale: entry.locale,
          },
        });
        return;
      }

      case MSG.RESOLVE_WRITE_CONFIRM: {
        if (!isConfirmPageSender(sender)) {
          sendResponse({ ok: false, error: 'FORBIDDEN' });
          return;
        }
        const settled = settleConfirmation(String(msg.reqId || ''), msg.approved === true);
        sendResponse({ ok: settled });
        return;
      }

      case MSG.HEARTBEAT: {
        const tabId = sender?.tab?.id;
        if (typeof tabId === 'number') {
          const settings = await getFreshSettings();
          if (settings.keepAwake.enabled) {
            await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
          }
          const prev = tabStatuses.get(tabId) || {};
          tabStatuses.set(tabId, { ...prev, updatedAt: Date.now() });
        }
        sendResponse({ ok: true, ts: Date.now() });
        return;
      }

      case MSG.TAB_STATUS_UPDATE: {
        const tabId = sender?.tab?.id;
        if (typeof tabId === 'number' && msg.status && typeof msg.status === 'object') {
          tabStatuses.set(tabId, {
            url: String(msg.status.url || sender.tab.url || ''),
            title: String(msg.status.title || sender.tab.title || ''),
            symbol: String(msg.status.symbol || ''),
            keepAwakeRunning: msg.status.keepAwakeRunning === true,
            updatedAt: Date.now(),
          });
        }
        sendResponse({ ok: true });
        return;
      }

      default:
        sendResponse({ ok: false, error: 'UNKNOWN_MESSAGE' });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: String(err?.message || err) });
  });

  return true; // keep async sendResponse channel open
});
