# Vest MCP Bridge (Unofficial)

Standalone, Chrome Web Store-ready Manifest V3 extension + zero-dependency local MCP server giving AI agents (Claude Desktop, Cursor, Hermes Agent, WebMCP) granular, guardrail-protected access to **Vest Markets** (`https://next.vestmarkets.com`), plus **Anti-Tab-Sleep** and an optional, CWS-compliant **KINFX** partner code helper.

## Highlights
- **Zero Page Bloat**: No floating trading panels injected into Vest Markets. All controls live cleanly in the Extension Popup & Settings page.
- **Full MCP JSON-RPC 2.0**: Supports `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read` over both **Local MCP stdio/WebSocket** (`mcp-server/index.js`) and **WebMCP** (`navigator.modelContext` / `window.__VEST_MCP__`).
- **14 Granular Tools + 5 Resources**:
  - **Read-only (9 tools, default ON)**: `vest_get_workspace`, `vest_get_accounts`, `vest_get_positions`, `vest_get_open_orders`, `vest_get_trade_history`, `vest_get_tickers`, `vest_get_orderbook`, `vest_get_klines`, `vest_get_funding_rates`.
  - **Write / Execution (5 tools, default OFF)**: `vest_place_order`, `vest_cancel_order`, `vest_close_position`, `vest_set_tp_sl`, `vest_switch_workspace`.
  - **Resources**: `vest://workspace`, `vest://accounts`, `vest://positions`, `vest://orders`, `vest://audit-log`.
- **Safety Guardrails**: Max order USD notional cap, max leverage cap, native in-page `<dialog>` confirmation modal, local 50-entry redacted audit log, and 1-click **Emergency Kill Switch**.
- **Anti-Tab-Sleep**: Combines `chrome.tabs.update(id, { autoDiscardable: false })`, MV3 alarm sweep, Screen Wake Lock, and lightweight Web Lock.
- **Transparent Partner Code Helper (`KINFX`)**: Affiliate-disclosed 1-click `Apply KINFX (10% Eval / 5% Instant)` pill on checkout pages (`https://next.vestmarkets.com/r/kinfx`). Never overwrites a non-empty user-typed code.

## Quick Start

Packaging uses the system `zip` and `unzip` commands (Info-ZIP). macOS includes both. On Debian/Ubuntu: `sudo apt-get install zip unzip`.

1. Build the unpacked folder & CWS ZIP:
   ```bash
   npm run assets
   npm run build
   ```
2. Load `dist/vest-mcp-ext-unpacked/` via `chrome://extensions` (Enable Developer Mode → **Load unpacked**).
3. Open **Extension Settings → MCP Setup**, copy your generated `VEST_MCP_TOKEN` and paste the ready-made config snippet into Claude Desktop, Cursor, or Hermes (`~/.hermes/config.yaml`).
4. Open `https://next.vestmarkets.com` and log in. The extension connects automatically to `ws://127.0.0.1:3847` when your MCP client starts `mcp-server/index.js`.

## Development & Tests

`npm test` builds the Chrome Web Store package, then runs the suite. The zip check lists that real archive and requires `manifest.json` at the archive root. `zip` and `unzip` must be on `PATH` (see Quick Start).

```bash
npm test
```

`npm run build` alone writes `dist/vest-mcp-ext-unpacked/` and `dist/vest-mcp-ext-cws.zip`.

## Privacy & License
100% local-only, zero telemetry. See [`PRIVACY.md`](PRIVACY.md).
