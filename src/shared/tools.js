// Vest MCP Bridge — MCP Tool & Resource Definitions (Pure ES module)

export const TOOL_DEFINITIONS = Object.freeze([
  // ---- READ-ONLY TOOLS (default ON) ----
  {
    name: 'vest_get_workspace',
    category: 'read',
    defaultEnabled: true,
    title: 'Get Workspace State',
    description: 'Read active Vest tab URL, detected symbol, session state, and Anti-Tab-Sleep status.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'vest_get_accounts',
    category: 'read',
    defaultEnabled: true,
    title: 'Get Accounts & Balances',
    description: 'List active Vest accounts with balance, equity, collateral/margin, and realized/unrealized PnL.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'vest_get_positions',
    category: 'read',
    defaultEnabled: true,
    title: 'Get Open Positions',
    description: 'Read open positions across active accounts, optionally filtered by accountId or symbol.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Optional Vest account ID filter.' },
        symbol: { type: 'string', description: 'Optional symbol filter (e.g. BTC-PERP).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'vest_get_open_orders',
    category: 'read',
    defaultEnabled: true,
    title: 'Get Open Orders',
    description: 'Read pending/open limit and trigger orders, optionally filtered by accountId or symbol.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Optional Vest account ID filter.' },
        symbol: { type: 'string', description: 'Optional symbol filter.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'vest_get_trade_history',
    category: 'read',
    defaultEnabled: true,
    title: 'Get Trade & Fill History',
    description: 'Read recent executed trades/fills history for an account.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Optional Vest account ID.' },
        symbol: { type: 'string', description: 'Optional symbol filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50, description: 'Max records to return.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'vest_get_tickers',
    category: 'read',
    defaultEnabled: true,
    title: 'Get Market Tickers',
    description: 'Read 24h market tickers, mark prices, and volume for all symbols or a specific symbol.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Optional symbol filter (e.g. BTC-PERP).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'vest_get_orderbook',
    category: 'read',
    defaultEnabled: true,
    title: 'Get Orderbook Depth',
    description: 'Read live orderbook bids and asks for a symbol.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Market symbol (e.g. BTC-PERP).' },
        limit: { type: 'integer', minimum: 5, maximum: 100, default: 20, description: 'Depth levels per side.' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
  },
  {
    name: 'vest_get_klines',
    category: 'read',
    defaultEnabled: true,
    title: 'Get K-line Candles',
    description: 'Read OHLCV candlestick history for a symbol and timeframe.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Market symbol (e.g. BTC-PERP).' },
        interval: { type: 'string', default: '15m', description: 'Candle interval (1m, 5m, 15m, 1h, 4h, 1d).' },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100, description: 'Number of candles.' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
  },
  {
    name: 'vest_get_funding_rates',
    category: 'read',
    defaultEnabled: true,
    title: 'Get Funding Rates',
    description: 'Read current and predicted funding rates across Vest perpetual markets.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Optional symbol filter.' },
      },
      additionalProperties: false,
    },
  },

  // ---- WRITE / EXECUTION TOOLS (default OFF — explicit opt-in) ----
  {
    name: 'vest_place_order',
    category: 'write',
    defaultEnabled: false,
    title: 'Place Order',
    description: 'Open a market or limit order on Vest. Enforces max USD notional, max leverage, kill switch, and optional extension confirmation window.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Target Vest account ID (optional; defaults to active account).' },
        symbol: { type: 'string', description: 'Market symbol (e.g. BTC-PERP).' },
        side: { type: 'string', enum: ['long', 'short', 'buy', 'sell'], description: 'Order side.' },
        qty: { type: 'number', exclusiveMinimum: 0, description: 'Order quantity in base asset.' },
        orderType: { type: 'string', enum: ['market', 'limit'], default: 'market' },
        price: { type: 'number', exclusiveMinimum: 0, description: 'Limit price (required for limit orders).' },
        leverage: { type: 'number', exclusiveMinimum: 0, description: 'Optional leverage override (capped by safety guardrail).' },
        notionalUsd: { type: 'number', exclusiveMinimum: 0, description: 'Optional estimate. Caps use quantity times the limit or live price.' },
        timeInForce: { type: 'string', enum: ['IOC', 'FOK', 'GTC'], description: 'Time in force.' },
      },
      required: ['symbol', 'side', 'qty'],
      additionalProperties: false,
    },
  },
  {
    name: 'vest_cancel_order',
    category: 'write',
    defaultEnabled: false,
    title: 'Cancel Order',
    description: 'Cancel an open pending order by orderId.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Target Vest account ID.' },
        orderId: { type: 'string', description: 'Order ID to cancel.' },
        symbol: { type: 'string', description: 'Optional symbol.' },
      },
      required: ['orderId'],
      additionalProperties: false,
    },
  },
  {
    name: 'vest_close_position',
    category: 'write',
    defaultEnabled: false,
    title: 'Close or Reduce Position',
    description: 'Close an entire open position or reduce it by a partial quantity.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Target Vest account ID.' },
        positionId: { type: 'string', description: 'Open position ID (required).' },
        symbol: { type: 'string', description: 'Optional market symbol.' },
        qty: { type: 'number', exclusiveMinimum: 0, description: 'Optional partial reduce quantity. Omit to close 100%.' },
        orderType: { type: 'string', enum: ['market', 'limit'], default: 'market' },
        price: { type: 'number', exclusiveMinimum: 0, description: 'Optional limit price.' },
      },
      required: ['positionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'vest_set_tp_sl',
    category: 'write',
    defaultEnabled: false,
    title: 'Set / Modify TP, SL or Auto-BE',
    description: 'Create or update Stop-Loss, Take-Profit, or move Stop-Loss to breakeven (autoBreakeven) on an open position.',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'Target Vest account ID.' },
        positionId: { type: 'string', description: 'Open position ID.' },
        stopLossId: { type: 'string', description: 'Existing stopLossId when updating an existing stop.' },
        stopPrice: { type: 'number', exclusiveMinimum: 0, description: 'Stop-Loss trigger price.' },
        takeProfitPrice: { type: 'number', exclusiveMinimum: 0, description: 'Optional Take-Profit trigger price.' },
        autoBreakeven: { type: 'boolean', description: 'If true, moves Stop-Loss to position entry price.' },
        executionType: { type: 'string', enum: ['market', 'limit'], default: 'market' },
      },
      required: ['positionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'vest_switch_workspace',
    category: 'write',
    defaultEnabled: false,
    title: 'Switch Symbol Workspace',
    description: 'Navigate the active Vest tab to a target symbol route (e.g. BTC-PERP). Programmatic UI account switching is not supported.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Target symbol to open (e.g. BTC-PERP, ETH-PERP).' },
        accountId: { type: 'string', description: 'Unsupported for UI switching; pass accountId to individual tools instead.' },
      },
      additionalProperties: false,
    },
  },
]);

