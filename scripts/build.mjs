#!/usr/bin/env node
// Build & CWS Pre-Flight Packager for Vest MCP Bridge
// Produces:
//   1. dist/vest-mcp-ext-unpacked/ (ready for Chrome Load Unpacked)
//   2. dist/vest-mcp-ext-cws.zip   (manifest.json at archive root, ready for CWS upload)
//
// Requires Info-ZIP `zip` and `unzip` on PATH. macOS includes both.
// Debian/Ubuntu: sudo apt-get install zip unzip.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execInfoZip } from './info-zip.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const UNPACKED_DIR = path.join(DIST_DIR, 'vest-mcp-ext-unpacked');
const ZIP_PATH = path.join(DIST_DIR, 'vest-mcp-ext-cws.zip');

function assert(cond, msg) {
  if (!cond) throw new Error(`CWS Pre-Flight Failed: ${msg}`);
}

function validateCwsPreflight() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert(manifest.manifest_version === 3, 'manifest_version must be 3');
  assert(manifest.default_locale === 'en', 'default_locale must be set');

  for (const locale of ['en', 'zh_TW']) {
    const msgs = JSON.parse(fs.readFileSync(path.join(ROOT, `_locales/${locale}/messages.json`), 'utf8'));
    const name = msgs.extName?.message || '';
    const desc = msgs.extDesc?.message || '';
    assert(name.length > 0 && name.length <= 75, `[${locale}] extName length ${name.length} exceeds 75`);
    assert(desc.length > 0 && desc.length <= 132, `[${locale}] extDesc length ${desc.length} exceeds 132`);
  }

  // Verify icons exist and are RGB without alpha (PNG color type 2)
  for (const size of [16, 32, 48, 128]) {
    const iconPath = path.join(ROOT, `icons/icon-${size}.png`);
    assert(fs.existsSync(iconPath), `Missing icon: ${iconPath}`);
    const buf = fs.readFileSync(iconPath);
    assert(buf[25] === 2, `Icon ${iconPath} must be RGB without alpha (colorType=2, got ${buf[25]})`);
  }

  console.log('[build] CWS pre-flight checks PASSED.');
}

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === '.DS_Store') continue;
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

validateCwsPreflight();

fs.rmSync(UNPACKED_DIR, { recursive: true, force: true });
fs.rmSync(ZIP_PATH, { force: true });
fs.mkdirSync(UNPACKED_DIR, { recursive: true });

const INCLUDE = ['manifest.json', '_locales', 'icons', 'src', 'PRIVACY.md'];
for (const item of INCLUDE) {
  copyRecursive(path.join(ROOT, item), path.join(UNPACKED_DIR, item));
}

let zipListing;
try {
  execInfoZip('zip', ['-r', '-X', ZIP_PATH, '.'], { cwd: UNPACKED_DIR, stdio: 'pipe' });
  zipListing = execInfoZip('unzip', ['-Z1', ZIP_PATH], { encoding: 'utf8' });
} catch (err) {
  if (err && err.code === 'ENOENT') {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

// Verify manifest.json is at archive root
assert(zipListing.split('\n').includes('manifest.json'), 'manifest.json must be at CWS ZIP root');

const sizeKb = (fs.statSync(ZIP_PATH).size / 1024).toFixed(1);
console.log(`[build] Unpacked dir: ${UNPACKED_DIR}`);
console.log(`[build] CWS ZIP:      ${ZIP_PATH} (${sizeKb} KB)`);
