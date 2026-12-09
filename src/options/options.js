// Vest MCP Bridge — Settings / Options Page Controller
import { MSG, PARTNER_LINK } from '../shared/constants.js';
import { t } from '../shared/i18n.js';
import { READ_TOOLS, WRITE_TOOLS } from '../shared/tools.js';

let currentState = null;
let selectedClient = 'claude';
let savedTimer = null;

const el = (id) => document.getElementById(id);

function buildConfigSnippet(client, settings) {
  const port = String(settings.mcp.port || 3847);
  const token = settings.mcp.token || '<PASTE_VEST_MCP_TOKEN>';
  const serverEntry = {
    command: 'node',
    args: ['/path/to/vest-mcp-ext/mcp-server/index.js'],
    env: {
      VEST_MCP_PORT: port,
      VEST_MCP_TOKEN: token,
    },
  };

  if (client === 'hermes') {
    return (
      `# ~/.hermes/config.yaml\nmcp_servers:\n  vest_markets:\n    command: node\n` +
      `    args:\n      - /path/to/vest-mcp-ext/mcp-server/index.js\n    env:\n` +
      `      VEST_MCP_PORT: "${port}"\n      VEST_MCP_TOKEN: "${token}"`
    );
  }
  return JSON.stringify({ mcpServers: { 'vest-markets': serverEntry } }, null, 2);
}

function showSaved(locale) {
  const node = el('saved-indicator');
  node.textContent = t(locale, 'savedToast');
  if (savedTimer) clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    node.textContent = '';
  }, 1800);
}

function renderToolList(containerId, tools, settings) {
  const wrap = el(containerId);
  wrap.innerHTML = '';
  for (const tool of tools) {
    const label = document.createElement('label');
    label.className = 'tool-row';
    const info = document.createElement('div');
    const name = document.createElement('span');
    name.className = 'tool-name';
    name.textContent = tool.name;
    const desc = document.createElement('span');
    desc.className = 'tool-desc';
    desc.textContent = tool.description;
    info.append(name, desc);

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = settings.permissions?.tools?.[tool.name] === true;
    chk.addEventListener('change', () => {
      void savePatch((s) => {
        s.permissions.tools[tool.name] = chk.checked;
      });
    });

    label.append(info, chk);
    wrap.appendChild(label);
  }
}

function renderAuditTable(auditLog, locale) {
  const tbody = el('audit-tbody');
  tbody.innerHTML = '';
  const list = Array.isArray(auditLog) ? auditLog : [];
  if (list.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.textContent = t(locale, 'noAuditEntries');
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }
  for (const item of list) {
    const tr = document.createElement('tr');
    const tdTime = document.createElement('td');
    tdTime.className = 'mono';
    tdTime.textContent = new Date(item.ts).toTimeString().slice(0, 8);
    const tdTool = document.createElement('td');
    tdTool.className = 'mono';
    tdTool.textContent = item.toolName;
    const tdSrc = document.createElement('td');
    tdSrc.textContent = item.source || 'local-mcp';
    const tdStatus = document.createElement('td');
    tdStatus.textContent = item.error ? `${item.status} (${item.error})` : item.status;
    const tdDur = document.createElement('td');
    tdDur.className = 'mono';
    tdDur.textContent = `${item.durationMs || 0} ms`;
    tr.append(tdTime, tdTool, tdSrc, tdStatus, tdDur);
    tbody.appendChild(tr);
  }
}

