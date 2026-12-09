import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeepAwake } from '../src/content/keep-awake.js';
import {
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

test('promo helper strictly uses KINFX and NEVER overwrites non-empty user input', () => {
  assert.equal(PARTNER_CODE, 'KINFX');
  assert.equal(PARTNER_LINK, 'https://next.vestmarkets.com/r/kinfx');

  assert.equal(isPromoInputHint(['Promo Code']), true);
  assert.equal(isPromoInputHint(['優惠碼']), true);
  assert.equal(isPromoInputHint(['Limit Price']), false);

  const s = createDefaultSettings();
  // Default: pill enabled, autoFillEmpty OFF
  assert.equal(shouldShowPromoPill({ settings: s, currentValue: '' }), true);
  assert.equal(shouldShowPromoPill({ settings: s, currentValue: 'KINFX' }), false);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '' }), false);

  // Explicit opt-in autoFillEmpty ON: fills ONLY when strictly empty
  s.promoHelper.autoFillEmpty = true;
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '' }), true);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '   ' }), true);
  // NEVER overwrites a non-empty code!
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: 'MYCODE' }), false);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '', userEdited: true }), false);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '', isFocused: true }), false);

  // Disabled globally
  s.promoHelper.enabled = false;
  assert.equal(shouldShowPromoPill({ settings: s, currentValue: '' }), false);
  assert.equal(shouldAutoFillPromo({ settings: s, currentValue: '' }), false);
});
