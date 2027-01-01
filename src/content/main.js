// Vest MCP Bridge — Isolated Content Script Orchestrator
// Manages Anti-Tab-Sleep Wake Lock, optional KINFX promo pill, and tab metadata reporting.
// All MCP execution, WebSocket bridging, and Vest API requests run strictly in service-worker.js.
import { MSG } from '../shared/constants.js';
import { createKeepAwake } from './keep-awake.js';
import { createPromoHelper } from './promo-helper.js';

function detectSymbolFromPage() {
  const m = window.location.pathname.match(/\/trade\/([A-Za-z0-9._-]+)/i);
  if (m) return decodeURIComponent(m[1]).toUpperCase();
  const titleMatch = document.title.match(/\|\s*([A-Za-z0-9._-]+)\s*\|/);
  return titleMatch ? titleMatch[1].toUpperCase() : '';
}

export async function bootstrapVestMcpContent() {
  if (window.__VMB_CONTENT_STARTED__) return;
  window.__VMB_CONTENT_STARTED__ = true;

  const response = await chrome.runtime.sendMessage({ type: MSG.GET_CONTENT_SETTINGS });
  if (!response?.ok) return;
  let settings = response.settings;
  const keepAwake = createKeepAwake();
  const promoHelper = createPromoHelper({ getSettings: () => settings });

  function reportStatus() {
    if (!chrome.runtime?.id) return;
    chrome.runtime
      .sendMessage({
        type: MSG.TAB_STATUS_UPDATE,
        status: {
          url: window.location.href,
          title: document.title,
          symbol: detectSymbolFromPage(),
          keepAwakeRunning: keepAwake.isRunning(),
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
