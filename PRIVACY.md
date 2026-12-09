# Privacy Policy — Vest MCP Bridge (Unofficial)

**Last Updated:** December 2026  
**Publisher:** KINFX (Independent Community Developer)  
**Repository:** `https://github.com/Kinfxhk/vest-mcp-ext`

## 1. Zero Telemetry & Zero External Data Collection
**Vest MCP Bridge** is a 100% local-only browser extension.
- We do **not** collect, transmit, sell, or share any personal information, browsing history, account balances, positions, orders, or authentication tokens.
- We operate **no** analytics, tracking pixels, crash reporters, or remote servers.
- All extension settings, granular AI tool permissions, safety caps, and the local 50-entry AI audit log are stored exclusively in `chrome.storage.local` on your device.

## 2. Vest Session Token Handling
- To execute user-permitted read or write MCP tools on `https://next.vestmarkets.com`, the extension observes `Authorization: Bearer` headers sent to `https://api-gateway.hz.vestmarkets.com` strictly inside a private, ephemeral in-memory closure in your active browser tab, communicating with the isolated extension context over a private `MessageChannel` `MessagePort` (zero page-observable `window` events or nonces).
- Public market data (`/v2/ticker/24hr`, `/v2/ticker/latest`, `/v2/depth`, `/v2/klines`) is fetched directly by the extension's MV3 service worker from `https://server-prod.hz.vestmarkets.com`.
- Write confirmation prompts open in an isolated extension-owned popup window (`chrome-extension://`) inaccessible to page scripts.
- Tokens are **never** written to disk, **never** stored in `chrome.storage`, **never** logged in the audit log, and **never** transmitted to any third-party server.
- Local MCP communication occurs exclusively over loopback (`ws://127.0.0.1:<port>`) authenticated by a locally generated 256-bit random `VEST_MCP_TOKEN`.

## 3. Affiliate & Partner Code Disclosure (`KINFX`)
- This free, open-source extension includes an optional, transparently disclosed **KINFX VIP Partner Code Helper** on Vest Markets checkout/signup pages (`https://next.vestmarkets.com`).
- **KINFX** is an affiliate/partner referral code (currently providing 10% OFF Evaluation accounts and 5% OFF Instant accounts; link: `https://next.vestmarkets.com/r/kinfx`). Using the code supports the ongoing development of this free tool at no extra cost to you.
- The helper **never** silently overwrites a promo code you have typed or already entered. By default it only displays a non-intrusive 1-click **"Apply KINFX"** button with 1-click Undo. Auto-filling empty inputs is strictly opt-in (OFF by default) and can be disabled at any time in Settings.

## 4. Contact
For privacy questions or security reports, open an issue on GitHub at `https://github.com/Kinfxhk/vest-mcp-ext`.
