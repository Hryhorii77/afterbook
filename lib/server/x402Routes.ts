// What each paid x402 route takes and returns (2026-12-02, from agents' feedback: the call format was only in the 402
// answer). Plain data, apart from x402Discovery.ts so /AGENTS.md's generator (scripts/generate-agents-md.mts, plain
// Node) can print the same parameters, examples and limits the Bazaar listing sends: one list, so the two can't drift.
// Every limit here is the route's own check; tests/x402Routes.test.ts holds each example to its schema and runs the plan's
// and basket's through the routes' own parsers.
import { SECTORS, THEMES } from '../stocks/sectors';
import type { SessionState } from '../market/marketClock';
import { GAP_ALERT_DEFAULT_BP, GAP_ALERT_LEVELS } from '../market/gapAlertLevels';
import { AUTO_PICK_HOLD, BRIEF_DEFAULTS, BRIEF_LIMITS, PLAN_DEFAULTS, PLAN_LIMITS } from '../agent/limits';

export interface ParamSchema {
  type: 'string' | 'number' | 'integer';
  description?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  pattern?: string;
}

export interface RouteDiscovery {
  tags: string[];
  /** The example call's query parameters (every route is a GET). */
  input: Record<string, string | number>;
  properties: Record<string, ParamSchema>;
  required: string[];
  output: unknown;
}

const SYMBOL: ParamSchema = { type: 'string', description: 'A tracked stock’s onchain symbol, ending in c: NVDAc, AAPLc (the table of tracked stocks lists them all)' };
const WALLET: ParamSchema = { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'A wallet address (0x followed by 40 hex characters)' };

/** The stocks' fixed themes, as the basket takes them ("Any" = no theme). */
export const BASKET_THEMES = ['Any', ...THEMES] as const;

/** history's session filter (2026-12-03, agents' feedback: closed-market gaps read as noise). */
export const HISTORY_SESSIONS = ['all', 'open', 'extended', 'closed'] as const;
export type HistorySession = (typeof HISTORY_SESSIONS)[number];

/** Whether a sample taken in `state` is kept by history's `session` filter. */
export function keepsSession(filter: HistorySession, state: SessionState): boolean {
  if (filter === 'all') return true;
  if (filter === 'open') return state === 'open';
  if (filter === 'extended') return state === 'open' || state === 'pre-market' || state === 'after-hours';
  return state.startsWith('closed');
}

export interface SessionGroupSummary {
  samples: number;
  medianAbsGapBp: number | null;
  p90AbsGapBp: number | null;
  /** Of these, samples taken while the pool held under $250k (its price may be stale). */
  thinPoolSamples: number;
}

/** history's per-session summary (owner, 2026-12-03): gap sizes in regular hours, pre-market and after-hours, and while
 *  the market is shut, so a caller sees at once that the wide gaps are the closed hours without filtering. Over the
 *  samples the answer returns; a group with none is left out. */
export function sessionSummary(samples: { basisBp: number; session: SessionState; thinPool: boolean | null }[]): Partial<Record<'open' | 'extendedHours' | 'closed', SessionGroupSummary>> {
  const groups: Record<'open' | 'extendedHours' | 'closed', typeof samples> = { open: [], extendedHours: [], closed: [] };
  for (const s of samples) groups[s.session === 'open' ? 'open' : s.session.startsWith('closed') ? 'closed' : 'extendedHours'].push(s);
  const out: Partial<Record<keyof typeof groups, SessionGroupSummary>> = {};
  const at = (sorted: number[], q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 10) / 10;
  for (const [k, g] of Object.entries(groups) as [keyof typeof groups, typeof samples][]) {
    if (!g.length) continue;
    const abs = g.map((s) => Math.abs(s.basisBp)).sort((a, b) => a - b);
    out[k] = { samples: g.length, medianAbsGapBp: at(abs, 0.5), p90AbsGapBp: at(abs, 0.9), thinPoolSamples: g.filter((s) => s.thinPool === true).length };
  }
  return out;
}

const LIMITS: Record<string, ParamSchema> = {
  maxPremiumBp: { type: 'number', minimum: 0, maximum: PLAN_LIMITS.maxPremiumBp, description: `Most the token may trade above the real stock, in bp (default ${PLAN_DEFAULTS.maxPremiumBp})` },
  maxCostBp: { type: 'number', minimum: 1, maximum: PLAN_LIMITS.maxCostBp, description: `Most a fill may cost, price impact plus pool fee, in bp (default ${PLAN_DEFAULTS.maxCostBp})` },
  earningsDays: { type: 'integer', minimum: 0, maximum: PLAN_LIMITS.maxEarningsDays, description: `Wait if the company reports within this many days (default ${PLAN_DEFAULTS.earningsDays}; 0 ignores earnings)` },
};

