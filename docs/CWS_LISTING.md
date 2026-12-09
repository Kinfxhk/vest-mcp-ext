# Chrome Web Store Listing & Compliance Package — Vest MCP Bridge

## Manifest Pre-Flight
- **Name (EN, 50 chars <= 75):** `Vest MCP Bridge — AI & Tab Keep-Awake (Unofficial)`
- **Name (zh_TW, 29 chars <= 75):** `Vest MCP Bridge — AI 橋接與防休眠（非官方）`
- **Description (EN, 121 chars <= 132):** `Unofficial MCP bridge & anti-tab-sleep for Vest Markets. Granular AI permissions, safety caps, and optional KINFX helper.`
- **Description (zh_TW, 55 chars <= 132):** `非官方 Vest Markets MCP 橋接與防分頁休眠工具。支援細緻 AI 權限開關、安全限額及可選 KINFX 優惠碼助手。`
- **Minimum Chrome Version:** `116` (MV3 Service Worker native WebSocket)
- **Remote Code:** No, I am not using remote code (100% bundled MV3 ES modules).
- **EEA Trader Status:** Non-trader (free, open-source community extension).

## Single Purpose Statement
Provide a local Model Context Protocol (MCP) bridge and anti-tab-sleep utility for Vest Markets (`next.vestmarkets.com`), allowing users to connect local AI assistants (Claude Desktop, Cursor, Hermes) with granular read/write permissions and safety guardrails while keeping their active Vest tab awake.

## Permission Justifications
| Permission | Justification |
|---|---|
| `storage` | Stores user preferences, per-tool AI permission toggles, safety caps (max notional USD, max leverage, kill switch), locally generated `VEST_MCP_TOKEN`, and a 50-entry local AI audit log. |
| `alarms` | Runs lightweight 1-minute periodic heartbeats in the MV3 service worker to maintain `autoDiscardable: false` on open Vest Markets tabs (when Anti-Tab-Sleep is enabled) and keep the local loopback MCP WebSocket resilient across service-worker idle cycles. |
| `host_permissions: https://next.vestmarkets.com/*` | Injects the 100% passive auth-header observer (one-way session header handoff with zero command/write listeners in page context), Anti-Tab-Sleep Wake Lock controller, and optional KINFX checkout pill strictly on Vest Markets, and manages `autoDiscardable: false` / symbol navigation on Vest tabs. |
| `host_permissions: https://api-gateway.hz.vestmarkets.com/*` | Allows the isolated MV3 service worker to execute user-permitted authenticated Vest v3 read/write API calls directly after enforcing permissions, guardrails, kill switch, and extension-owned confirmation popups. |
| `host_permissions: https://server-prod.hz.vestmarkets.com/*` | Allows the isolated MV3 service worker to fetch public Vest `/v2/*` market data (tickers, orderbook depth, K-line candles, funding rates) directly without touching the page DOM. |

## Store Listing Description (English)
**Vest MCP Bridge (Unofficial)** is a lightweight, privacy-first Chrome extension and companion local MCP server that connects AI agents (Claude Desktop, Cursor, Hermes Agent) to your active Vest Markets session — without injecting bloated trading panels into the page.

### Key Features
- **Isolated Local MCP Bridge**: Runs all MCP JSON-RPC 2.0 (`tools/list`, `tools/call`, `resources/list`, `resources/read`) and Vest API execution directly inside the MV3 service worker over an authenticated localhost WebSocket (`127.0.0.1` + 256-bit `VEST_MCP_TOKEN` + strict `chrome-extension://` Origin verification), with 1-click copyable configs for Claude Desktop, Cursor, and Hermes.
- **Granular AI Permissions**:
  - **9 Read-Only Tools (Default ON)**: Workspace state, accounts/balances, open positions, open orders, trade history, 24h tickers, orderbook depth, K-line candles, and funding rates.
  - **5 Write / Execution Tools (Default OFF — Explicit Opt-In)**: Place order, cancel order, close/reduce position, set/modify TP/SL or Auto-BE, and switch symbol/workspace.
- **Execution Safety Guardrails**: Configurable max order USD notional cap, max leverage cap, isolated extension-owned confirmation popup window before any write action, local 50-entry audit log, and an instant **1-click Emergency Kill Switch**.
- **Anti-Tab-Sleep**: Keeps your Vest Markets tab from being discarded or throttled by Chrome (`autoDiscardable: false` + Screen Wake Lock + lightweight Web Lock, zero audio, minimal CPU).
- **KINFX Partner Code Helper (Affiliate Disclosure)**: Transparent 1-click helper pill (`promoHelper.enabled`, default ON on checkout pages and toggleable OFF anytime in Settings) for Vest partner code `KINFX` (10% OFF Eval / 5% OFF Instant). Auto-filling empty inputs (`autoFillEmpty`) is strictly opt-in (OFF by default) and the helper never overwrites a non-empty promo input.

*Disclaimer: Unofficial independent community tool. Not affiliated with or endorsed by Vest Markets.*

## Store Listing Description (繁體中文 — 香港書面語)
**Vest MCP Bridge（非官方）** 是一款輕量級、以私隱為先的 Chrome 擴充功能及本機 MCP 伺服器，讓 AI 代理（Claude Desktop、Cursor、Hermes Agent）安全連接至您的 Vest Markets 交易帳戶，且絕不在交易頁面注入臃腫浮動面板。

### 核心功能
- **隔離式本機 MCP 橋接**：所有 MCP JSON-RPC 2.0 協議處理及 Vest API 請求均於獨立的 MV3 Service Worker 內執行，透過本機驗證 WebSocket（`127.0.0.1`、256 位元隨機 `VEST_MCP_TOKEN` 及嚴格 `chrome-extension://` Origin 驗證）連線，內置 Claude Desktop、Cursor 及 Hermes 一鍵複製設定檔。
- **細緻 AI 工具權限控制**：
  - **9 項唯讀工具（預設開啟）**：工作區狀態、帳戶餘額與淨值、持倉、掛單、成交紀錄、24 小時行情、深度盤口、K 線及資金費率。
  - **5 項寫入／執行工具（預設關閉，須手動啟用）**：下單、撤單、平倉／減倉、設定止盈止蝕／自動保本（Auto-BE）、切換品種。
- **交易安全護欄**：支援單筆最高名義金額（美元）上限、最高槓桿上限、執行前由擴充功能獨立開啟的確認視窗（頁面腳本無法存取）、本機 50 筆審計紀錄，以及一鍵**緊急停止開關（Kill Switch）**。
- **防分頁休眠**：防止 Chrome 在背景回收或節流 Vest 分頁（結合 `autoDiscardable: false`、Screen Wake Lock 及輕量 Web Lock，無音訊、極低 CPU 耗用）。
- **KINFX 合作夥伴優惠碼助手（聯盟披露）**：於結帳頁面顯示透明披露的 KINFX 優惠碼一鍵套用按鈕（預設開啟，隨時可於設定關閉；考核 9 折／即時資金 95 折）。空白欄位自動填入（`autoFillEmpty`）預設關閉且須手動啟用，絕不覆寫非空白欄位。

*免責聲明：本工具為非官方獨立社群開發項目，與 Vest Markets 無隸屬或官方合作關係。*