function render(state) {
  currentState = state;
  const { settings, activeTab, auditLog } = state;
  const loc = settings.locale || 'en';

  el('txt-brand-title').textContent = t(loc, 'brandTitle');
  el('txt-brand-sub').textContent = t(loc, 'brandSubtitle');
  el('nav-overview').textContent = t(loc, 'navOverview');
  el('nav-permissions').textContent = t(loc, 'navPermissions');
  el('nav-safety').textContent = t(loc, 'navSafety');
  el('nav-keepawake').textContent = t(loc, 'navKeepAwake');
  el('nav-audit').textContent = t(loc, 'navAudit');
  el('btn-locale').textContent = loc === 'zh_TW' ? 'Switch to English' : '切換至繁體中文';

  // Top bar status
  const wsStatus = state.wsStatus || activeTab?.wsStatus || 'disconnected';
  el('dot-ws').className = `dot ${wsStatus === 'connected' ? 'ok' : wsStatus === 'connecting' ? 'warn' : ''}`;
  el('txt-ws-status').textContent = `${t(loc, 'statusMcpBridge')}: ${t(loc, wsStatus)}`;
  el('txt-tab-status').textContent = activeTab
    ? `${t(loc, 'statusVestTab')}: ${activeTab.symbol || t(loc, 'detected')}`
    : t(loc, 'notFound');

  const killBtn = el('btn-kill-switch');
  const killActive = settings.safety?.killSwitch === true;
  killBtn.classList.toggle('is-active', killActive);
  killBtn.textContent = killActive ? t(loc, 'killSwitchActive') : t(loc, 'killSwitchLabel');

  // Overview / MCP Setup
  el('txt-mcp-title').textContent = t(loc, 'mcpSetupTitle');
  el('txt-mcp-desc').textContent = t(loc, 'mcpSetupDesc');
  el('txt-local-bridge-label').textContent = t(loc, 'localMcp');
  el('txt-port-label').textContent = t(loc, 'portLabel');
  el('txt-token-label').textContent = t(loc, 'tokenLabel');
  el('btn-copy-token').textContent = t(loc, 'copy');
  el('btn-regen-token').textContent = t(loc, 'regenerate');
  el('txt-webmcp-label').textContent = t(loc, 'webMcpLabel');
  el('txt-webmcp-desc').textContent = t(loc, 'webMcpDesc');
  el('txt-snippets-title').textContent = t(loc, 'configSnippets');
  el('btn-copy-snippet').textContent = t(loc, 'copy');

  el('opt-local-bridge').checked = settings.mcp.localBridgeEnabled === true;
  el('opt-port').value = String(settings.mcp.port);
  el('opt-token').textContent = settings.mcp.token;
  el('opt-webmcp').checked = settings.mcp.webMcpEnabled === true;
  el('snippet-code').textContent = buildConfigSnippet(selectedClient, settings);

  // Permissions
  el('txt-perm-title').textContent = t(loc, 'permissionsTitle');
  el('txt-perm-desc').textContent = t(loc, 'permissionsDesc');
  el('txt-read-cat').textContent = t(loc, 'readCategoryTitle');
  el('txt-write-cat').textContent = t(loc, 'writeCategoryTitle');
  el('opt-read-master').checked = settings.permissions.readEnabled === true;
  el('opt-write-master').checked = settings.permissions.writeEnabled === true;
  renderToolList('list-read-tools', READ_TOOLS, settings);
  renderToolList('list-write-tools', WRITE_TOOLS, settings);

  // Safety
  el('txt-safety-title').textContent = t(loc, 'safetyTitle');
  el('txt-safety-desc').textContent = t(loc, 'safetyDesc');
  el('txt-max-notional').textContent = t(loc, 'maxNotionalLabel');
  el('txt-max-leverage').textContent = t(loc, 'maxLeverageLabel');
  el('txt-require-confirm').textContent = t(loc, 'requireConfirmLabel');
  el('txt-require-confirm-desc').textContent = t(loc, 'requireConfirmDesc');
  el('opt-max-notional').value = String(settings.safety.maxOrderNotionalUsd);
  el('opt-max-leverage').value = String(settings.safety.maxLeverage);
  el('opt-require-confirm').checked = settings.safety.requireConfirmation === true;

  // Keep-Awake & Promo Helper
  el('txt-ka-title').textContent = t(loc, 'keepAwakeTitle');
  el('txt-ka-desc').textContent = t(loc, 'keepAwakeDesc');
  el('txt-ka-label').textContent = t(loc, 'keepAwake');
  el('txt-ka-detail').textContent = t(loc, 'keepAwakeDetail');
  el('opt-keepawake').checked = settings.keepAwake.enabled === true;

  el('txt-promo-title').textContent = t(loc, 'promoTitle');
  el('txt-promo-disclosure').textContent = t(loc, 'promoDisclosure');
  el('link-partner').href = PARTNER_LINK;
  el('link-partner').textContent = t(loc, 'promoVisitLink');
  el('txt-promo-enabled').textContent = t(loc, 'promoEnabledLabel');
  el('txt-promo-autofill').textContent = t(loc, 'promoAutoFillLabel');
  el('opt-promo-enabled').checked = settings.promoHelper.enabled === true;
  el('opt-promo-autofill').checked = settings.promoHelper.autoFillEmpty === true;

  // Audit
  el('txt-audit-title').textContent = t(loc, 'auditTitle');
  el('txt-audit-desc').textContent = t(loc, 'auditDesc');
  el('btn-clear-audit').textContent = t(loc, 'clearLog');
  el('th-time').textContent = t(loc, 'colTime');
  el('th-tool').textContent = t(loc, 'colTool');
  el('th-source').textContent = t(loc, 'colSource');
  el('th-status').textContent = t(loc, 'colStatus');
  el('th-duration').textContent = t(loc, 'colDuration');
  renderAuditTable(auditLog, loc);
}