/** Each paid route's parameters, example and answer, keyed by its path under /api/v1/x402/, in PAID's order
 *  (lib/agent/agentDirectory.ts). */
export const X402_DISCOVERY = {
  'open-gaps': {
    tags: ['market-data', 'history', 'gaps', 'weekend'],
    input: { symbol: 'NVDAc' },
    properties: { symbol: { ...SYMBOL, description: `${SYMBOL.description}. Leave out for every stock's summary` } },
    required: [],
    output: {
      since: 1795000000000,
      computedAt: 1797598800000,
      session: { state: 'closed-weekend', nextOpen: '2026-12-21T14:30:00.000Z' },
      note: 'Past behaviour over the last 30 days …',
      symbol: 'NVDAc',
      now: { gapBp: 142.3, against: 'after-hours', stale: false, thinPool: false, source: 'yahoo', asOf: 1764030600000, overnight: null },
      noPriceReason: null,
      summary: {
        all: { opens: 21, calls: 20, sameDirectionPct: 75, medianFollowedPct30: 170.4, medianAbsCallBp: 162.4, medianAbsGapAt30Bp: 5.7 },
        weekend: { opens: 4, calls: 4, sameDirectionPct: 75, medianFollowedPct30: 214.3, medianAbsCallBp: 89.1, medianAbsGapAt30Bp: 5.3 },
      },
      opens: [{ date: '2026-12-16', after: 'overnight', call: { ts: 1797411347850, gapBp: 183.1, thinPool: false }, stockMove30Bp: 177.8, stockMove90Bp: 24.2, followedPct30: 97.1, gapAt30Bp: 4.8, gapAt90Bp: 11 }],
    },
  },
  'lp-range': {
    tags: ['liquidity', 'lp', 'volatility'],
    input: { symbol: 'NVDAc', holdingDays: 7 },
    properties: {
      symbol: SYMBOL,
      holdingDays: { type: 'number', exclusiveMinimum: 0, maximum: 365, description: 'How long the position is held (default 7)' },
      targetProbabilityPct: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 100, description: 'Chance the price stays in range, in percent (default 70)' },
    },
    required: ['symbol'],
    output: { symbol: 'NVDAc', currentPriceUsd: 153.4, holdingDays: 7, targetProbabilityPct: 70, earningsStatus: 'none-found', earningsCheckedOn: '2026-12-21', earningsAdjustmentApplied: false, earningsNote: 'No announced date found for NVDA\'s next earnings report …', recommendedRange: { lowUsd: 141.2, highUsd: 166.1, tickLower: -1000, tickUpper: 1000 } },
  },
  'liquidation-capacity': {
    tags: ['lending', 'liquidation', 'risk'],
    input: { symbol: 'NVDAc' },
    properties: {
      symbol: SYMBOL,
      collateralShares: { type: 'number', exclusiveMinimum: 0, description: 'A position to check: shares held as collateral (pass with borrowUsd, or neither)' },
      borrowUsd: { type: 'number', exclusiveMinimum: 0, description: 'The position’s USDC debt (pass with collateralShares, or neither)' },
      marketId: { type: 'string', description: 'One market from the answer’s markets list, e.g. aave:3 (default: every market for the stock)' },
    },
    required: ['symbol'],
    output: { symbol: 'NVDAc', aeroMidUsd: 153.4, sellCurve: [{ usd: 10000, discountBp: 12 }], markets: [{ venue: 'aave', marketId: 'aave:3' }], position: null },
  },
  'gap-alerts': {
    tags: ['market-data', 'alerts', 'gaps', 'weekend'],
    input: { minBp: '150' },
    properties: {
      symbols: { type: 'string', description: `Comma-separated tracked stocks, up to 10 (default: every stock; one whose pool is still settling, ${Object.keys(AUTO_PICK_HOLD).join(', ') || 'none'} today, only when named)` },
      minBp: { type: 'string', enum: GAP_ALERT_LEVELS.map(String), description: `The gap level, in bp: alerts for each time a gap passed it (default ${GAP_ALERT_DEFAULT_BP})` },
      since: { type: 'integer', description: 'Only alerts after this time, in epoch milliseconds: pass back nextSince from the last answer (default 24 hours ago, earliest 7 days ago)' },
    },
    required: [],
    output: {
      session: { state: 'closed-weekend', nextOpen: '2026-12-21T14:30:00.000Z' },
      minBp: 150,
      since: 1797620000000,
      nextSince: 1797706400000,
      notChecked: { NIOc: [{ from: 1797627600000, to: 1797631200000 }] },
      note: 'Each alert is one time a stock’s gap on Base passed the level …',
      alerts: [{ ts: 1797699900000, symbol: 'NVDAc', levelBp: 150, gapBp: 162.4, widestBp: 187.2, refUsd: 141.4, refAt: 1797641940000, depthUsd: 4340000, after: 'weekend' }],
      stocks: { NVDAc: { now: { gapBp: 141.8, against: 'after-hours', stale: false, thinPool: false }, noPriceReason: null, sinceShut: { refUsd: 141.4, refAt: 1797641940000, stockBp: null, tokenBp: 141.8 }, past: { weekend: { opens: 4, calls: 4, sameDirectionPct: 75, medianFollowedPct30: 214.3, medianAbsCallBp: 89.1, medianAbsGapAt30Bp: 5.3 } } } },
    },
  },
  plan: {
    tags: ['trading', 'agents', 'plan'],
    input: { symbols: 'NVDAc,AAPLc', budgetUsd: 100 },
    properties: {
      symbols: { type: 'string', description: `Comma-separated tracked stocks, up to ${PLAN_LIMITS.maxSymbols}; left out = the ${PLAN_LIMITS.anyCount} deepest pools` },
      budgetUsd: { type: 'number', minimum: PLAN_LIMITS.minBudgetUsd, maximum: PLAN_LIMITS.maxBudgetUsd, description: `USDC to plan for, at least $${PLAN_LIMITS.minLegUsd} per stock (with no symbols, per each of the ${PLAN_LIMITS.anyCount} deepest pools)` },
      ...LIMITS,
    },
    required: ['budgetUsd'],
    output: {
      plan: { legs: [{ symbol: 'NVDAc', verdict: 'buy' as const, usd: 50, costBp: 3.4, gapBp: -80, gapAgainst: 'close', night: { source: 'chainlink' as const, priceUsd: 152.9, asOf: 1797670000000, gapBp: -21.4, overnight: true } }], budgetUsd: 100, plannedUsd: 50 },
      estCostUsd: 0.02,
      explanation: '…',
      pastGaps: {
        computedAt: 1797685200000,
        stocks: { NVDAc: { allOpens: { opens: 20, calls: 17, sameDirectionPct: 70.6, medianFollowedPct30: 96.4, medianAbsCallBp: 141.2, medianAbsGapAt30Bp: 5.1 }, similar: { fromBp: -160, toBp: -40, opens: 4, movedSameWay: 3, medianStockMove30Bp: -92.5 } } },
      },
      planUrl: 'https://afterbook.app/plan/AbCdEfGhIjKlMnOp',
    },
  },
  basket: {
    tags: ['trading', 'agents', 'basket'],
    input: { theme: 'AI chips', budgetUsd: 200 },
    properties: {
      theme: { type: 'string', enum: [...BASKET_THEMES], description: 'One of Afterbook’s fixed themes (default Any)' },
      exclude: { type: 'string', description: `Comma-separated GICS sectors to leave out, from: ${SECTORS.join(', ')}` },
      minStocks: { type: 'integer', minimum: BRIEF_LIMITS.minStocks, maximum: BRIEF_LIMITS.maxStocks, description: `Spread over at least this many stocks (default ${BRIEF_DEFAULTS.minStocks})` },
      budgetUsd: { type: 'number', minimum: PLAN_LIMITS.minBudgetUsd, maximum: BRIEF_LIMITS.maxBudgetUsd, description: 'USDC for the basket (one basket buy)' },
      cashPct: { type: 'number', minimum: 0, maximum: BRIEF_LIMITS.maxCashPct, description: `Percent of the budget to keep as cash (default ${BRIEF_DEFAULTS.cashPct})` },
      ...LIMITS,
    },
    required: ['budgetUsd'],
    output: {
      brief: { basket: [{ symbol: 'NVDAc', weightPct: 50 }, { symbol: 'MSFTc', weightPct: 50 }], investedUsd: 200, cashUsd: 0 },
      estCostUsd: 0.08,
      explanation: '…',
      buyUrl: 'https://afterbook.app/plan/AbCdEfGhIjKlMnOp',
    },
  },
  'loan-health': {
    tags: ['lending', 'aave', 'morpho', 'risk'],
    input: { wallet: '0xa4d5947Eb727A052bae69C593FfC84247EC9864E' },
    properties: { wallet: WALLET, threshold: { type: 'number', minimum: 1.01, maximum: 3, description: 'Health to flag loans under (default 1.2)' } },
    required: ['wallet'],
    output: { loans: [{ venue: 'aave', healthFactor: 1.62, healthAtAero: 1.66, healthIfNextOpenAtBase: 1.66, belowThreshold: false, actions: { repayUrl: 'https://afterbook.app/borrow?rescue=repay&fall=0&target=1.3#borrow-here' } }] },
  },
  history: {
    tags: ['market-data', 'history'],
    input: { symbol: 'NVDAc' },
    properties: {
      symbol: SYMBOL,
      since: { type: 'integer', description: 'Start, in epoch milliseconds (default and earliest: 30 days ago)' },
      session: { type: 'string', enum: [...HISTORY_SESSIONS], description: 'Which samples: all (default), open (regular US hours only, when the gap is against a live price), extended (open plus pre-market and after-hours) or closed (nights, weekends and holidays, against the last price)' },
    },
    required: ['symbol'],
    output: {
      symbol: 'NVDAc',
      since: 1761400000000,
      sessionFilter: 'all',
      sessionSummary: { open: { samples: 1950, medianAbsGapBp: 6.1, p90AbsGapBp: 19.4, thinPoolSamples: 0 }, closed: { samples: 5200, medianAbsGapBp: 48.2, p90AbsGapBp: 160.3, thinPoolSamples: 0 } },
      basisHistory: [{ ts: 1764000000000, basisBp: 4.4, depthUsd: 1790160, session: 'open' as const, thinPool: false }],
      tickDistribution: { currentTick: 50210, currentPriceUsd: 153.4, buckets: [] },
      noPriceReason: null,
    },
  },
  tape: {
    tags: ['market-data', 'prices'],
    input: {},
    properties: {},
    required: [],
    output: { session: { state: 'open', label: 'Cash market open', nyTime: '14:25' }, asOf: 1764012300000, rows: [{ symbol: 'NVDAc', cashUsd: 153.4, midUsd: 153.37, basisBp: -2.2, depthUsd: 1790160, thinPool: false, noPriceReason: null, cashSource: 'yahoo' as const, cashPriceType: 'regular' as const, cashAsOf: 1764012290000, cashCheck: { source: 'chainlink' as const, usd: 153.21, asOf: 1764011400000, differs: false }, overnight: null }] },
  },
  quote: {
    tags: ['market-data', 'quote'],
    input: { symbol: 'NVDAc', usdcIn: 1000 },
    properties: { symbol: SYMBOL, usdcIn: { type: 'number', exclusiveMinimum: 0, maximum: 10_000_000, description: 'USDC to spend: a buy quote (for a sell, use execute-link with direction=sell)' } },
    required: ['symbol', 'usdcIn'],
    output: { symbol: 'NVDAc', usdcIn: 1000, sharesOut: 6.51, midPriceUsd: 153.4, execPriceUsd: 153.6, impactBp: 1.2, feeBp: 5, largeTradeCaveat: false, curve: [] },
  },
  'execute-link': {
    tags: ['trading', 'links'],
    input: { symbol: 'NVDAc', usdcIn: 100 },
    // usdcIn is required: the route refuses a request without it (review, 2026-11-25).
    properties: {
      symbol: SYMBOL,
      usdcIn: { type: 'number', exclusiveMinimum: 0, maximum: 10_000_000, description: 'A buy: USDC to spend. A sell: about how many dollars of the stock to sell, at the pool’s price' },
      direction: { type: 'string', enum: ['buy', 'sell'], description: 'buy (default) or sell. A sell answers sharesIn and usdcOut, and its link has no amount filled in' },
    },
    required: ['symbol', 'usdcIn'],
    output: { symbol: 'NVDAc', direction: 'buy', usdcIn: 100, sharesOut: 0.65, execPriceUsd: 153.5, impactBp: 0.4, largeTradeCaveat: false, swapUrl: 'https://afterbook.app/NVDAc?side=buy&usdc=100#execute' },
  },
  trade: {
    tags: ['trading', 'swap', 'agents'],
    input: { symbol: 'NVDAc', side: 'buy', usdcIn: 100, notUsPerson: 'true' },
    properties: {
      symbol: SYMBOL,
      side: { type: 'string', enum: ['buy', 'sell'], description: 'buy: USDC for the stock token; sell: the stock token for USDC' },
      usdcIn: { type: 'number', minimum: PLAN_LIMITS.agentTradeMinUsd, maximum: 25_000, description: `A buy: USDC to spend (the plan's checks may size it down to stay inside maxCostBp)` },
      tokensIn: { type: 'string', pattern: '^[0-9]{1,12}(\\.[0-9]{1,8})?$', description: 'A sell: how many stock tokens to sell, e.g. 0.5 (at most 8 decimals, the tokens’ own)' },
      slippageBps: { type: 'integer', minimum: 10, maximum: 100, description: 'The most the fill may come in under the quote, in bp (default 50)' },
      notUsPerson: { type: 'string', enum: ['true'], description: 'Required: the agent’s operator declares the paying wallet’s owner is not a US person and not in a sanctioned country or region, or anywhere local law prohibits tokenized stocks' },
      ...LIMITS,
    },
    required: ['symbol', 'side', 'notUsPerson'],
    output: {
      symbol: 'NVDAc',
      side: 'buy',
      account: '0x00000000000000000000000000000000000000a1',
      plan: { verdict: 'buy', usd: 100, costBp: 5.2, gapBp: 3.1, gapAgainst: 'price', night: null },
      quote: { amountIn: '100000000', amountOut: '650000000000000000', amountInUsd: 100, amountOutUsd: 99.9, gasUsd: 0.01, feeBps: 0, venues: ['aerodrome-cl'] },
      prices: { unit: 'USD per share of the real stock', referencePriceUsd: 153.35, referenceType: 'regular', referenceStale: false, referenceSource: 'yahoo', referenceAsOf: 1764012290000, overnight: null, poolMidPriceUsd: 153.42, executionPriceUsd: 153.5, worstPriceUsd: 154.27, premiumBp: 9.8, priceImpactBp: 5.2, sharesPerToken: 1.0005 },
      minAmountOut: '646750000000000000',
      transactions: [
        { step: 'approve', to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', data: '0x095ea7b3…', dataLength: 196, byteLength: 97, dataHash: '0x5f0c…', value: '0', chainId: 8453, gas: '114000' },
        { step: 'swap', to: '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5', data: '0xe21fd0e9…', dataLength: 6086, byteLength: 3042, dataHash: '0x9a41…', value: '0', chainId: 8453, gas: '486000' },
      ],
      report: { method: 'POST', url: 'https://afterbook.app/api/swap/log', body: { hash: '<the swap transaction hash>' } },
    },
  },
} satisfies Record<string, RouteDiscovery>;

