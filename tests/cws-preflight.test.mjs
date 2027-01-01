import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('manifest.json and _locales comply with Chrome Web Store hard limits and minimal permissions', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, '116');
  assert.equal(manifest.default_locale, 'en');
  assert.deepEqual(manifest.permissions, ['storage', 'alarms']);
  assert.deepEqual(manifest.host_permissions, [
    'https://next.vestmarkets.com/*',
    'https://api-gateway.hz.vestmarkets.com/*',
    'https://server-prod.hz.vestmarkets.com/*',
  ]);

  // MAIN-world passive auth observer declared directly in content_scripts at document_start
  const mainCs = manifest.content_scripts.find((c) => c.world === 'MAIN');
  assert.ok(mainCs, 'MAIN-world content_script must be declared in manifest');
  assert.equal(mainCs.run_at, 'document_start');
  assert.deepEqual(mainCs.js, ['src/content/vest-page-bridge.js']);

  // web_accessible_resources uses dynamic URLs and never exposes removed/MAIN/background scripts
  assert.equal(manifest.web_accessible_resources[0].use_dynamic_url, true);
  assert.equal(manifest.web_accessible_resources[0].resources.includes('src/content/vest-page-bridge.js'), false);
  assert.equal(manifest.web_accessible_resources[0].resources.includes('src/content/confirm-modal.js'), false);
  assert.equal(manifest.web_accessible_resources[0].resources.includes('src/content/mcp-executor.js'), false);
  assert.equal(manifest.web_accessible_resources[0].resources.includes('src/content/ws-bridge.js'), false);

  for (const locale of ['en', 'zh_TW']) {
    const msgs = JSON.parse(fs.readFileSync(path.join(ROOT, `_locales/${locale}/messages.json`), 'utf8'));
    assert.ok(msgs.extName.message.length <= 75, `${locale} name too long`);
    assert.ok(msgs.extDesc.message.length <= 132, `${locale} description too long`);
  }
});

test('security invariants: zero MAIN-world command execution, zero CustomEvent nonce IPC, SW-owned WS & API execution', () => {
  const mainJs = fs.readFileSync(path.join(ROOT, 'src/content/main.js'), 'utf8');
  const contentLoaderJs = fs.readFileSync(path.join(ROOT, 'src/content/content-script.js'), 'utf8');
  const bridgeJs = fs.readFileSync(path.join(ROOT, 'src/content/vest-page-bridge.js'), 'utf8');
  const swJs = fs.readFileSync(path.join(ROOT, 'src/background/service-worker.js'), 'utf8');

  // Zero CustomEvent IPC or DOM nonce leak
  for (const [label, code] of [
    ['main.js', mainJs],
    ['content-script.js', contentLoaderJs],
    ['vest-page-bridge.js', bridgeJs],
  ]) {
    assert.equal(/new\s+CustomEvent\s*\(/.test(code), false, `CustomEvent IPC forbidden in ${label}`);
    assert.equal(/vmbNonce|data-vmb-nonce|bridgeNonce/.test(code), false, `Nonce leak pattern found in ${label}`);
    assert.equal(/vmb:api-request|vmb:api-response|vmb:port-init/.test(code), false, `Forbidden IPC pattern in ${label}`);
  }

  // MAIN-world vest-page-bridge.js must be 100% passive auth-header observer ONLY
  const forbiddenMainPatterns = [
    /handleApiRequest/,
    /positions-open/,
    /positions-close/,
    /positions-reduce/,
    /cancel-order/,
    /stop-loss/,
    /take-profit/,
    /vmb:port-init/,
    /vmb:api-request/,
    /vmb:api-response/,
    /dataset\.vmbBridgeReady/,
    /addEventListener/,
    /MessageChannel/,
  ];
  for (const re of forbiddenMainPatterns) {
    assert.equal(re.test(bridgeJs), false, `Forbidden MAIN-world pattern ${re} found in vest-page-bridge.js`);
  }

  // Executor and WS client moved strictly into background/ (removed from content/)
  assert.equal(fs.existsSync(path.join(ROOT, 'src/content/mcp-executor.js')), false, 'mcp-executor.js must not live in src/content/');
  assert.equal(fs.existsSync(path.join(ROOT, 'src/content/ws-bridge.js')), false, 'ws-bridge.js must not live in src/content/');
  assert.equal(fs.existsSync(path.join(ROOT, 'src/background/mcp-executor.js')), true, 'Missing src/background/mcp-executor.js');
  assert.equal(fs.existsSync(path.join(ROOT, 'src/background/ws-bridge.js')), true, 'Missing src/background/ws-bridge.js');
  assert.equal(fs.existsSync(path.join(ROOT, 'src/shared/vest-gateway-api.js')), true, 'Missing src/shared/vest-gateway-api.js');

  // Service worker owns WS client, MCP executor, Gateway API client, and confirmation popup window
  assert.equal(/createLocalWsBridge/.test(swJs), true, 'Service worker must own WS bridge');
  assert.equal(/createMcpExecutor/.test(swJs), true, 'Service worker must own MCP executor');
  assert.equal(/createVestGatewayClient/.test(swJs), true, 'Service worker must own Vest Gateway API client');
  assert.equal(fs.existsSync(path.join(ROOT, 'src/content/confirm-modal.js')), false, 'In-page confirm-modal.js must be removed');
  assert.equal(fs.existsSync(path.join(ROOT, 'src/confirm/confirm.html')), true, 'Missing src/confirm/confirm.html');
  assert.equal(fs.existsSync(path.join(ROOT, 'src/confirm/confirm.js')), true, 'Missing src/confirm/confirm.js');
  assert.equal(/showModal|<dialog/.test(mainJs), false, 'In-page <dialog> forbidden in content script');
  assert.equal(/chrome\.windows\s*\.create/.test(swJs), true, 'Service worker must open extension confirmation window');
  assert.equal(/isConfirmPageSender/.test(swJs), true, 'Service worker must verify confirm page sender');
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
  assert.equal(listing.includes('src/confirm/confirm.html'), true, 'confirm.html must be packaged in ZIP');
  assert.equal(listing.includes('src/background/mcp-executor.js'), true, 'src/background/mcp-executor.js must be packaged in ZIP');
  assert.equal(listing.includes('src/background/ws-bridge.js'), true, 'src/background/ws-bridge.js must be packaged in ZIP');
  assert.equal(listing.includes('src/shared/vest-gateway-api.js'), true, 'src/shared/vest-gateway-api.js must be packaged in ZIP');
});

test('the isolated content module and all its imports are in web_accessible_resources', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const resources = manifest.web_accessible_resources[0].resources;
  const modules = new Set(['src/content/main.js']);
  for (const file of modules) {
    assert.ok(resources.includes(file), 'Missing content import ' + file);
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const [, spec] of source.matchAll(/^import\s+[^;]+?from\s+['"]([^'"]+)['"]/gm)) {
      modules.add(path.posix.join(path.posix.dirname(file), spec));
    }
  }
});
