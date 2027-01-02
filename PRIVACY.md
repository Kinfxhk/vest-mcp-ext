# Privacy Policy — Vest MCP Bridge (Unofficial)

**Last Updated:** December 2026  
**Publisher:** KINFX (Independent Community Developer)  
**Repository:** `https://github.com/Kinfxhk/vest-mcp-ext`

## 1. Zero Telemetry & Zero External Data Collection
**Vest MCP Bridge** is a 100% local-only browser extension.
- We do **not** collect, transmit, sell, or share any personal information, browsing history, account balances, positions, orders, or authentication tokens.
- We operate **no** analytics, tracking pixels, crash reporters, or remote servers.
- All extension settings, granular AI tool permissions, safety caps, and the local 50-entry AI audit log are stored exclusively in `chrome.storage.local` on your device.

## 2. Vest Session Token Handling & Isolated Execution
- To execute user-permitted read or write MCP tools on `https://next.vestmarkets.com`, a 100% passive MAIN-world observer watches `Authorization: Bearer` headers on real requests sent by the Vest web app to `https://api-gateway.hz.vestmarkets.com` and performs a one-way passive session header handoff to the isolated extension context (zero command or write listeners exist in page context).
- The isolated content script forwards observed session headers strictly to the extension's MV3 service worker (`src/background/service-worker.js`), which caches them **in ephemeral RAM only** — never written to disk, never stored in `chrome.storage`, never logged in the audit log, and never transmitted to any third-party server.
- All Vest API requests — authenticated v3 account/order requests and public ticker, funding and candle requests (`https://api-gateway.hz.vestmarkets.com`), plus public orderbook snapshots (`wss://ws.hz.vestmarkets.com`) — are executed directly by the isolated MV3 service worker after enforcing user permissions, kill switch, notional/leverage caps, and write confirmation.
- Write confirmation prompts open in an isolated extension-owned popup window (`chrome-extension://`) inaccessible to page scripts.
- Local MCP communication runs from the MV3 service worker exclusively over loopback (`ws://127.0.0.1:<port>`) authenticated by a locally generated 256-bit random `VEST_MCP_TOKEN` and strict `chrome-extension://` Origin validation.

## 3. Affiliate & Partner Code Disclosure (`KINFX`)
- This free, open-source extension includes an optional, transparently disclosed **KINFX VIP Partner Code Helper** on Vest Markets checkout/signup pages (`https://next.vestmarkets.com`).
- **KINFX** is an affiliate/partner referral code (currently providing 10% OFF Evaluation accounts and 5% OFF Instant accounts; link: `https://next.vestmarkets.com/r/kinfx`). Using the code supports the ongoing development of this free tool at no extra cost to you.
- When enabled (default ON, toggleable OFF anytime in Settings), the helper displays a non-intrusive 1-click **"Apply KINFX"** pill with 1-click Undo on checkout pages and **never** silently overwrites a promo code you have typed or already entered. Auto-filling empty inputs (`autoFillEmpty`) is strictly opt-in (OFF by default).

## 4. Contact
For privacy questions or security reports, open an issue on GitHub at `https://github.com/Kinfxhk/vest-mcp-ext`.
