// Vest MCP Bridge — Popup UI Controller
import { MSG } from '../shared/constants.js';
import { t } from '../shared/i18n.js';

let currentState = null;

const el = (id) => document.getElementById(id);

function formatTime(ts) {
  if (!ts) return '--:--';
  const d = new Date(ts);
  return d.toTimeString().slice(0, 8);
}

function setDot(id, cls) {
  const node = el(id);
  if (!node) return;
  node.className = cls ? `dot ${cls}` : 'dot';
}

function render(state) {
  currentState = state;
  const { settings, activeTab, auditLog } = state;
  const loc = settings.locale || 'en';

  el('txt-brand-title').textContent = t(loc, 'brandTitle');
  el('txt-brand-sub').textContent = t(loc, 'brandSubtitle');
  el('btn-locale').textContent = loc === 'zh_TW' ? 'EN' : '繁中';
  el('txt-status-tab').textContent = t(loc, 'statusVestTab');
  el('txt-status-session').textContent = t(loc, 'statusSession');
  el('txt-status-keepawake').textContent = t(loc, 'statusKeepAwake');
  el('txt-status-mcp').textContent = t(loc, 'statusMcpBridge');
  el('txt-quick-controls').textContent = t(loc, 'quickControls');
  el('txt-read-tools').textContent = t(loc, 'readTools');
  el('txt-write-tools').textContent = t(loc, 'writeTools');
  el('txt-keepawake').textContent = t(loc, 'keepAwake');
  el('txt-localmcp').textContent = t(loc, 'localMcp');
  el('txt-recent-audit').textContent = t(loc, 'recentAudit');
  el('btn-footer-options').textContent = t(loc, 'openSettings');

  // Kill Switch
  const killActive = settings.safety?.killSwitch === true;
  el('kill-strip').classList.toggle('is-active', killActive);
  setDot('kill-dot', killActive ? 'danger' : 'ok');
  el('txt-kill-label').textContent = t(loc, 'killSwitchLabel');
  el('txt-kill-desc').textContent = t(loc, killActive ? 'killSwitchActive' : 'killSwitchIdle');

  // Status rows
  const wsState = state.wsStatus || activeTab?.wsStatus || 'disconnected';
  const hasSession = state.hasSession === true || activeTab?.hasSession === true;
  if (activeTab) {
    setDot('dot-tab', 'ok');
    el('val-tab').textContent = activeTab.symbol || t(loc, 'detected');
    setDot('dot-session', hasSession ? 'ok' : 'warn');
    el('val-session').textContent = t(loc, hasSession ? 'ready' : 'waiting');
    const kaActive = settings.keepAwake?.enabled && activeTab.keepAwakeRunning;
    setDot('dot-keepawake', kaActive ? 'ok' : '');
    el('val-keepawake').textContent = t(loc, kaActive ? 'active' : 'inactive');
  } else {
    setDot('dot-tab', '');
    el('val-tab').textContent = t(loc, 'notFound');
    setDot('dot-session', hasSession ? 'ok' : '');
    el('val-session').textContent = hasSession ? t(loc, 'ready') : '—';
    setDot('dot-keepawake', settings.keepAwake?.enabled ? 'warn' : '');
    el('val-keepawake').textContent = t(loc, settings.keepAwake?.enabled ? 'active' : 'inactive');
  }
  setDot('dot-mcp', wsState === 'connected' ? 'ok' : wsState === 'connecting' ? 'warn' : '');
  el('val-mcp').textContent = t(loc, wsState);

  // Quick toggles
  el('chk-read').checked = settings.permissions?.readEnabled === true;
  el('chk-write').checked = settings.permissions?.writeEnabled === true;
  el('chk-keepawake').checked = settings.keepAwake?.enabled === true;
  el('chk-localmcp').checked = settings.mcp?.localBridgeEnabled === true;

  // Recent Audit Log (top 5)
  const listEl = el('audit-list');
  listEl.innerHTML = '';
  const recent = Array.isArray(auditLog) ? auditLog.slice(0, 5) : [];
  if (recent.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'audit-empty';
    empty.textContent = t(loc, 'noAuditEntries');
    listEl.appendChild(empty);
  } else {
    for (const item of recent) {
      const row = document.createElement('div');
      row.className = 'audit-item';
      const time = document.createElement('span');
      time.className = 'audit-time';
      time.textContent = formatTime(item.ts);
      const tool = document.createElement('span');
      tool.className = 'audit-tool';
      tool.textContent = item.toolName;
      const st = document.createElement('span');
      st.className = 'audit-status';
      const dot = document.createElement('span');
      dot.className = `dot ${
        item.status === 'allowed' || item.status === 'confirmed'
          ? 'ok'
          : item.status === 'blocked' || item.status === 'rejected'
            ? 'warn'
            : 'danger'
      }`;
      const label = document.createElement('span');
      label.textContent = item.status;
      st.append(dot, label);
      row.append(time, tool, st);
      listEl.appendChild(row);
    }
  }
}

async function savePatch(mutator) {
  if (!currentState) return;
  const next = structuredClone(currentState.settings);
  mutator(next);
  const res = await chrome.runtime.sendMessage({ type: MSG.SAVE_SETTINGS, settings: next });
  if (res?.ok) {
    await refresh();
  }
}

async function refresh() {
  const res = await chrome.runtime.sendMessage({ type: MSG.GET_STATE });
  if (res?.ok && res.state) {
    render(res.state);
  }
}

el('btn-open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());
el('btn-footer-options').addEventListener('click', () => chrome.runtime.openOptionsPage());

el('btn-locale').addEventListener('click', () => {
  void savePatch((s) => {
    s.locale = s.locale === 'zh_TW' ? 'en' : 'zh_TW';
  });
});

el('btn-kill-switch').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: MSG.TOGGLE_KILL_SWITCH });
  if (res?.ok) await refresh();
});

el('chk-read').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.permissions.readEnabled = e.target.checked;
  });
});

el('chk-write').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.permissions.writeEnabled = e.target.checked;
  });
});

el('chk-keepawake').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.keepAwake.enabled = e.target.checked;
  });
});

el('chk-localmcp').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.mcp.localBridgeEnabled = e.target.checked;
  });
});

void refresh();
