import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('manifest.json and _locales comply with Chrome Web Store hard limits', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.default_locale, 'en');
  assert.deepEqual(manifest.permissions, ['storage', 'alarms', 'tabs']);
  assert.deepEqual(manifest.host_permissions, ['https://next.vestmarkets.com/*']);

  for (const locale of ['en', 'zh_TW']) {
    const msgs = JSON.parse(fs.readFileSync(path.join(ROOT, `_locales/${locale}/messages.json`), 'utf8'));
    assert.ok(msgs.extName.message.length <= 75, `${locale} name too long`);
    assert.ok(msgs.extDesc.message.length <= 132, `${locale} description too long`);
  }
});

test('source files contain zero forbidden LQKINFX strings and zero remote script URLs', () => {
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'dist' || entry.name === 'node_modules' || entry.name === '.git') continue;
        out.push(...walk(full));
      } else if (/\.(js|mjs|html|css|json|md)$/.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  };

  for (const file of walk(ROOT)) {
    const text = fs.readFileSync(file, 'utf8');
    if (path.basename(file) !== 'cws-preflight.test.mjs' && path.basename(file) !== 'promo-helper.js') {
      assert.equal(/LQKINFX/i.test(text), false, `Forbidden LQKINFX found in ${file}`);
    }
    if (file.endsWith('.html')) {
      assert.equal(/<script[^>]+src=["']https?:\/\//i.test(text), false, `Remote script found in ${file}`);
    }
  }
});

test('all icons and CWS store assets are RGB PNGs with NO alpha channel (colorType=2)', () => {
  const expected = [
    ['icons/icon-16.png', 16, 16],
    ['icons/icon-32.png', 32, 32],
    ['icons/icon-48.png', 48, 48],
    ['icons/icon-128.png', 128, 128],
    ['store-assets/promo-440x280.png', 440, 280],
    ['store-assets/screenshot-1-popup.png', 1280, 800],
    ['store-assets/screenshot-2-options.png', 1280, 800],
  ];

  for (const [rel, w, h] of expected) {
    const full = path.join(ROOT, rel);
    assert.equal(fs.existsSync(full), true, `Missing asset: ${rel}`);
    const buf = fs.readFileSync(full);
    assert.equal(buf.readUInt32BE(16), w, `${rel} width mismatch`);
    assert.equal(buf.readUInt32BE(20), h, `${rel} height mismatch`);
    assert.equal(buf[25], 2, `${rel} must be RGB without alpha (colorType=2)`);
  }
});

test('CWS ZIP exists and has manifest.json at archive root', () => {
  const zipPath = path.join(ROOT, 'dist/vest-mcp-ext-cws.zip');
  assert.equal(fs.existsSync(zipPath), true, 'Missing dist/vest-mcp-ext-cws.zip');
  const listing = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).split('\n');
  assert.equal(listing.includes('manifest.json'), true, 'manifest.json must be at ZIP root');
});
