// Vest MCP Bridge — Shared Constants (Pure ES module)

export const EXTENSION_VERSION = '1.0.0';
export const MCP_PROTOCOL_VERSION = '2024-11-05';

export const VEST_APP_ORIGIN = 'https://next.vestmarkets.com';
export const VEST_GATEWAY_ORIGIN = 'https://api-gateway.hz.vestmarkets.com';
export const VEST_MARKET_API_ORIGIN = VEST_GATEWAY_ORIGIN;
export const VEST_MARKET_WS_URL = 'wss://ws.hz.vestmarkets.com/ws?version=1.0';

// Disclosed affiliate partner code (ALWAYS KINFX)
export const PARTNER_CODE = 'KINFX';
export const PARTNER_LINK = 'https://next.vestmarkets.com/r/kinfx';

export const DEFAULT_MCP_PORT = 3847;
export const MIN_MCP_PORT = 1024;
export const MAX_MCP_PORT = 65535;

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: 'vmb_settings_v1',
  AUDIT_LOG: 'vmb_audit_log_v1',
});

export const MAX_AUDIT_ENTRIES = 50;

export const MSG = Object.freeze({
  GET_CONTENT_SETTINGS: 'vmb:get-content-settings',
  GET_STATE: 'vmb:get-state',
  SAVE_SETTINGS: 'vmb:save-settings',
  REGENERATE_TOKEN: 'vmb:regenerate-token',
  TOGGLE_KILL_SWITCH: 'vmb:toggle-kill-switch',
  CLEAR_AUDIT_LOG: 'vmb:clear-audit-log',
  RECORD_AUDIT: 'vmb:record-audit',
  HEARTBEAT: 'vmb:heartbeat',
  TAB_STATUS_UPDATE: 'vmb:tab-status-update',
  SETTINGS_UPDATED: 'vmb:settings-updated',
  AUTH_OBSERVED: 'vmb:auth-observed',
  GET_CONFIRM_REQUEST: 'vmb:get-confirm-request',
  RESOLVE_WRITE_CONFIRM: 'vmb:resolve-write-confirm',
});

export const ALARM_NAMES = Object.freeze({
  KEEP_AWAKE_SWEEP: 'vmb-keep-awake-sweep',
  WS_KEEPALIVE: 'vmb-ws-keepalive',
});
