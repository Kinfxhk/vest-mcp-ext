import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeepAwake } from '../src/content/keep-awake.js';
import {
  isPromoEligibleUrl,
  isPromoInputHint,
  shouldAutoFillPromo,
  shouldShowPromoPill,
} from '../src/content/promo-helper.js';
import { PARTNER_CODE, PARTNER_LINK } from '../src/shared/constants.js';
import { createDefaultSettings } from '../src/shared/settings.js';

test('keep-awake acquires Wake Lock, Web Lock, sends heartbeat, and tears down cleanly', async () => {
  let wakeReleased = false;
  let heartbeats = 0;
  let cleared = false;

  const mockNav = {
    wakeLock: {
      request: async () => ({
        addEventListener() {},
        release: async () => {
          wakeReleased = true;
        },
      }),
    },
    locks: {
      request: (_name, _opts, fn) => fn(),
    },
  };
  const mockDoc = {
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
  };
  const mockRuntime = {
    id: 'test-ext-id',
    sendMessage: async () => {
      heartbeats += 1;
    },
  };

  const ka = createKeepAwake({
    doc: () => mockDoc,
    nav: () => mockNav,
    runtime: () => mockRuntime,
    setIntervalFn: () => 42,
    clearIntervalFn: (id) => {
      if (id === 42) cleared = true;
    },
  });

  ka.start();
  await Promise.resolve();
  assert.equal(ka.isRunning(), true);
  assert.equal(heartbeats, 1);
  assert.equal(ka.getState().hasWakeLock, true);
  assert.equal(ka.getState().hasWebLock, true);

  ka.stop();
  assert.equal(ka.isRunning(), false);
  assert.equal(wakeReleased, true);
  assert.equal(cleared, true);
});

test('promo helper scopes to checkout/referral URLs, uses tightened hints, and NEVER overwrites non-empty input', () => {
  assert.equal(PARTNER_CODE, 'KINFX');
  assert.equal(PARTNER_LINK, 'https://next.vestmarkets.com/r/kinfx');

  // URL scoping (never runs on /trade/*)
  assert.equal(isPromoEligibleUrl('https://next.vestmarkets.com/trade/BTC-PERP'), false);
  assert.equal(isPromoEligibleUrl('https://next.vestmarkets.com/checkout'), true);
  assert.equal(isPromoEligibleUrl('https://next.vestmarkets.com/r/kinfx'), true);
  assert.equal(isPromoEligibleUrl('https://next.vestmarkets.com/signup?ref=test'), true);

  // Tightened coupon hints (no broad standalone discount/invite/優惠)
  assert.equal(isPromoInputHint(['Promo Code']), true);
  assert.equal(isPromoInputHint(['優惠碼']), true);
  assert.equal(isPromoInputHint(['Discount Code']), true);
  assert.equal(isPromoInputHint(['Invite friends']), false);
  assert.equal(isPromoInputHint(['Discount %']), false);
  assert.equal(isPromoInputHint(['Limit Price']), false);

  const s = createDefaultSettings();
  assert.equal(shouldShowPromoPill({ settings: s, currentValue: '' }), true);
  assert.equal(shouldShowPromoPill({ settings: s, currentValue: 'KINFX' }), false);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '' }), false);

  s.promoHelper.autoFillEmpty = true;
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '' }), true);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '   ' }), true);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: 'MYCODE' }), false);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '', userEdited: true }), false);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '', isFocused: true }), false);

  s.promoHelper.enabled = false;
  assert.equal(shouldShowPromoPill({ settings: s, currentValue: '' }), false);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '' }), false);
});
