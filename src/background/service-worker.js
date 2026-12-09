// Vest MCP Bridge — MV3 Background Service Worker
import { ALARM_NAMES, MSG, STORAGE_KEYS, VEST_APP_ORIGIN } from '../shared/constants.js';
import { appendAuditEntry, redactArgsForAudit } from '../shared/guardrails.js';
import { fetchPublicMarketApi } from '../shared/public-market-api.js';
import {
  generateAuthToken,
  loadSettingsFromStorage,
  saveSettingsToStorage,
} from '../shared/settings.js';

const VEST_TAB_PATTERN = `${VEST_APP_ORIGIN}/*`;
const CONFIRM_TIMEOUT_MS = 60_000;

// Live tab status map (in-memory per SW lifetime; refreshed on heartbeat/status updates)
const tabStatuses = new Map(); // tabId -> { url, symbol, hasSession, keepAwakeRunning, wsStatus, updatedAt }

// Pending extension-owned write confirmations (page DOM has ZERO access)
const pendingConfirmations = new Map(); // reqId -> { toolName, args, locale, resolve, timer, windowId }

function isConfirmPageSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const confirmPrefix = chrome.runtime.getURL('src/confirm/confirm.html');
  return typeof sender.url === 'string' && sender.url.startsWith(confirmPrefix);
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
        return chrome.tabs.sendMessage(tab.id, { type: MSG.SETTINGS_UPDATED, settings }).catch(() => {});
      }),
    );
  } catch {
    /* ignore */
  }
}

async function ensureKeepAwakeAlarm(enabled) {
  try {
    if (enabled) {
      await chrome.alarms.create(ALARM_NAMES.KEEP_AWAKE_SWEEP, { periodInMinutes: 1 });
    } else {
      await chrome.alarms.clear(ALARM_NAMES.KEEP_AWAKE_SWEEP);
    }
  } catch {
    /* ignore */
  }
}

async function buildExtensionState() {
  const [settings, auditLog, vestTabs] = await Promise.all([
    loadSettingsFromStorage(),
    getAuditLog(),
    chrome.tabs.query({ url: VEST_TAB_PATTERN }).catch(() => []),
  ]);

  // Clean stale tab status entries
  const openIds = new Set(vestTabs.map((t) => t.id));
  for (const id of tabStatuses.keys()) {
    if (!openIds.has(id)) tabStatuses.delete(id);
  }

  const activeTab = vestTabs.find((t) => t.active) || vestTabs[0] || null;
  const activeStatus = activeTab && tabStatuses.has(activeTab.id) ? tabStatuses.get(activeTab.id) : null;

  return {
    settings,
    auditLog,
    vestTabCount: vestTabs.length,
    activeTab: activeTab
      ? {
          id: activeTab.id,
          url: activeTab.url || '',
          title: activeTab.title || '',
          autoDiscardable: activeTab.autoDiscardable,
          symbol: activeStatus?.symbol || '',
          hasSession: activeStatus?.hasSession === true,
          keepAwakeRunning: activeStatus?.keepAwakeRunning === true,
          wsStatus: activeStatus?.wsStatus || 'disconnected',
          updatedAt: activeStatus?.updatedAt || 0,
        }
      : null,
  };
}

chrome.runtime.onInstalled.addListener(async () => {
  const settings = await loadSettingsFromStorage();
  await ensureKeepAwakeAlarm(settings.keepAwake.enabled);
  await applyKeepAwakeToVestTabs(settings.keepAwake.enabled);
});

chrome.runtime.onStartup.addListener(async () => {
  const settings = await loadSettingsFromStorage();
  await ensureKeepAwakeAlarm(settings.keepAwake.enabled);
  await applyKeepAwakeToVestTabs(settings.keepAwake.enabled);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm?.name !== ALARM_NAMES.KEEP_AWAKE_SWEEP) return;
  const settings = await loadSettingsFromStorage();
  if (settings.keepAwake.enabled) {
    await applyKeepAwakeToVestTabs(true);
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;
  if (!tab?.url || !tab.url.startsWith(VEST_APP_ORIGIN)) return;
  const settings = await loadSettingsFromStorage();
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
      case MSG.GET_STATE: {
        const state = await buildExtensionState();
        sendResponse({ ok: true, state });
        return;
      }

      case MSG.SAVE_SETTINGS: {
        const saved = await saveSettingsToStorage(msg.settings);
        await ensureKeepAwakeAlarm(saved.keepAwake.enabled);
        await applyKeepAwakeToVestTabs(saved.keepAwake.enabled);
        await broadcastSettings(saved);
        sendResponse({ ok: true, settings: saved });
        return;
      }

      case MSG.REGENERATE_TOKEN: {
        const current = await loadSettingsFromStorage();
        const next = await saveSettingsToStorage({
          ...current,
          mcp: { ...current.mcp, token: generateAuthToken() },
        });
        await broadcastSettings(next);
        sendResponse({ ok: true, settings: next });
        return;
      }

      case MSG.TOGGLE_KILL_SWITCH: {
        const current = await loadSettingsFromStorage();
        const nextVal = typeof msg.active === 'boolean' ? msg.active : !current.safety.killSwitch;
        const next = await saveSettingsToStorage({
          ...current,
          safety: { ...current.safety, killSwitch: nextVal },
        });
        await broadcastSettings(next);
        sendResponse({ ok: true, settings: next });
        return;
      }

      case MSG.RECORD_AUDIT: {
        if (msg.entry && typeof msg.entry === 'object') {
          const prev = await getAuditLog();
          const updated = appendAuditEntry(prev, msg.entry);
          await setAuditLog(updated);
          sendResponse({ ok: true, count: updated.length });
          return;
        }
        sendResponse({ ok: false, error: 'INVALID_AUDIT_ENTRY' });
        return;
      }

      case MSG.CLEAR_AUDIT_LOG: {
        await setAuditLog([]);
        sendResponse({ ok: true });
        return;
      }

      case MSG.PUBLIC_API_FETCH: {
        const result = await fetchPublicMarketApi(msg.op, msg.payload || {});
        sendResponse(result);
        return;
      }

      case MSG.REQUEST_WRITE_CONFIRM: {
        const approved = await openConfirmationWindow({
          toolName: msg.toolName,
          args: msg.args,
          locale: msg.locale,
        });
        sendResponse({ ok: true, approved });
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
          const settings = await loadSettingsFromStorage();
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
            symbol: String(msg.status.symbol || ''),
            hasSession: msg.status.hasSession === true,
            keepAwakeRunning: msg.status.keepAwakeRunning === true,
            wsStatus: String(msg.status.wsStatus || 'disconnected'),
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
