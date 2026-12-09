// Vest MCP Bridge — Settings, Auth Token & Loopback Validation (Pure ES module)
import {
  DEFAULT_MCP_PORT,
  MAX_MCP_PORT,
  MIN_MCP_PORT,
  STORAGE_KEYS,
} from './constants.js';
import { TOOL_DEFINITIONS } from './tools.js';

/** Generate a cryptographically secure 256-bit hex token. */
export function generateAuthToken(cryptoObj = globalThis.crypto) {
  const bytes = new Uint8Array(32);
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    throw new Error('CRYPTO_UNAVAILABLE');
  }
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function createDefaultToolPermissions() {
  const map = {};
  for (const tool of TOOL_DEFINITIONS) {
    map[tool.name] = tool.defaultEnabled === true;
  }
  return map;
}

export function createDefaultSettings(token = '') {
  return {
    locale: 'en', // 'en' | 'zh_TW'
    keepAwake: {
      enabled: true,
    },
    mcp: {
      localBridgeEnabled: true,
      webMcpEnabled: false, // Explicit opt-in only; read-only tools only
      port: DEFAULT_MCP_PORT,
      token: token || generateAuthToken(),
    },
    permissions: {
      readEnabled: true,
      writeEnabled: false, // Explicit opt-in required
      tools: createDefaultToolPermissions(),
    },
    safety: {
      killSwitch: false,
      maxOrderNotionalUsd: 500,
      maxLeverage: 10,
      requireConfirmation: true,
    },
    promoHelper: {
      enabled: true, // Disclosed non-intrusive 1-click KINFX pill
      autoFillEmpty: false, // Explicit opt-in: auto-fill only when empty
    },
  };
}

export function clampPort(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_MCP_PORT || n > MAX_MCP_PORT) {
    return DEFAULT_MCP_PORT;
  }
  return n;
}

export function clampPositiveNumber(raw, fallback, min = 1, max = 1_000_000) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, n);
}

export function sanitizeToken(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^[a-f0-9]{32,128}$/i.test(trimmed) ? trimmed : '';
}

export function sanitizeSettings(raw, fallbackToken = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const defaults = createDefaultSettings(sanitizeToken(src.mcp?.token) || fallbackToken || generateAuthToken());
  const locale = src.locale === 'zh_TW' ? 'zh_TW' : 'en';

  const toolMap = createDefaultToolPermissions();
  const rawTools = src.permissions?.tools && typeof src.permissions.tools === 'object' ? src.permissions.tools : {};
  for (const tool of TOOL_DEFINITIONS) {
    if (typeof rawTools[tool.name] === 'boolean') {
      toolMap[tool.name] = rawTools[tool.name];
    }
  }

  return {
    locale,
    keepAwake: {
      enabled: typeof src.keepAwake?.enabled === 'boolean' ? src.keepAwake.enabled : defaults.keepAwake.enabled,
    },
    mcp: {
      localBridgeEnabled:
        typeof src.mcp?.localBridgeEnabled === 'boolean'
          ? src.mcp.localBridgeEnabled
          : defaults.mcp.localBridgeEnabled,
      webMcpEnabled:
        typeof src.mcp?.webMcpEnabled === 'boolean' ? src.mcp.webMcpEnabled : defaults.mcp.webMcpEnabled,
      port: clampPort(src.mcp?.port),
      token: sanitizeToken(src.mcp?.token) || defaults.mcp.token,
    },
    permissions: {
      readEnabled:
        typeof src.permissions?.readEnabled === 'boolean'
          ? src.permissions.readEnabled
          : defaults.permissions.readEnabled,
      writeEnabled:
        typeof src.permissions?.writeEnabled === 'boolean'
          ? src.permissions.writeEnabled
          : defaults.permissions.writeEnabled,
      tools: toolMap,
    },
    safety: {
      killSwitch:
        typeof src.safety?.killSwitch === 'boolean' ? src.safety.killSwitch : defaults.safety.killSwitch,
      maxOrderNotionalUsd: clampPositiveNumber(
        src.safety?.maxOrderNotionalUsd,
        defaults.safety.maxOrderNotionalUsd,
        1,
        10_000_000,
      ),
      maxLeverage: clampPositiveNumber(src.safety?.maxLeverage, defaults.safety.maxLeverage, 1, 100),
      requireConfirmation:
        typeof src.safety?.requireConfirmation === 'boolean'
          ? src.safety.requireConfirmation
          : defaults.safety.requireConfirmation,
    },
    promoHelper: {
      enabled:
        typeof src.promoHelper?.enabled === 'boolean' ? src.promoHelper.enabled : defaults.promoHelper.enabled,
      autoFillEmpty:
        typeof src.promoHelper?.autoFillEmpty === 'boolean'
          ? src.promoHelper.autoFillEmpty
          : defaults.promoHelper.autoFillEmpty,
    },
  };
}

/** Build a strict loopback WebSocket URL for the local companion MCP server. */
export function buildLoopbackWsUrl({ port, token }) {
  const safePort = clampPort(port);
  const safeToken = sanitizeToken(token);
  if (!safeToken) return null;
  return `ws://127.0.0.1:${safePort}/?token=${encodeURIComponent(safeToken)}`;
}

/** Strictly verify that a WebSocket URL targets 127.0.0.1 (never remote hosts or 0.0.0.0). */
export function isStrictLoopbackWsUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'ws:') return false;
    if (u.hostname !== '127.0.0.1') return false;
    const port = Number(u.port);
    if (!Number.isInteger(port) || port < MIN_MCP_PORT || port > MAX_MCP_PORT) return false;
    const token = u.searchParams.get('token');
    return sanitizeToken(token).length >= 32;
  } catch {
    return false;
  }
}

/** Constant-time token comparison (works in both browser & Node). */
export function verifyAuthToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!expected || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export async function loadSettingsFromStorage(storage = globalThis.chrome?.storage?.local) {
  if (!storage?.get) return createDefaultSettings();
  const res = await storage.get(STORAGE_KEYS.SETTINGS);
  const existing = res?.[STORAGE_KEYS.SETTINGS];
  if (!existing) {
    const fresh = createDefaultSettings();
    if (storage.set) {
      await storage.set({ [STORAGE_KEYS.SETTINGS]: fresh });
    }
    return fresh;
  }
  return sanitizeSettings(existing);
}

export async function saveSettingsToStorage(settings, storage = globalThis.chrome?.storage?.local) {
  const clean = sanitizeSettings(settings);
  if (storage?.set) {
    await storage.set({ [STORAGE_KEYS.SETTINGS]: clean });
  }
  return clean;
}