export const TOOL_BY_NAME = Object.freeze(
  Object.fromEntries(TOOL_DEFINITIONS.map((tool) => [tool.name, tool])),
);

export const READ_TOOLS = Object.freeze(
  TOOL_DEFINITIONS.filter((t) => t.category === 'read'),
);

export const WRITE_TOOLS = Object.freeze(
  TOOL_DEFINITIONS.filter((t) => t.category === 'write'),
);

export const RESOURCE_DEFINITIONS = Object.freeze([
  {
    uri: 'vest://workspace',
    name: 'Vest Active Workspace',
    description: 'Active Vest tab URL, detected symbol, session status, and Keep-Awake state.',
    mimeType: 'application/json',
  },
  {
    uri: 'vest://accounts',
    name: 'Vest Accounts Snapshot',
    description: 'Active Vest accounts with balances, equity, and PnL.',
    mimeType: 'application/json',
  },
  {
    uri: 'vest://positions',
    name: 'Vest Open Positions',
    description: 'All currently open positions across active Vest accounts.',
    mimeType: 'application/json',
  },
  {
    uri: 'vest://orders',
    name: 'Vest Open Orders',
    description: 'Pending open orders across active Vest accounts.',
    mimeType: 'application/json',
  },
  {
    uri: 'vest://audit-log',
    name: 'AI Tool Audit Log',
    description: 'Recent AI MCP tool call history (local only, redacted).',
    mimeType: 'application/json',
  },
]);
