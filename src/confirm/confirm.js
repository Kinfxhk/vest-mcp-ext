// Vest MCP Bridge — Extension-Owned Write Confirmation Window Controller
// Runs strictly in chrome-extension:// origin; page scripts have ZERO DOM access.
import { MSG } from '../shared/constants.js';
import { t } from '../shared/i18n.js';

const params = new URLSearchParams(window.location.search);
const reqId = params.get('reqId') || '';
let decided = false;

const el = (id) => document.getElementById(id);

async function sendDecision(approved) {
  if (decided) return;
  decided = true;
  try {
    await chrome.runtime.sendMessage({
      type: MSG.RESOLVE_WRITE_CONFIRM,
      reqId,
      approved: approved === true,
    });
  } catch {
    /* ignore */
  }
  window.close();
}

async function init() {
  if (!reqId) {
    window.close();
    return;
  }
  const res = await chrome.runtime
    .sendMessage({ type: MSG.GET_CONFIRM_REQUEST, reqId })
    .catch(() => null);

  if (!res?.ok || !res.request) {
    window.close();
    return;
  }

  const { toolName, args, locale = 'en' } = res.request;
  el('txt-title').textContent = t(locale, 'confirmTitle');
  el('txt-subtitle').textContent = t(locale, 'confirmSubtitle');
  el('btn-reject').textContent = t(locale, 'confirmReject');
  el('btn-approve').textContent = t(locale, 'confirmApprove');
  el('txt-tool-name').textContent = String(toolName || 'unknown');
  el('txt-args').textContent = JSON.stringify(args ?? {}, null, 2);

  el('btn-reject').focus();
}

el('btn-reject').addEventListener('click', () => void sendDecision(false));
el('btn-approve').addEventListener('click', () => void sendDecision(true));

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    void sendDecision(false);
  }
});

void init();
