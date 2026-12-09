// Vest MCP Bridge — Permission Gating, Safety Guardrails & Audit Redaction (Pure ES module)
import { MAX_AUDIT_ENTRIES } from './constants.js';
import { TOOL_BY_NAME } from './tools.js';

const SENSITIVE_KEY_RE = /^(?:authorization|token|jwt|secret|cookie|password|api_?key|bearer)$/i;

/**
 * Evaluate whether a tool is currently permitted by user settings.
 * Enforces:
 * 1. Tool must exist in registry.
 * 2. Category master toggle (`readEnabled` or `writeEnabled`) must be true.
 * 3. Per-tool toggle (`permissions.tools[name]`) must be true.
 * 4. For write tools, `safety.killSwitch` must NOT be active.
 */
export function evaluateToolPermission(toolName, settings, { source = 'local-mcp' } = {}) {
  const def = TOOL_BY_NAME[toolName];
  if (!def) {
    return { allowed: false, code: 'UNKNOWN_TOOL', reason: `Unknown tool: ${String(toolName)}` };
  }
  const perms = settings?.permissions || {};
  const safety = settings?.safety || {};

  if (def.category === 'read') {
    if (perms.readEnabled !== true) {
      return { allowed: false, code: 'READ_CATEGORY_DISABLED', reason: 'Read-only MCP tools are disabled in settings.' };
    }
  } else if (def.category === 'write') {
    if (source === 'webmcp') {
      return {
        allowed: false,
        code: 'WEBMCP_WRITE_FORBIDDEN',
        reason: 'Write/Execution tools cannot be invoked from page-level WebMCP (read-only surface).',
      };
    }
    if (safety.killSwitch === true) {
      return { allowed: false, code: 'KILL_SWITCH_ACTIVE', reason: 'Emergency Kill Switch is active — all AI write actions are blocked.' };
    }
    if (perms.writeEnabled !== true) {
      return { allowed: false, code: 'WRITE_CATEGORY_DISABLED', reason: 'Write/Execution MCP tools are disabled (explicit opt-in required).' };
    }
  }

  if (perms.tools?.[toolName] !== true) {
    return { allowed: false, code: 'TOOL_DISABLED', reason: `Tool "${toolName}" is disabled in settings.` };
  }

  return { allowed: true, code: 'OK', reason: null, category: def.category };
}

/**
 * Validate write-tool execution against safety guardrails (notional cap, leverage cap, kill switch).
 */
export function validateWriteGuardrails({
  toolName,
  args = {},
  settings,
  resolvedNotionalUsd = null,
  source = 'local-mcp',
}) {
  const perm = evaluateToolPermission(toolName, settings, { source });
  if (!perm.allowed) {
    return { allowed: false, code: perm.code, reason: perm.reason };
  }
  if (perm.category !== 'write') {
    return { allowed: true, code: 'OK', reason: null };
  }

  const safety = settings?.safety || {};
  if (safety.killSwitch === true) {
    return { allowed: false, code: 'KILL_SWITCH_ACTIVE', reason: 'Emergency Kill Switch is active.' };
  }

  if (toolName === 'vest_place_order') {
    const maxNotional = Number(safety.maxOrderNotionalUsd);
    const maxLeverage = Number(safety.maxLeverage);

    const notional = Number.isFinite(resolvedNotionalUsd) && resolvedNotionalUsd > 0
      ? resolvedNotionalUsd
      : Number(args.notionalUsd);

    if (!Number.isFinite(notional) || notional <= 0) {
      return {
        allowed: false,
        code: 'NOTIONAL_UNKNOWN',
        reason: 'Unable to determine order USD notional. Provide notionalUsd or ensure live ticker price is available.',
      };
    }

    if (Number.isFinite(maxNotional) && maxNotional > 0 && notional > maxNotional) {
      return {
        allowed: false,
        code: 'NOTIONAL_LIMIT_EXCEEDED',
        reason: `Order notional ($${notional.toFixed(2)}) exceeds configured cap ($${maxNotional.toFixed(2)}).`,
      };
    }

    if (args.leverage !== undefined && args.leverage !== null && args.leverage !== '') {
      const lev = Number(args.leverage);
      if (!Number.isFinite(lev) || lev <= 0) {
        return { allowed: false, code: 'INVALID_LEVERAGE', reason: 'Leverage must be a positive number.' };
      }
      if (Number.isFinite(maxLeverage) && maxLeverage > 0 && lev > maxLeverage) {
        return {
          allowed: false,
          code: 'LEVERAGE_LIMIT_EXCEEDED',
          reason: `Requested leverage (${lev}x) exceeds configured cap (${maxLeverage}x).`,
        };
      }
    }
  }

  return {
    allowed: true,
    code: 'OK',
    reason: null,
    requireConfirmation: safety.requireConfirmation !== false,
  };
}

/** Redact sensitive keys and truncate values for safe local audit logging. */
export function redactArgsForAudit(args, depth = 0) {
  if (args === null || args === undefined || depth > 3) return null;
  if (typeof args === 'string') {
    if (/^\s*Bearer\s+/i.test(args) || /^eyJ[A-Za-z0-9_-]+\./.test(args.trim())) {
      return '[REDACTED]';
    }
    return args.length > 80 ? `${args.slice(0, 77)}...` : args;
  }
  if (typeof args === 'number' || typeof args === 'boolean') return args;
  if (Array.isArray(args)) return args.slice(0, 10).map((x) => redactArgsForAudit(x, depth + 1));
  if (typeof args === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(args)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactArgsForAudit(v, depth + 1);
      }
    }
    return out;
  }
  return null;
}

export function createAuditEntry({
  toolName,
  category = 'read',
  status = 'allowed', // 'allowed' | 'blocked' | 'confirmed' | 'rejected' | 'error'
  args = {},
  durationMs = 0,
  error = null,
  source = 'local-mcp', // 'local-mcp' | 'webmcp'
}) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now(),
    toolName: String(toolName || 'unknown'),
    category,
    status,
    source,
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    args: redactArgsForAudit(args),
    error: error ? String(error).slice(0, 160) : null,
  };
}

export function appendAuditEntry(list, entry, maxEntries = MAX_AUDIT_ENTRIES) {
  const prev = Array.isArray(list) ? list : [];
  return [entry, ...prev].slice(0, maxEntries);
}
