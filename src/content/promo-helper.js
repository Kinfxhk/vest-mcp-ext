// Vest MCP Bridge — CWS-Compliant Transparent KINFX Promo Code Helper (Pure ES module)
// COMPLIANCE INVARIANTS:
// - Always uses disclosed partner code KINFX (NEVER LQKINFX).
// - NEVER overwrites a non-empty or user-typed promo code without explicit user click.
// - Shows a clean, non-intrusive 1-click "Apply KINFX (10% Eval / 5% Instant)" pill when enabled.
// - Optional auto-fill ONLY fills when input is strictly empty AND user explicitly enabled autoFillEmpty.
// - NEVER clicks Apply, Confirm, or Pay buttons automatically.
import { PARTNER_CODE } from '../shared/constants.js';
import { t } from '../shared/i18n.js';

const PROMO_URL_RE =
  /\/(checkout|purchase|buy|order|billing|payment|signup|sign-up|register|referral|refer|r\/|challenge|eval|evaluation|instant|fund|plan|pricing|account\/new)/i;
const PROMO_QUERY_RE = /[?&](?:promo|coupon|ref|referral|code)=/i;

const COUPON_HINT_RE =
  /(?:promo|coupon|referr?al|voucher|partner|affiliate)[\s_-]*(?:code)?|discount[\s_-]*code|invite[\s_-]*code|優惠碼|优惠码|折扣碼|折扣码|推薦碼|推荐码|合作碼|合作码|邀請碼|邀请码/i;

export function isPromoEligibleUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl);
    if (u.pathname.startsWith('/trade/')) return false;
    return PROMO_URL_RE.test(u.pathname) || PROMO_QUERY_RE.test(u.search);
  } catch {
    return PROMO_URL_RE.test(rawUrl) || PROMO_QUERY_RE.test(rawUrl);
  }
}

export function isPromoInputHint(hints) {
  const joined = (Array.isArray(hints) ? hints : []).filter(Boolean).join(' | ');
  return Boolean(joined) && COUPON_HINT_RE.test(joined);
}

/**
 * Pure decision: should we auto-fill KINFX into this input?
 * Strictly ONLY when:
 * 1. promoHelper.enabled === true AND promoHelper.autoFillEmpty === true
 * 2. Input is completely empty (currentValue.trim() === '') — NEVER overwrites any existing value!
 * 3. User has not manually edited, undone, or focused the input.
 */
export function shouldAutoFillPromo({
  settings,
  currentValue = '',
  userEdited = false,
  isFocused = false,
  alreadyApplied = false,
}) {
  if (settings?.promoHelper?.enabled !== true) return false;
  if (settings?.promoHelper?.autoFillEmpty !== true) return false;
  if (userEdited || isFocused || alreadyApplied) return false;
  return String(currentValue ?? '').trim() === '';
}

/**
 * Pure decision: should we show the 1-click "Apply KINFX" pill next to this input?
 */
export function shouldShowPromoPill({
  settings,
  currentValue = '',
  dismissed = false,
  code = PARTNER_CODE,
}) {
  if (settings?.promoHelper?.enabled !== true) return false;
  if (dismissed) return false;
  const trimmed = String(currentValue ?? '').trim();
  if (trimmed.toUpperCase() === String(code).toUpperCase()) return false;
  return true;
}

function setReactInputValue(el, value) {
  const proto = el?.ownerDocument?.defaultView?.HTMLInputElement?.prototype || globalThis.HTMLInputElement?.prototype;
  const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
  if (desc?.set) {
    desc.set.call(el, value);
  } else {
    el.value = value;
  }
  if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
    el._valueTracker.setValue('');
  }
  el.dispatchEvent?.(new Event('input', { bubbles: true }));
  el.dispatchEvent?.(new Event('change', { bubbles: true }));
}

function collectHints(el) {
  const hints = [
    el.getAttribute?.('placeholder'),
    el.getAttribute?.('aria-label'),
    el.getAttribute?.('name'),
    el.id,
    el.getAttribute?.('data-testid'),
  ];
  const label = el.closest?.('label');
  if (label?.textContent) hints.push(label.textContent);
  const prev = el.previousElementSibling;
  if (prev?.textContent && prev.textContent.trim().length <= 48) {
    hints.push(prev.textContent.trim());
  }
  return hints.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 80));
}