export type X402Route = keyof typeof X402_DISCOVERY;

/** The path each paid route is served at. */
export const x402Path = (route: X402Route) => `/api/v1/x402/${route}`;

/** The example call as a URL: GET https://afterbook.app/api/v1/x402/basket?theme=AI+chips&budgetUsd=200. */
export function exampleUrl(route: X402Route, origin = 'https://afterbook.app'): string {
  const q = new URLSearchParams(Object.entries(X402_DISCOVERY[route].input).map(([k, v]) => [k, String(v)])).toString();
  return `${origin}${x402Path(route)}${q ? `?${q}` : ''}`;
}

/** A 400 message for a query parameter the route doesn't take, or null. Unknown parameters are refused (not charged:
 *  only a successful answer settles), so a typo or an unsupported option is an error instead of a silent default:
 *  quote used to answer direction=sell with a buy quote (agents' feedback, 2026-12-02). */
export function unknownParam(route: X402Route, params: URLSearchParams): string | null {
  const allowed = Object.keys(X402_DISCOVERY[route].properties);
  for (const k of params.keys()) {
    // Every route reads the first value only, so a list sent as symbols=A&symbols=B would answer for A alone.
    if (params.getAll(k).length > 1) return `${k.slice(0, 30)} was given more than once: send it once (a list goes in one value, separated by commas)`;
    if (allowed.includes(k)) continue;
    if (route === 'quote' && k === 'direction') return 'quote is a buy quote only (USDC in, shares out); for a sell, call /api/v1/x402/execute-link with direction=sell';
    return `unknown parameter: ${k.slice(0, 30)} (allowed: ${allowed.join(', ') || 'none'})`;
  }
  return null;
}