async function savePatch(mutator) {
  if (!currentState) return;
  const next = structuredClone(currentState.settings);
  mutator(next);
  const res = await chrome.runtime.sendMessage({ type: MSG.SAVE_SETTINGS, settings: next });
  if (res?.ok) {
    showSaved(next.locale || 'en');
    await refresh();
  }
}

async function refresh() {
  const res = await chrome.runtime.sendMessage({ type: MSG.GET_STATE });
  if (res?.ok && res.state) {
    render(res.state);
  }
}

// Sidebar navigation
for (const btn of document.querySelectorAll('.nav-item')) {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    for (const b of document.querySelectorAll('.nav-item')) b.classList.toggle('is-active', b === btn);
    for (const p of document.querySelectorAll('.panel')) p.hidden = p.dataset.panel !== tab;
  });
}

// Snippet client tabs
for (const pill of document.querySelectorAll('.tab-pill')) {
  pill.addEventListener('click', () => {
    selectedClient = pill.dataset.client;
    for (const p of document.querySelectorAll('.tab-pill')) p.classList.toggle('is-active', p === pill);
    if (currentState) {
      el('snippet-code').textContent = buildConfigSnippet(selectedClient, currentState.settings);
    }
  });
}

el('btn-locale').addEventListener('click', () => {
  void savePatch((s) => {
    s.locale = s.locale === 'zh_TW' ? 'en' : 'zh_TW';
  });
});

el('btn-kill-switch').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: MSG.TOGGLE_KILL_SWITCH });
  if (res?.ok) await refresh();
});

el('opt-local-bridge').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.mcp.localBridgeEnabled = e.target.checked;
  });
});

el('opt-port').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.mcp.port = Number(e.target.value);
  });
});

el('opt-webmcp').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.mcp.webMcpEnabled = e.target.checked;
  });
});

el('btn-copy-token').addEventListener('click', async () => {
  if (!currentState) return;
  await navigator.clipboard.writeText(currentState.settings.mcp.token);
  el('btn-copy-token').textContent = t(currentState.settings.locale, 'copied');
  setTimeout(() => {
    el('btn-copy-token').textContent = t(currentState.settings.locale, 'copy');
  }, 1500);
});

el('btn-regen-token').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: MSG.REGENERATE_TOKEN });
  if (res?.ok) await refresh();
});

el('btn-copy-snippet').addEventListener('click', async () => {
  if (!currentState) return;
  await navigator.clipboard.writeText(el('snippet-code').textContent);
  el('btn-copy-snippet').textContent = t(currentState.settings.locale, 'copied');
  setTimeout(() => {
    el('btn-copy-snippet').textContent = t(currentState.settings.locale, 'copy');
  }, 1500);
});

el('opt-read-master').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.permissions.readEnabled = e.target.checked;
  });
});

el('opt-write-master').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.permissions.writeEnabled = e.target.checked;
  });
});

el('opt-max-notional').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.safety.maxOrderNotionalUsd = Number(e.target.value);
  });
});

el('opt-max-leverage').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.safety.maxLeverage = Number(e.target.value);
  });
});

el('opt-require-confirm').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.safety.requireConfirmation = e.target.checked;
  });
});

el('opt-keepawake').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.keepAwake.enabled = e.target.checked;
  });
});

el('opt-promo-enabled').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.promoHelper.enabled = e.target.checked;
  });
});

el('opt-promo-autofill').addEventListener('change', (e) => {
  void savePatch((s) => {
    s.promoHelper.autoFillEmpty = e.target.checked;
  });
});

el('btn-clear-audit').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: MSG.CLEAR_AUDIT_LOG });
  if (res?.ok) await refresh();
});

void refresh();