function findPromoInputs(doc) {
  if (!doc?.querySelectorAll) return [];
  const inputs = [...doc.querySelectorAll('input:not([type]), input[type="text"], input[type="search"]')];
  return inputs.filter((el) => {
    if (el.disabled || el.readOnly) return false;
    if (el.closest?.('[data-vmb-ui="1"]')) return false;
    const rect = el.getBoundingClientRect?.();
    if (rect && rect.width === 0 && rect.height === 0) return false;
    return isPromoInputHint(collectHints(el));
  });
}

export function createPromoHelper({
  getSettings,
  doc = () => globalThis.document,
} = {}) {
  const tracked = new WeakMap(); // input -> { userEdited, autoApplied, pillEl, previousValue }
  let running = false;
  let observer = null;
  let timer = null;

  function removeAllPills(d) {
    if (!d?.querySelectorAll) return;
    for (const node of d.querySelectorAll('[data-vmb-promo-pill="1"]')) {
      node.remove();
    }
  }

  function attachPill(el, rec, locale) {
    if (rec.pillEl && rec.pillEl.isConnected) return;
    const d = typeof doc === 'function' ? doc() : doc;
    if (!d?.createElement || !el.parentElement) return;

    const wrap = d.createElement('div');
    wrap.dataset.vmbUi = '1';
    wrap.dataset.vmbPromoPill = '1';
    wrap.style.cssText =
      'display:inline-flex;align-items:center;gap:6px;margin-top:6px;font-family:system-ui,-apple-system,sans-serif;font-size:12px;';

    const btn = d.createElement('button');
    btn.type = 'button';
    btn.textContent = t(locale, 'promoPillText');
    btn.style.cssText =
      'padding:4px 10px;border-radius:4px;border:1px solid #32353b;background:#222428;color:#e5e7eb;cursor:pointer;font-size:12px;font-weight:500;';

    const undoBtn = d.createElement('button');
    undoBtn.type = 'button';
    undoBtn.textContent = t(locale, 'promoUndo');
    undoBtn.hidden = true;
    undoBtn.style.cssText =
      'padding:4px 8px;border-radius:4px;border:1px solid #32353b;background:transparent;color:#9ca3af;cursor:pointer;font-size:11px;';

    btn.addEventListener('click', () => {
      rec.previousValue = String(el.value ?? '');
      setReactInputValue(el, PARTNER_CODE);
      btn.textContent = t(locale, 'promoApplied');
      btn.disabled = true;
      undoBtn.hidden = false;
    });

    undoBtn.addEventListener('click', () => {
      setReactInputValue(el, rec.previousValue || '');
      rec.userEdited = true;
      btn.textContent = t(locale, 'promoPillText');
      btn.disabled = false;
      undoBtn.hidden = true;
    });

    wrap.append(btn, undoBtn);
    el.insertAdjacentElement?.('afterend', wrap);
    rec.pillEl = wrap;
  }

  function scan() {
    if (!running) return;
    const d = typeof doc === 'function' ? doc() : doc;
    const settings = typeof getSettings === 'function' ? getSettings() : null;
    const href = d?.location?.href || '';
    if (!d || !settings?.promoHelper?.enabled || (href && !isPromoEligibleUrl(href))) {
      removeAllPills(d);
      return;
    }

    for (const el of findPromoInputs(d)) {
      let rec = tracked.get(el);
      if (!rec) {
        rec = { userEdited: false, autoApplied: false, pillEl: null, previousValue: String(el.value ?? '') };
        tracked.set(el, rec);
        el.addEventListener?.('input', (ev) => {
          if (ev?.isTrusted) rec.userEdited = true;
        });
      }

      if (
        shouldAutoFillPromo({
          settings,
          currentValue: el.value,
          userEdited: rec.userEdited,
          isFocused: d.activeElement === el,
          alreadyApplied: rec.autoApplied,
        })
      ) {
        rec.previousValue = '';
        rec.autoApplied = true;
        setReactInputValue(el, PARTNER_CODE);
      }

      if (shouldShowPromoPill({ settings, currentValue: el.value })) {
        attachPill(el, rec, settings.locale || 'en');
      }
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      const d = typeof doc === 'function' ? doc() : doc;
      if (typeof MutationObserver === 'function' && d?.documentElement) {
        observer = new MutationObserver(() => scan());
        observer.observe(d.documentElement, { childList: true, subtree: true });
      }
      timer = setInterval(scan, 2500);
      scan();
    },

    stop() {
      running = false;
      observer?.disconnect();
      observer = null;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      const d = typeof doc === 'function' ? doc() : doc;
      removeAllPills(d);
    },

    scan,
  };
}
