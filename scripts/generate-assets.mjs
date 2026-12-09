#!/usr/bin/env node
// Generate CWS-compliant RGB PNGs (NO alpha channel — PNG color type 2)
// using Headless Chrome + pure-Node RGBA->RGB PNG transcoder.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// ---- Pure-Node PNG RGBA/RGB -> RGB (Color Type 2, NO alpha) ----
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function convertPngToRgbNoAlpha(pngBuf, bg = [24, 25, 28]) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!pngBuf.subarray(0, 8).equals(sig)) throw new Error('Invalid PNG signature');

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idats = [];

  while (pos < pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const type = pngBuf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = pngBuf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  if (colorType === 2) return pngBuf; // already RGB without alpha

  const raw = zlib.inflateSync(Buffer.concat(idats));
  const bpp = 4;
  const stride = width * bpp;
  const recon = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y += 1) {
    const filterType = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowIn + x];
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;
      let out = val;
      if (filterType === 1) out = (val + a) & 0xff;
      else if (filterType === 2) out = (val + b) & 0xff;
      else if (filterType === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) out = (val + paeth(a, b, c)) & 0xff;
      recon[rowOut + x] = out;
    }
  }

  const rgbStride = width * 3;
  const rgbRaw = Buffer.alloc(height * (rgbStride + 1));
  for (let y = 0; y < height; y += 1) {
    const outRow = y * (rgbStride + 1);
    rgbRaw[outRow] = 0; // filter none
    const inRow = y * stride;
    for (let x = 0; x < width; x += 1) {
      const r = recon[inRow + x * 4];
      const g = recon[inRow + x * 4 + 1];
      const bl = recon[inRow + x * 4 + 2];
      const a = recon[inRow + x * 4 + 3] / 255;
      rgbRaw[outRow + 1 + x * 3] = Math.round(r * a + bg[0] * (1 - a));
      rgbRaw[outRow + 1 + x * 3 + 1] = Math.round(g * a + bg[1] * (1 - a));
      rgbRaw[outRow + 1 + x * 3 + 2] = Math.round(bl * a + bg[2] * (1 - a));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB, NO alpha
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(rgbRaw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderHtmlToRgbPng(html, width, height, outPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmb-asset-'));
  const htmlPath = path.join(tmpDir, 'render.html');
  const rawPngPath = path.join(tmpDir, 'raw.png');
  fs.writeFileSync(htmlPath, html, 'utf8');

  try {
    execFileSync(
      CHROME_BIN,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        `--window-size=${width},${height}`,
        `--screenshot=${rawPngPath}`,
        `file://${htmlPath}`,
      ],
      { stdio: 'pipe' },
    );
    const raw = fs.readFileSync(rawPngPath);
    const rgb = convertPngToRgbNoAlpha(raw);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, rgb);
    const colorType = rgb[25];
    if (colorType !== 2) throw new Error(`Expected RGB colorType=2, got ${colorType}`);
    console.log(`[assets] Generated ${path.relative(ROOT, outPath)} (${width}x${height}, RGB no-alpha)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function buildIconHtml(size) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:${size}px;height:${size}px;background:#18191c;display:grid;place-items:center;overflow:hidden;}
    svg{width:${Math.round(size * 0.72)}px;height:${Math.round(size * 0.72)}px;}
  </style></head><body>
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="4" y="4" width="56" height="56" rx="14" fill="#202226" stroke="#3b82f6" stroke-width="3"/>
      <path d="M32 14L16 23v18l16 9 16-9V23L32 14z" stroke="#3b82f6" stroke-width="3.5" stroke-linejoin="round"/>
      <path d="M32 32l16-9M32 32v18M32 32L16 23" stroke="#93c5fd" stroke-width="3" stroke-linecap="round"/>
      <circle cx="32" cy="32" r="4" fill="#f3f4f6"/>
    </svg>
  </body></html>`;
}

function buildPromoHtml() {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;width:440px;height:280px;background:#18191c;color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between;padding:28px;border:1px solid #2d3036;}
    .top{display:flex;align-items:center;gap:12px;}
    .logo{width:40px;height:40px;border-radius:10px;background:#202226;border:1.5px solid #3b82f6;display:grid;place-items:center;}
    .tag{font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:#93c5fd;font-weight:600;}
    h1{margin:14px 0 8px 0;font-size:24px;line-height:1.2;font-weight:700;letter-spacing:-0.02em;}
    p{margin:0;font-size:13px;color:#9ca3af;line-height:1.45;}
    .pills{display:flex;gap:8px;margin-top:16px;}
    .pill{font-size:11px;padding:4px 9px;border-radius:4px;background:#202226;border:1px solid #32353b;color:#d1d5db;}
  </style></head><body>
    <div>
      <div class="top">
        <div class="logo">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2"><path d="M12 3L4 7.5v9L12 21l8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>
        </div>
        <span class="tag">Unofficial MV3 Extension</span>
      </div>
      <h1>Vest MCP Bridge</h1>
      <p>Connect Claude Desktop, Cursor &amp; Hermes to Vest Markets with granular AI permissions, safety caps, and Anti-Tab-Sleep.</p>
    </div>
    <div class="pills">
      <span class="pill">14 MCP Tools</span>
      <span class="pill">Kill Switch</span>
      <span class="pill">Anti-Tab-Sleep</span>
      <span class="pill">Local-Only</span>
    </div>
  </body></html>`;
}

function buildScreenshot1PopupHtml() {
  const popupCss = fs.readFileSync(path.join(ROOT, 'src/popup/popup.css'), 'utf8');
  return `<!DOCTYPE html><html lang="en" style="color-scheme:dark"><head><meta charset="utf-8"><style>
    ${popupCss}
    html,body{width:1280px;height:800px;background:#111215;display:grid;grid-template-columns:1fr 380px;align-items:center;gap:64px;padding:0 88px;overflow:hidden;}
    .hero h2{margin:0 0 12px 0;font-size:38px;line-height:1.15;color:#f9fafb;letter-spacing:-0.02em;}
    .hero p{margin:0 0 24px 0;font-size:16px;color:#9ca3af;line-height:1.6;max-width:560px;}
    .grid-feat{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:#2d3036;border:1px solid #2d3036;max-width:560px;}
    .feat{background:#18191c;padding:16px;}
    .feat strong{display:block;font-size:13.5px;color:#f3f4f6;margin-bottom:4px;}
    .feat span{font-size:12.5px;color:#9ca3af;}
    .popup-frame{width:348px;border:1px solid #32353b;border-radius:8px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,0.65);background:#18191c;}
  </style></head><body>
    <div class="hero">
      <h2>Minimal MCP Control.<br>Zero Page Bloat.</h2>
      <p>Vest MCP Bridge keeps your Vest Markets trading workspace untouched while giving AI agents controlled, audited access over an authenticated localhost bridge.</p>
      <div class="grid-feat">
        <div class="feat"><strong>1-Click Kill Switch</strong><span>Instantly freeze all AI write &amp; execution tools.</span></div>
        <div class="feat"><strong>Anti-Tab-Sleep</strong><span>Prevents Chrome from discarding your active Vest tab.</span></div>
        <div class="feat"><strong>Granular Permissions</strong><span>9 read tools ON by default; 5 write tools opt-in only.</span></div>
        <div class="feat"><strong>Local Audit Log</strong><span>Inspect every AI tool call with timestamps &amp; status.</span></div>
      </div>
    </div>
    <div class="popup-frame">
      <header class="topbar">
        <div class="brand">
          <svg class="brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M12 3L4 7.5v9L12 21l8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>
          <div class="brand-text"><h1>Vest MCP Bridge</h1><span class="subtitle">Unofficial AI Bridge &amp; Keep-Awake</span></div>
        </div>
        <div class="topbar-actions"><button class="icon-btn">繁中</button></div>
      </header>
      <section class="kill-strip">
        <button class="kill-btn"><span class="dot ok"></span><span class="kill-copy"><strong>Emergency Kill Switch</strong><small>Click to freeze all AI write tools instantly</small></span></button>
      </section>
      <section class="pane">
        <div class="status-grid">
          <div class="status-row"><span class="status-key">Vest Tab</span><span class="status-val"><span class="dot ok"></span>BTC-PERP</span></div>
          <div class="status-row"><span class="status-key">Vest Session</span><span class="status-val"><span class="dot ok"></span>Authenticated</span></div>
          <div class="status-row"><span class="status-key">Anti-Tab-Sleep</span><span class="status-val"><span class="dot ok"></span>Active</span></div>
          <div class="status-row"><span class="status-key">Local MCP Bridge</span><span class="status-val"><span class="dot ok"></span>Connected</span></div>
        </div>
      </section>
      <section class="pane">
        <div class="pane-head">Quick Controls</div>
        <div class="toggle-list">
          <label class="toggle-row"><span>Read-Only Tools</span><input type="checkbox" checked></label>
          <label class="toggle-row"><span>Write / Execution Tools</span><input type="checkbox"></label>
          <label class="toggle-row"><span>Anti-Tab-Sleep</span><input type="checkbox" checked></label>
          <label class="toggle-row"><span>Local MCP Bridge</span><input type="checkbox" checked></label>
        </div>
      </section>
      <section class="pane">
        <div class="pane-head">Recent AI Calls</div>
        <div class="audit-list">
          <div class="audit-item"><span class="audit-time">14:32:08</span><span class="audit-tool">vest_get_positions</span><span class="audit-status"><span class="dot ok"></span>allowed</span></div>
          <div class="audit-item"><span class="audit-time">14:31:54</span><span class="audit-tool">vest_get_accounts</span><span class="audit-status"><span class="dot ok"></span>allowed</span></div>
          <div class="audit-item"><span class="audit-time">14:31:12</span><span class="audit-tool">vest_get_tickers</span><span class="audit-status"><span class="dot ok"></span>allowed</span></div>
          <div class="audit-item"><span class="audit-time">14:30:40</span><span class="audit-tool">vest_place_order</span><span class="audit-status"><span class="dot warn"></span>blocked</span></div>
        </div>
      </section>
      <footer class="footbar"><button class="link-btn">Open Full Settings &amp; MCP Config</button></footer>
    </div>
  </body></html>`;
}

function buildScreenshot2OptionsHtml() {
  const optionsCss = fs.readFileSync(path.join(ROOT, 'src/options/options.css'), 'utf8');
  return `<!DOCTYPE html><html lang="en" style="color-scheme:dark"><head><meta charset="utf-8"><style>
    ${optionsCss}
    html,body{width:1280px;height:800px;overflow:hidden;}
    .app-shell{height:800px;min-height:800px;}
  </style></head><body>
    <div class="app-shell">
      <aside class="sidebar">
        <div class="sidebar-brand">
          <svg class="brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M12 3L4 7.5v9L12 21l8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>
          <div><strong>Vest MCP Bridge</strong><small>Unofficial AI Bridge</small></div>
        </div>
        <nav class="nav">
          <button class="nav-item is-active">MCP Setup</button>
          <button class="nav-item">Permissions</button>
          <button class="nav-item">Safety Guardrails</button>
          <button class="nav-item">Keep-Awake &amp; Helper</button>
          <button class="nav-item">Audit Log</button>
        </nav>
        <div class="sidebar-footer"><button class="btn-secondary full-width">切換至繁體中文</button></div>
      </aside>
      <main class="workspace">
        <header class="workspace-bar">
          <div class="status-inline">
            <span class="dot ok"></span>
            <span>Local MCP Bridge: Connected</span>
            <span class="sep">|</span>
            <span>Vest Tab: BTC-PERP</span>
          </div>
          <div class="bar-actions"><button class="btn-kill">Emergency Kill Switch</button></div>
        </header>
        <section class="panel">
          <div class="panel-head">
            <h1>Local MCP Server &amp; WebMCP Setup</h1>
            <p>Connect Claude Desktop, Cursor, or Hermes Agent to your live Vest Markets tab over an authenticated localhost WebSocket.</p>
          </div>
          <div class="form-rows">
            <label class="row-control"><div><strong>Local MCP Bridge</strong><small>ws://127.0.0.1 — strictly loopback, authenticated via VEST_MCP_TOKEN</small></div><input type="checkbox" checked></label>
            <div class="row-control"><div><strong>Localhost Port (127.0.0.1)</strong></div><input type="number" value="3847" class="input-num"></div>
            <div class="row-control"><div><strong>Auth Token (VEST_MCP_TOKEN)</strong></div><div class="token-group"><code class="token-code">a94f3c81e0b7d2651c4e9f2a8b7d3e10...</code><button class="btn-secondary">Copy</button><button class="btn-secondary">Regenerate</button></div></div>
            <label class="row-control"><div><strong>Expose WebMCP (navigator.modelContext / __VEST_MCP__)</strong><small>Allows in-page WebMCP clients to call enabled tools subject to the same permissions and guardrails.</small></div><input type="checkbox" checked></label>
          </div>
          <div class="subhead">
            <h2>Client Config Snippets</h2>
            <div class="snippet-tabs">
              <button class="tab-pill is-active">Claude Desktop</button>
              <button class="tab-pill">Cursor</button>
              <button class="tab-pill">Hermes Agent</button>
              <button class="btn-primary">Copy</button>
            </div>
          </div>
          <pre class="code-block">{
  "mcpServers": {
    "vest-markets": {
      "command": "node",
      "args": ["/path/to/vest-mcp-ext/mcp-server/index.js"],
      "env": {
        "VEST_MCP_PORT": "3847",
        "VEST_MCP_TOKEN": "a94f3c81e0b7d2651c4e9f2a8b7d3e10..."
      }
    }
  }
}</pre>
        </section>
      </main>
    </div>
  </body></html>`;
}

// Generate all icons & CWS store assets
for (const size of [16, 32, 48, 128]) {
  renderHtmlToRgbPng(buildIconHtml(size), size, size, path.join(ROOT, `icons/icon-${size}.png`));
}
renderHtmlToRgbPng(buildPromoHtml(), 440, 280, path.join(ROOT, 'store-assets/promo-440x280.png'));
renderHtmlToRgbPng(buildScreenshot1PopupHtml(), 1280, 800, path.join(ROOT, 'store-assets/screenshot-1-popup.png'));
renderHtmlToRgbPng(buildScreenshot2OptionsHtml(), 1280, 800, path.join(ROOT, 'store-assets/screenshot-2-options.png'));
console.log('[assets] All icons & CWS store assets generated successfully.');
