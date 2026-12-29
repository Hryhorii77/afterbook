// /AGENTS.md and /llms.txt (2026-11-26): the "read me first" pages for AI agents, modelled on base.org/AGENTS.md. Both
// are built here from the code's own lists, never typed by hand: the stocks and pools from lib/stocks/tokens.ts, the
// MCP tools, paid routes and free key from agentDirectory.ts (the same list /agents shows), the Builder Code and the
// plan's limits. The routes app/AGENTS.md and app/llms.txt serve them; scripts/generate-agents-md.mts writes the same
// text to docs/agents/ so the repo shows it (not public/: a file there would be served instead of the routes, without
// their CORS and cache headers), and a test fails when the two drift. Pure: no env, no Redis, no chain read,
// and relative imports only, so the generator runs in plain Node.
import { AERO_CL_FACTORY, CL_FACTORY, STOCKS, USDC } from '../stocks/tokens';
import { BUILDER_CODE } from '../wallet/builderCode';
import { KYBER_ROUTER, MAX_BUY_DEPTH_SHARE, MAX_SWAP_USD } from '../swap/swapConstants';
import { AAVE_MAG7_SPOKE } from '../lending/aaveBorrow';
import { RATE_LIMITS, READ_LIMITS } from '../server/rateLimits';
import { z } from 'zod';
import { MIN_USDC_SIDE_USD, TAPE_MAIN_DEPTH_USD, NO_MARKET_CLEAR_USD, NO_MARKET_DEPTH_USD } from '../market/liquidity';
import { CALL_MIN_BP } from '../market/openGaps';
import { CHAINLINK_FEEDS } from '../market/chainlink';
import { MAX_SOURCE_DIFF } from '../market/realPrice';
import { AUTO_PICK_HOLD, BRIEF_LIMITS, PLAN_DEFAULTS, PLAN_LIMITS } from './limits';
import { FREE_KEY, MCP_URL, PAID, TOOLS } from './agentDirectory';
import { X402_PRICE } from '../server/x402Prices';
import { MCP_EXAMPLES, MCP_INPUTS, type McpToolName } from './mcpTools';
import { X402_DISCOVERY, exampleUrl, x402Path, type ParamSchema, type X402Route } from '../server/x402Routes';

export const SITE = 'https://afterbook.app';
export const REPO = 'https://github.com/Hryhorii77/afterbook';
export const TELEGRAM_BOT = 'https://t.me/afterbook_bot';
export const MCP_REGISTRY_NAME = 'io.github.Hryhorii77/afterbook';
export const GENERATOR = 'scripts/generate-agents-md.mts';

const TAGLINE =
  "Coinbase's tokenized stocks on Base: how far each token trades from the real stock, what a trade would cost in its pool, checked buy plans, and stock-loan health. Agents propose, Afterbook's code checks every number, and the trade is signed in the trader's own wallet: a person's on Afterbook, or an agent's own wallet through the paid trade route. Afterbook never holds a key or signs. Trading is not available in the US or its territories.";

const venue = (factory: string) => (factory === AERO_CL_FACTORY ? 'Aero' : factory === CL_FACTORY ? 'Aerodrome (older factory)' : 'unknown');

/** A contract address with its Basescan link, so an agent can check it. */
export const basescan = (address: string) => `[${address}](https://basescan.org/address/${address})`;
const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
const pct = (share: number) => `${Math.round(share * 100)}%`;
const WINDOW_WORD: Record<number, string> = { 1000: 'second', 60_000: 'minute', 86_400_000: 'day' };
/** "1 a second", "10 a minute", "5 a day". */
const per = (l: { tokens: number; windowMs: number }) => `${l.tokens} a ${WINDOW_WORD[l.windowMs] ?? `${l.windowMs / 1000} s window`}`;
/** The size cap, in words, from the swap code. */
export const SIZE_CAP = `the lower of ${usd(MAX_SWAP_USD)} and ${pct(MAX_BUY_DEPTH_SHARE)} of its pool's live depth`;

type Prop = { type?: string; enum?: string[]; minimum?: number; maximum?: number; exclusiveMinimum?: number; pattern?: string; description?: string; items?: Prop; maxItems?: number };
const isSymbolEnum = (values: string[]) => values.length === STOCKS.length && STOCKS.every((s) => values.includes(s.symbol));
const kind = (p: Prop): string => {
  if (p.enum) return isSymbolEnum(p.enum) ? 'a symbol from the table below' : `one of ${p.enum.map((v) => `"${v}"`).join(', ')}`;
  if (p.type === 'array' && p.items) return `a list${p.maxItems != null ? ` of up to ${p.maxItems}` : ''}, each ${kind(p.items)}`;
  if (p.pattern) return `a ${p.type} matching ${p.pattern}`;
  const max = p.maximum?.toLocaleString('en-US');
  const range =
    p.minimum != null && max != null ? `, ${p.minimum} to ${max}` : p.exclusiveMinimum != null && max != null ? `, more than ${p.exclusiveMinimum}, up to ${max}` : '';
  return `${p.type}${range}`;
};

/** One tool's inputs, from its MCP schema: name, required or optional, type and range or choices, description. */
export function toolInputs(name: McpToolName): string[] {
  const schema = z.toJSONSchema(MCP_INPUTS[name]) as { properties?: Record<string, Prop>; required?: string[] };
  const props = Object.entries(schema.properties ?? {});
  if (!props.length) return ['- No inputs.'];
  return props.map(([key, p]) => `- \`${key}\` (${schema.required?.includes(key) ? 'required' : 'optional'}): ${kind(p)}${p.description ? `. ${p.description}` : ''}`);
}

const num = (n: number) => n.toLocaleString('en-US');
/** One paid route parameter's type and range, from the same schema the 402 answer lists. */
function paramKind(p: ParamSchema): string {
  if (p.enum) return `one of ${p.enum.map((v) => `"${v}"`).join(', ')}`;
  const lo = p.minimum != null ? `${num(p.minimum)} to ` : p.exclusiveMinimum != null ? `more than ${num(p.exclusiveMinimum)}, ` : '';
  const hi = p.maximum != null ? (p.exclusiveMinimum != null ? `up to ${num(p.maximum)}` : num(p.maximum)) : p.exclusiveMaximum != null ? `under ${num(p.exclusiveMaximum)}` : '';
  return `${p.type}${lo || hi ? `, ${lo}${hi}`.replace(/, $/, '') : ''}`;
}

/** Each paid route: GET, its query parameters and one example URL (agents' feedback, 2026-12-02). */
export function paidRouteInputs(route: X402Route): string[] {
  const d = X402_DISCOVERY[route];
  const params = Object.entries(d.properties as Record<string, ParamSchema>);
  return [
    `#### GET ${x402Path(route)}`,
    '',
    ...(params.length
      ? params.map(([key, p]) => `- \`${key}\` (${(d.required as readonly string[]).includes(key) ? 'required' : 'optional'}): ${paramKind(p)}${p.description ? `. ${p.description}` : ''}`)
      : ['- No parameters.']),
    '',
    `Example: \`GET ${exampleUrl(route)}\``,
    '',
  ];
}

/** Pages that exist in app/ (a test checks each one has a page file). */
export const SITE_ROUTES: { path: string; what: string }[] = [
  { path: '/', what: 'Trade: the five deepest stocks and one card to swap, borrow or lend' },
  { path: '/markets', what: 'The tape: every tracked stock, its gap, depth and calculators' },
  { path: '/today', what: 'The day’s biggest gap and who reverts at the open' },
  { path: '/[symbol]', what: 'One stock, e.g. /NVDAc (/NVDA redirects); /NVDAc?side=buy&usdc=100#execute fills in a buy' },
  { path: '/stocks', what: 'Every tokenized stock Coinbase lists on Base, tracked or not' },
  { path: '/memes', what: 'Memestocks: meme tokens priced in stock tokens (not stocks)' },
  { path: '/borrow', what: 'Aave and Morpho stock loans, in-app Aave borrowing and lending, look up any wallet’s loans' },
  { path: '/build', what: 'Build a basket of stocks and buy or sell it' },
  { path: '/baskets', what: 'The Basis Tilt basket (new enrollments paused since 2026-11-19)' },
  { path: '/plan', what: 'The trade plan and “Describe a basket”; /plan/<id> is a saved plan link a person signs' },
  { path: '/rules', what: 'Recurring buys and rebalance rules, kept in the browser' },
  { path: '/portfolio', what: 'A wallet’s positions and router approvals; look up any address or Basename' },
  { path: '/agents', what: 'The MCP tools and API routes, with an example' },
  { path: '/traction', what: 'Swaps signed through Afterbook, verified onchain' },
  { path: '/more', what: 'Everything else: baskets, build, memestocks, Telegram, how it works' },
  { path: '/terms', what: 'Terms of use: who may use Afterbook, what it keeps, agents\' responsibilities' },
  { path: '/llms.txt', what: 'The short index for agents' },
  { path: '/AGENTS.md', what: 'This file' },
  { path: '/api/mcp', what: 'The MCP server' },
  { path: '/api/v1/*', what: 'The free-key tape and the x402 paid routes' },
];

const held = Object.keys(AUTO_PICK_HOLD);

/** The short index at /llms.txt. */
export function buildLlmsTxt(): string {
  return [
    '# Afterbook',
    '',
    `> ${TAGLINE}`,
    '',
    `Read ${SITE}/AGENTS.md first for the routing rules, every token and pool address, the network and the safety rules.`,
    '',
    '## Free MCP server (no key, no sign-up)',
    '',
    `- Endpoint (streamable HTTP): ${MCP_URL}`,
    `- Claude Code: claude mcp add --transport http afterbook ${MCP_URL}`,
    `- MCP Registry: ${MCP_REGISTRY_NAME}`,
    ...TOOLS.map((t) => `- ${t.name}: ${t.does}`),
    '',
    '## Pay per call over x402 (USDC on Base, no key)',
    '',
    ...PAID.map((r) => `- ${r.route} (${r.price}): ${r.does}`),
    '',
    '## Free API key',
    '',
    `- ${FREE_KEY.issue}`,
    `- ${FREE_KEY.use}`,
    `- ${FREE_KEY.note}`,
    '',
    '## Pages',
    '',
    `- ${SITE}/AGENTS.md: the full map for agents (addresses, routes, rules)`,
    `- ${SITE}/agents: the tools and routes above, with an example`,
    `- ${SITE}/plan: the trade plan and "Describe a basket" for people`,
    `- ${SITE}/markets: the tape of every tracked stock`,
    `- ${TELEGRAM_BOT}: /plan, /basket, gap and loan alerts in Telegram`,
    `- ${REPO}: source and README`,
    `- ${SITE}/terms: terms of use; an agent's operator is responsible for what the agent does and for the trade route's declaration`,
    '',
    `Generated by ${GENERATOR} from the code; do not edit by hand.`,
    '',
  ].join('\n');
}

/** The long "read me first" at /AGENTS.md. */
export function buildAgentsMd(): string {
  const aero = STOCKS.filter((s) => s.pool.factory === AERO_CL_FACTORY).length;
  const older = STOCKS.length - aero;
  return [
    `<!-- This file is generated by ${GENERATOR}. Do not edit by hand. -->`,
    '',
    '# Afterbook AGENTS.md',
    '',
    `> ${TAGLINE}`,
    '',
    'This is the entry point for AI agents and the models behind them: what Afterbook does, how to route a request, where its MCP server and APIs are, every token and pool address, and the rules that keep people safe. It is built from the code, so it always matches what the site does.',
    '',
    `- Site: ${SITE}`,
    `- Source: ${REPO}`,
    `- For agents: ${SITE}/agents`,
    `- Short index: ${SITE}/llms.txt`,
    `- Telegram bot: ${TELEGRAM_BOT}`,
    `- Terms of use: ${SITE}/terms (they apply to agents and their operators too)`,
    '',
    '## What Afterbook does',
    '',
    `- Tracks ${STOCKS.length} of Coinbase's tokenized stocks on Base (B20 tokens, symbols ending in "c", e.g. NVDAc), each against its deepest USDC pool: ${aero} on Aero (formerly Aerodrome) and ${older} on the older Aerodrome factory.`,
    '- For each one: the real stock\'s price, the token\'s onchain mid price in its pool, the gap between them in basis points (100 bp = 1%), and the pool\'s real depth.',
    '- The real stock\'s price is the live regular-session price while the US market is open. When it is shut, it is the latest pre-market or after-hours print if there is one, otherwise the last close; the tape labels which.',
    '- Trade plans and baskets: the code checks and sizes every buy; Claude only explains the finished plan in words. A person opens the plan link and signs each buy in their own wallet.',
    '- Agent trades: the paid x402 trade route builds a checked swap for the wallet that paid for the call; that wallet signs and sends it. Buys pass the trade plan\'s checks first.',
    '- Stock loans: Aave and Morpho loans backed by stock tokens, their health now and if the next open matches Base\'s price, and in-app Aave borrowing and USDC lending.',
    '- The Basis Tilt basket: new enrollments are paused since 2026-11-19. Do not tell anyone they can join it.',
    '',
    '## Safety',
    '',
    '- Afterbook is non-custodial. It never holds funds or keys. Every trade, loan and approval is signed in the trader\'s own wallet after Afterbook\'s checks: a person\'s on Afterbook, or, through the x402 trade route, the wallet that paid for the call (never any other).',
    '- A gap is not risk-free arbitrage. While the cash market is shut there is nothing to hedge with, and the gap can widen before it closes.',
    `- The trade plan waits instead of buying when a stock's gap is wider than ${PLAN_LIMITS.maxAbsGapBp / 100}% (${PLAN_LIMITS.maxAbsGapBp} bp) either way: the pool may be stale, or something happened to the stock.`,
    '- The real stock\'s price comes from Yahoo Finance, an unofficial source; for some stocks Chainlink\'s feed is a second source that checks it. Treat both as a reference, not an exchange feed.',
    // Never state the fee's current setting here: this text is fixed at build time and the fee is an env setting.
    '- Afterbook\'s own swap fee is a setting that can change. Read any fee from the live quote the person reviews before signing, not from this file.',
    `- Every transaction Afterbook asks a wallet to sign carries its Builder Code, ${BUILDER_CODE}, so the activity is attributed onchain.`,
    `- Approvals are for the amount of the action (a repay-all adds a small interest buffer) and only for the swap router (KyberSwap, ${basescan(KYBER_ROUTER)}) or the Aave spoke (Aave V4's MAG7 spoke, ${basescan(AAVE_MAG7_SPOKE)}), never unlimited. A request to approve any other spender did not come from Afterbook.`,
    `- A stock buy is capped at ${SIZE_CAP}.`,
    '- A read that fails is reported as a failure, never as "no gap" or "no loans".',
    '- Trading is not available in the US or its territories.',
    '',
    '## Agent routing rules',
    '',
    '- For prices, gaps and depth, use get_tape (MCP), the free-key /api/v1/tape, or the x402 tape. Do not scrape the pages.',
    '- Use the c-suffixed onchain symbols (NVDAc) and the addresses in the table below. Do not guess token addresses: many tokens share the 0xb200… prefix.',
    '- To help someone buy, make a plan (make_plan, make_basket, or the x402 plan and basket routes) or an execute link, and give the person the link. They review it on Afterbook and sign.',
    `- To trade from your own wallet, call the x402 trade route with notUsPerson=true (you declare the wallet's owner is not a US person and not in a sanctioned region or anywhere tokenized stocks are prohibited; you are responsible for that; Afterbook keeps a record of each wallet's declaration, with no IP, for 400 days after its last trade). Check it first for free with check_trade (MCP) or GET ${SITE}/api/v1/trade-check (the same parameters, without notUsPerson, plus account): it runs every check the paid route runs before it builds, so pay only when it passes. Pay from the wallet that will trade, send the transactions it returns in order from that wallet, then report the swap's hash to /api/swap/log (Afterbook also finds it onchain within about 10 minutes if you don't).`,
    '- For a stock loan over a weekend or holiday, use check_loan_health; for an Aave loan near its limit, make_rescue_link.',
    `- Index funds (${STOCKS.filter((s) => s.fund).map((s) => s.symbol).join(', ')}) are tracked like the stocks and pass the same checks, but have no earnings report and no sector: nextEarningsDate and earningsCheckedOn are always null for them, and a basket that excludes any sector leaves them out.`,
    `- Stocks whose pools are still settling (${held.join(', ') || 'none right now'}) are left out of automatic picks. Naming one still works, under the same caps.`,
    '- Never present a plan, a gap or a basket as a recommendation or a forecast.',
    '',
    '## Discovery: MCP and APIs',
    '',
    '### MCP server (free, no key)',
    '',
    `- Endpoint (streamable HTTP): ${MCP_URL}`,
    `- MCP Registry: ${MCP_REGISTRY_NAME}`,
    `- Claude Code: \`claude mcp add --transport http afterbook ${MCP_URL}\``,
    '',
    '| Tool | What it does |',
    '| --- | --- |',
    ...TOOLS.map((t) => `| ${t.name} | ${t.does} |`),
    '',
    '### What a plan\'s limits mean',
    '',
    `- Cost limit (maxCostBp): the most one fill may cost, in basis points: the price impact in the pool plus the pool's fee, plus Afterbook's own swap fee if one is set. Default ${PLAN_DEFAULTS.maxCostBp} bp (${PLAN_DEFAULTS.maxCostBp / 100}%), at most ${PLAN_LIMITS.maxCostBp} bp. A buy that would cost more is made smaller or skipped.`,
    `- Size cap: every buy, whatever the budget, is capped at ${SIZE_CAP}.`,
    `- Premium limit (maxPremiumBp): the most the token may trade above the real stock, default ${PLAN_DEFAULTS.maxPremiumBp} bp, at most ${PLAN_LIMITS.maxPremiumBp} bp.`,
    `- Gap stop: a gap wider than ${PLAN_LIMITS.maxAbsGapBp} bp either way waits, whatever the limits above.`,
    `- Earnings (earningsDays): wait if the company reports within this many days, default ${PLAN_DEFAULTS.earningsDays}.`,
    `- Budgets: a plan takes ${usd(PLAN_LIMITS.minBudgetUsd)} to ${usd(PLAN_LIMITS.maxBudgetUsd)}; a basket (one basket buy) ${usd(PLAN_LIMITS.minBudgetUsd)} to ${usd(BRIEF_LIMITS.maxBudgetUsd)}.`,
    '',
    '### Tool inputs and examples',
    '',
    'Each example is the params of an MCP tools/call (name plus arguments), and its arguments pass the tool\'s own schema. The wallet in the loan examples is a public contract, standing in for the borrower\'s address.',
    '',
    ...TOOLS.flatMap((t) => {
      const name = t.name as McpToolName;
      return [`#### ${name}`, '', ...toolInputs(name), '', `Example: \`${JSON.stringify({ name, arguments: MCP_EXAMPLES[name] })}\``, ''];
    }),
    '### Rate limits',
    '',
    '| What | Limit | When it is hit |',
    '| --- | --- | --- |',
    `| MCP make_plan, make_basket | ${per(RATE_LIMITS.mcpPlan)} per caller, one plan call per request; at most ${RATE_LIMITS.planLinkDay.tokens} saved plan links a day site-wide (shared with the Telegram bot) | HTTP 429 with JSON-RPC error -32000 and a Retry-After header in seconds; two plan calls in one batch get 400. Past the daily link cap the plan still answers, with planUrl or buyUrl null. |`,
    `| MCP check_loan_health, make_rescue_link | ${per(READ_LIMITS.lots)} per IP, one loan call per request | HTTP 429 with JSON-RPC error -32000 and Retry-After. |`,
    `| MCP check_trade and GET /api/v1/trade-check | ${per(READ_LIMITS.lots)} per IP, shared, one check_trade call per request | HTTP 429 (MCP: JSON-RPC error -32000) with Retry-After. |`,
    '| MCP get_tape, get_quote, get_basis_stats | No per-caller limit from Afterbook | - |',
    `| GET /api/v1/tape | ${per(RATE_LIMITS.apiTape)} per key | HTTP 429 with Retry-After. |`,
    `| POST /api/v1/keys | ${per(RATE_LIMITS.apiKeys)} per IP | HTTP 429, no Retry-After: try the next day. |`,
    `| x402 plan, basket, loan-health | ${per(READ_LIMITS.lots)} per IP | HTTP 429 with Retry-After, checked before the payment settles, so a 429 is not charged. |`,
    `| x402 history, open-gaps, gap-alerts, lp-range, liquidation-capacity | ${per(READ_LIMITS.lots)} per IP | HTTP 429 with Retry-After, not charged. |`,
    `| x402 tape, quote, execute-link | ${per(READ_LIMITS.read)} per IP | HTTP 429 with Retry-After, not charged. |`,
    `| x402 trade | ${per(READ_LIMITS.lots)} per IP, 30 a minute and 20 builds an hour per paying wallet, one build per payment, 5 refusals or failures after a route was built per wallet in 30 to 60 minutes, and a site-wide cap on builds that reach KyberSwap | HTTP 429, or 409 for a payment already used (sign a new one; only a 502 or 503 that came before KyberSwap was asked can be retried with the same payment); 503 for a pause of about 10 minutes when KyberSwap fails for many wallets. Not charged. |`,
    `| The site's own read routes | ${per(READ_LIMITS.read)} per IP for most, ${per(READ_LIMITS.lots)} for /api/lots and /api/loans, ${per(READ_LIMITS.basename)} for /api/basename | HTTP 429 with Retry-After. |`,
    '',
    '- Limits counted in memory (the MCP loan tools, the x402 routes, the site\'s read routes) are per server instance, so they are a brake, not an exact count. Wait for Retry-After before trying again.',
    '',
    '### Free HTTP reads',
    '',
    `- ${FREE_KEY.issue}, then ${FREE_KEY.use}. ${FREE_KEY.note}`,
    '- The free-key tape (and get_tape) returns, per stock: symbol, cashUsd, midUsd, basisBp, depthUsd, thinPool and noPriceReason (see the x402 tape below), plus the market session and where the real price is from (next line). It does not include the close apart from cashUsd.',
    `- The real price\'s source and type, per stock on every tape: cashSource (yahoo), cashPriceType (regular, pre-market or after-hours; regular is the last close while the market is shut) and cashAsOf (epoch ms) describe cashUsd, and basisBp is always against cashUsd. cashCheck is Chainlink\'s price for the same share (source, usd, asOf) or null: only ${Object.keys(CHAINLINK_FEEDS).join(', ')} have a feed, and it is null while the feed is paused or unreadable. The feed moves only after a 0.5% change or once a day, so an old asOf is not a fault and a small difference means nothing; differs is true when the two are more than ${MAX_SOURCE_DIFF * 100}% apart while the US market is open (null when it is not open): do not rely on that gap then. overnight is null except at night (8 pm to 4 am New York time before a trading day, and on until Yahoo has a pre-market trade) when Chainlink has a newer price than cashUsd: usd, asOf, type overnight, approximate true, and basisBp, the gap against it. That gap is approximate (the feed is a smoothed price and can be 0.5% or more behind): say about, never call it exact, and do not mix it with basisBp. open-gaps now and the trade prices carry the same overnight object. The trade plan, gap history, gap-alerts, Telegram alerts and every limit still use the exact gaps, against the last close or trade.`,
    `- GET ${SITE}/api/v1/trade-check: the free trade check, also the MCP tool check_trade. It takes the x402 trade route\'s parameters (symbol, side, usdcIn or tokensIn, slippageBps, maxPremiumBp, maxCostBp, earningsDays; not notUsPerson, since nothing here can be signed) plus an optional account, the wallet that would pay and send. It runs the checks the paid route runs before it asks KyberSwap for a route (not its rate limits, so a pass can still meet a 429 or 503 there, not charged): on a buy the plan (which may size it down), the $${PLAN_LIMITS.agentTradeMinUsd} minimum and $25,000 cap, the stock\'s own pool\'s simulated fill within maxCostBp, a sell\'s 10%-of-pool cap and, with account, the balance (keeping the ${X402_PRICE} fee) and ETH for gas. The answer: pass; refusedBecause (the paid route\'s own words) and tradeStatus (the status it would answer; a refusal here is HTTP 200 with pass false, a bad call 400, a failed read 502 or 503); plan; amountIn and usdcIn (what a buy would spend after sizing); estimate (the pool\'s simulated amountOut, costBp and prices, below); walletChecked; notChecked. A pass is not a promise: the paid build still checks the real KyberSwap route, dry-runs it on Base, and prices move; notChecked lists what a pass leaves out (with account, a smart wallet not deployed yet may be refused for gas here though the paid route skips that check). It builds, signs and sends nothing.`,
    '- prices (the trade answer and trade-check\'s estimate), Afterbook\'s own numbers in one unit, USD per share of the real stock (a token is sharesPerToken shares): referencePriceUsd and referenceType (the real stock\'s price the gap is measured against: regular, pre-market or after-hours; null if it could not be read; referenceStale, referenceSource, referenceAsOf), overnight (Chainlink\'s approximate night price or null; premiumBp does not use it), poolMidPriceUsd, executionPriceUsd (the expected fill per share), worstPriceUsd (at minAmountOut, on a built trade), premiumBp (the fill against the real stock) and priceImpactBp (the fill against the pool\'s mid, the cost maxCostBp limits; equal to check.costBp). Both are signed by what they cost you: positive is worse for you (a buy above, a sell below), negative better. Use these, not quote.amountInUsd and quote.amountOutUsd: those are KyberSwap\'s own USD estimates from its own token prices, and comparing them with the amounts or the cash price can make a 2 bp trade look like 1.5%.',
    '- The site\'s own read routes (limits under Rate limits) are for the site\'s pages; agents should prefer MCP or /api/v1.',
    '',
    '### Pay per call over x402 (USDC on Base, no key)',
    '',
    '| Route | Price | What it returns |',
    '| --- | --- | --- |',
    ...PAID.map((r) => `| ${r.route} | ${r.price} | ${r.does} |`),
    '',
    '#### How to call one',
    '',
    '- Every paid route is a GET with its inputs as query parameters (listed below). There is no request body.',
    '- A call with a bad parameter (an unknown name, a value out of range, an unknown symbol, theme or sector) gets a free HTTP 400 that says what is wrong, before any payment is asked for. The JSON has error and charged: false. An empty optional parameter counts as left out. A bare GET with no query still gets the 402, so the price and payTo can be read.',
    '- Call it without payment first. The answer is HTTP 402 with a PAYMENT-REQUIRED header: base64 of a JSON object (x402 version 2) whose accepts list holds the price in USDC base units (6 decimals: 20000 = $0.02), the asset (USDC on Base), payTo and network eip155:8453. Its extensions.bazaar block repeats this route\'s parameters and an example answer.',
    '- Sign the payment with an x402 client (exact scheme, an EIP-3009 USDC authorization from the paying wallet) and send the same GET again with the PAYMENT-SIGNATURE header: base64 of the signed payment payload. A successful answer carries a PAYMENT-RESPONSE header with the settlement.',
    '- You pay only for a successful answer: a 400, 429 or 502 after payment is not settled either. Unknown parameters are refused rather than ignored.',
    '- A deploy without x402 configured returns 503.',
    '',
    '#### What the answers mean',
    '',
    `- trade: transactions lists what to send, in order, from the paying wallet (account): an approval of exactly the amount for the KyberSwap router (${basescan(KYBER_ROUTER)}) when the allowance is short, then the swap. Each has to, data, dataLength, byteLength, dataHash, value 0 and chainId 8453, and its data ends with Afterbook's Builder Code (bc_hebg61t4, the bytes 62635f68656267363174340b0080218021802180218021802180218021). Pass to, data and value to your transaction tool exactly as returned, by reference: never retype, shorten or rebuild data, and don't carry a swap's data (thousands of hex characters) through your own text or prompt; if your tools allow it, keep the response (for example in a file) and pass the transaction from there. Three checks of data, all of the exact string returned (Afterbook dry-ran that string on Base before answering): dataLength is the string's length in characters, 0x included (always even); byteLength is the calldata's size in bytes, (dataLength - 2) / 2, what EVM tools call calldata length; dataHash is keccak256 of the calldata bytes. Before signing, check that the data your tool will send has that length and ends with those bytes (case-insensitive), and, if you can hash, that its keccak256 equals dataHash. If any check fails, the data was cut or changed on the way: don't send, take it again from the response. Afterbook adds the code only to transactions it builds: never append it to a trade you built yourself (from KyberSwap or a pool directly). Afterbook counts a swap only when it is exactly one it built, sent from the wallet it was built for; a copied code is not counted, and such a trade skips all of Afterbook's checks. Each also has gas: a gas limit in gas units, as a decimal string (not hex, not a price; a raw JSON-RPC call needs it hex-encoded), from Afterbook's own dry run with room added (left out if the dry run couldn't measure it): send with it, or higher, never lower and never a fixed limit; a route's gas can rise between the build and the signature. A route through two pools can use over 500k gas; with too little, the swap fails inside the router as a generic "Call failed", in a simulation or, if sent, onchain with the gas spent. Simulate with that limit or a generous one too. A buy is first checked like a plan (plan.verdict, its reasons; it may be sized down to stay inside maxCostBp) and is capped at ${SIZE_CAP}; a buy may be as small as $${PLAN_LIMITS.agentTradeMinUsd} (the plan's own $${PLAN_LIMITS.minLegUsd} minimum does not apply here) and is sized to the cent; the cost limit counts price impact and the pool's fee, not the ${X402_PRICE} fee for the call or the gas, which on a small trade add up (the fee alone is 2% of a $1 trade); a sell spends exactly tokensIn, must be worth at least $${PLAN_LIMITS.agentTradeMinUsd} at the pool's price, and is capped at 10% of the pool's live depth. Both sides are held to maxCostBp (default ${PLAN_DEFAULTS.maxCostBp} bp, plus 10 bp of room), first on what the stock's own pool would fill (before KyberSwap is asked), then on the real quote against the pool's mid price (check.costBp; that is the expected fill: the worst fill the swap accepts is up to slippageBps lower still), and the quote must be within 1% of what the stock's own pool would pay. The wallet must also hold the ${X402_PRICE} fee for the call in USDC: it is taken from the payer after this answer, so a buy needs its amount plus the fee. minAmountOut is the least the swap will accept (the slippage limit, default 0.5%). validUntil (two minutes from when the route was built, a second or two before the answer) is the swap\'s onchain deadline: a swap mined after it reverts, and the gas is spent (an approval you already sent stays, exact and only for the router; the next build skips the approval if that allowance covers the new amount). Send before it, or call again with a new payment. To check them before sending, simulate the returned transactions together, in order, in one call from your wallet (eth_simulateV1, or viem\'s simulateCalls), as Afterbook does before it answers: the swap then sees the approval, whatever the node has mined. Take each transaction\'s nonce from the pending count, so the swap queues behind the approval. After the approval is mined, send the swap through the same RPC node that saw the approval, or wait one more block first: a public Base node behind by a block or more doesn\'t have the approval yet, and a swap simulated there on its own reverts. In the meantime minAmountOut protects the price. Rebuild with a new payment if the simulation fails or validUntil is close or past. A plain wallet (not a contract, and not a smart wallet signing before it is deployed) must also hold enough ETH on Base for the gas of both (at their gas limits once the dry run has run), with room for Base\'s L1 fee, or the call is refused. Every refusal is free (a status of 400 or more, charged: false): 400 for a bad call or no notUsPerson=true; 422 for a plan that says wait or skip, a wallet that holds too little, a sell over 10% of the pool, a quote over the cost limit or over 1% worse than the pool, or a dry run on Base that reverts; 409 for a payment already used (one build per payment; only a 502 or 503 that came before KyberSwap was asked frees it for a retry with the same payment, otherwise sign a new one); 429 when limited, including after 5 refusals or failures for your wallet once a route was built (in the last 30 to 60 minutes); 502 or 503 when a read or KyberSwap fails, or when the route pauses for about 10 minutes because KyberSwap failed for many wallets. Afterbook never signs or sends. After the swap is mined, POST {"hash": "<swap tx hash>"} to ${SITE}/api/swap/log (free; Afterbook reads it from the chain). If you don't, Afterbook looks for it onchain itself once validUntil has passed (within about 10 minutes) and counts it the same way. Either way it counts only when it is exactly the swap Afterbook built, sent from that wallet, straight or from a Coinbase Smart Wallet.`,
    '- trade, before you sign: check the transactions yourself, not only the answer\'s check summary (it is decoded from the same data, but it comes from the same server). The site\'s own page re-checks every build in the browser; an agent has to do it itself:',
    `  1. Both have value 0 and chainId 8453. The swap's to is the KyberSwap router, ${KYBER_ROUTER}, exactly. Its data starts with 0xe21fd0e9 (swap) or 0x8af033fb (swapSimpleMode); the approval's with 0x095ea7b3 (approve).`,
    `  2. The approval, if there is one: to is the token you are spending (USDC, ${USDC.address}, for a buy; the stock's token address from the table below for a sell), and its data decodes as approve(address spender, uint256 amount) with spender = ${KYBER_ROUTER} and amount = exactly what the swap spends. Never sign an approval for any other spender or for more.`,
    '  3. The swap\'s data decodes with the router\'s functions, swap((address,address,bytes,(address,address,address[],uint256[],address[],uint256[],address,uint256,uint256,uint256,bytes),bytes)) or swapSimpleMode(address,(address,address,address[],uint256[],address[],uint256[],address,uint256,uint256,uint256,bytes),bytes,bytes), into a description whose fields are srcToken, dstToken, srcReceivers, srcAmounts, feeReceivers, feeAmounts, dstReceiver, amount, minReturnAmount, flags, permit. Check: srcToken and dstToken are the two tokens you asked for, dstReceiver is your own wallet, amount is what you asked to spend, minReturnAmount is no lower than you accept, feeReceivers and feeAmounts are empty when the answer\'s quote.feeBps is 0 (otherwise one entry each, feeAmounts[0] = quote.feeBps), srcAmounts add up to no more than amount, and permit is 0x. The Builder Code bytes after the arguments are ignored by a decoder.',
    '  4. If anything differs, do not send it.',
    '- plan, basket and trade: gapBp is measured from the price gapAgainst names (close, price, pre-market price or after-hours price, all Yahoo\'s), so at night and on weekends from the last close. night (left out or null when there is none) is Chainlink\'s approximate price for the share, when it is newer than that one: source, priceUsd, asOf (epoch ms), gapBp, the token against it, and overnight, false when it is only Chainlink\'s last price (a weekend, a holiday). It is used for one thing: a buy becomes a wait when the pool is over 3% above it (heldAtNight on a plan\'s stock), because the real stock fell after the close and the pool has not followed. It never allows a buy, changes an amount or affects a sell; a basket with such a stock waits whole. Wait for the US market to open, then ask again.',
    '- plan and basket return estCostUsd: what the buys should cost to trade (each buy\'s amount times its price impact, pool fee and any Afterbook fee), an estimate. The person\'s wallet shows the real fill before they sign.',
    `- plan also returns pastGaps (paid route only): per stock, allOpens is its open-gaps summary over 30 days, and similar the opens whose gap just before was on the same side as the plan's gapBp and between half and twice its size (fromBp to toBp): opens is how many, movedSameWay how many times the stock had moved that way 30 minutes after the open, medianStockMove30Bp its median move (null under 3 opens). similar is null unless the US market is fully shut, the price is fresh, the pool holds at least ${usd(TAPE_MAIN_DEPTH_USD)} and the gap is at least ${CALL_MIN_BP} bp. pastGaps is null when the day's data is missing. It is past behaviour over a few opens, not a forecast, and it changes no verdict or size. While the market is fully shut, the paid explanation ends with a few sentences about the buys when there is something to say, written by code whatever explainedBy says: the gap against the stock's last after-hours trade (the plan's gapBp is against the regular close), and how the stock moved after similar gaps. Only the buys: a wait or skip is never compared there, so its gap may be the stock's own after-hours move. A buy that could not be compared is named; a buy not named in the after-hours part has the same gap (within 10 bp) against both prices, and one not named in the past-opens part has a gap under ${CALL_MIN_BP} bp, too small to compare. Show them to the person with the plan.`,
    '- quote is a buy quote only (USDC in, shares out). For a sell, call execute-link with direction=sell: it answers sharesIn and usdcOut for about usdcIn dollars of the stock, and a link to the stock\'s page (with no amount filled in).',
    `- basket: each pick's usd is what the basket buy spends on that stock, and the stock's leg says the same. Weights are whole percents and no stock gets more than it was sized for, so investedUsd can be a few dollars under the budget; the rest is cashUsd.`,
    `- tape: each row has thinPool, true when the pool holds under ${usd(TAPE_MAIN_DEPTH_USD)}, its depth couldn't be read, or it is one-sided (under ${usd(MIN_USDC_SIDE_USD)} on its USDC or its stock side: depthUsd then counts one side at a stale price that nobody can trade against). A thin pool's price may be stale (a pool nobody trades keeps its last price), so its gap is not a price anyone can trade at.`,
    `- noPriceReason (on tape rows and get_tape, open-gaps, gap-alerts per stock, history and get_basis_stats): null normally. When a pool holds under ${usd(NO_MARKET_DEPTH_USD)}, or almost nothing on one side, there is no real market: the price and gap fields (midUsd and basisBp, now, tickDistribution.currentPriceUsd, stats) are null and noPriceReason says why. A pool hidden this way shows a price again from ${usd(NO_MARKET_CLEAR_USD)}. cashUsd and depthUsd stay. quote, lp-range, an execute-link buy (HTTP 422, not charged) and get_quote (an error) refuse such a stock with the same sentence, and it can't be bought on ${SITE}; a sell's execute-link still answers.`,
    `- history labels each sample with session: open, pre-market, after-hours, closed-overnight, closed-weekend or closed-holiday. While the US market is fully shut, the gap is measured against the last 4 pm close (in pre-market and after-hours, against the latest trade there), so a move the stock itself made after hours is part of it, and gaps of several hundred bp are the token moving before the stock can, not bad data. Samples whose real-stock price was stale are never recorded. A wide gap while the market is open usually means a thin pool that has not traded (its depthUsd on the tape is small), so its price is stale; the trade plan waits on any gap over ${PLAN_LIMITS.maxAbsGapBp} bp. Samples since 2026-12-02 also carry depthUsd and thinPool (the pool held under ${usd(TAPE_MAIN_DEPTH_USD)} then); older ones have thinPool null. Pass session=open for regular-hours samples only (the gaps measured against a live price), extended to add pre-market and after-hours, or closed for the rest; the answer's sessionFilter says which. sessionSummary gives, per group (open, extendedHours, closed) over the samples returned, the count, the median and 90th-percentile absolute gap in bp, and how many were taken on a thin pool.`,
    '- basket with no basket (picks and basket null, shortfall says why) is free: HTTP 422 with the whole answer and charged: false, explained in fixed words; the payment is not settled. Nothing is bought and there is no buyUrl. Legs that passed their checks come back as skip with no usd, shares or costBp and no sizing reasons (nothing was sized), and decidedBy says there is no basket. A stock that was sized and then dropped (under 1% of the basket, or its share under the swap minimum) is cleared the same way and keeps only the reason it was dropped. Treat the 422 as an answer, not a failure: its body is the whole result. When suggestion is set, calling again with its minStocks gives a basket; a theme with few deep pools (Memory & storage, for one) often needs minStocks 2.',
    `- open-gaps: while the US market is shut the token keeps trading, so the Base pool already prices the stock. For each open over 30 days, call.gapBp is the gap at the last sample while the market was fully shut (before pre-market), against the stock's last 4 pm close (so a move the stock itself made after hours is part of it); stockMove30Bp and stockMove90Bp are how far the real stock then moved from that same price by 30 and 90 minutes after 9:30 ET; followedPct30 is that move as a percent of the call (100 = as far as the pool said, over 100 further, negative the other way); gapAt30Bp is the gap left then. after says what the market was shut for: overnight, weekend or holiday. summary (per break kind) counts only calls of at least ${CALL_MIN_BP} bp made while the pool held at least ${usd(TAPE_MAIN_DEPTH_USD)}: sameDirectionPct is how often the stock moved the way the pool said. now is the live gap (against: regular, pre-market or after-hours; source and asOf; overnight, the approximate night gap, apart). Without symbol: every stock's summary and pooled, over all of them. Computed once a day before the open (computedAt), so the latest open is the previous trading day's. Past behaviour, not a forecast: a gap is a bet, not arbitrage. HTTP 503 (not charged) until the first day's data exists.`,
    '- gap-alerts: poll it while the US market is shut. The first call covers the last 24 hours; then pass back nextSince as since, so no alert is missed or repeated (alerts are kept 7 days). Afterbook checks every 5 minutes, so polling faster finds nothing new. When nothing is new the answer is HTTP 422 with alerts empty, nextSince and charged: false: the payment is not settled, and it is an answer, not a failure. Each alert is one time a stock\'s gap passed minBp while the market was fully shut (not pre-market or after-hours), in a pool of at least $250k. gapBp is against refUsd, the stock\'s last after-hours trade before the market shut (refAt is its time, within the last 10 minutes; without one the stock is not checked that night), and positive when the token was above it; it is the gap when the level was passed, and widestBp the widest it has got so far, until that level can alert again (null on alerts from before Dec 23, 2026). An alert is given once when you poll with nextSince, so its widestBp is early and the gap may have grown since: for a summary of the night, weekend or holiday, make one more call once pre-market has started, after 4 am New York on the day of the session.nextOpen you were given while the market was shut (a Friday night\'s gap can grow until Monday), with the same minBp and since set to an alert\'s refAt, which returns that break\'s alerts again with their final widestBp; after says what the market was shut for (overnight, weekend, holiday). Each level has its own alerts, so choose one minBp and keep it. The same level alerts again only once the gap has fallen to 80% of it, changed side, or a new break began. stocks holds, per stock in the answer, now (the gap at this moment, against the price named in now.against: the same last after-hours price until the stock trades again, then its own current price; regular before the open means the 4 pm close, given only for a stock without a price from the shut; null when no current price could be read), sinceShut (how far the stock, stockBp, and the token, tokenBp, have each moved from its own refUsd, the price from the latest shut; stockBp is null until the stock trades again or when its price can\'t be read, and all of sinceShut is null without a price from that shut or around a split or dividend; a gap that closed because the stock moved to the token shows as both far from 0, so don\'t call it the token recovering) and past (its summary from open-gaps, measured from the 4 pm close). notChecked lists, per stock, the stretches after since (from and to, epoch milliseconds) when it could not be checked (a pool under $250k, a price that could not be read, a split or dividend since the market shut, or the whole check missing): no alert in them does not mean there was no gap. HTTP 503 (not charged) means the check is behind, never that the night is quiet. Past behaviour, not a forecast.',
    '- lp-range: annualizedVol is realized volatility from the pool\'s 5-minute prices over 30 days. A stock split is left out, so it never reads as a crash: a step between two samples within 1% of a whole-number ratio (2 or more, or its inverse) after which the price holds the new level for the next hour. The range is widened only when a known earnings date falls inside holdingDays (earningsAdjustmentApplied). earningsStatus says how sure that is: announced (nextEarningsDate, checked on earningsCheckedOn), none-found (the company had announced no date on earningsCheckedOn; a report may still fall inside the window), unconfirmed (the last check is too old; a date we had is still used) or not-applicable (an index fund: it reports no earnings). For a company, nextEarningsDate null never means no report is due. earningsNote says it in a sentence.',
    '',
    ...(Object.keys(X402_DISCOVERY) as X402Route[]).flatMap(paidRouteInputs),
    '## Network reference',
    '',
    '- Base mainnet only. Chain ID 8453.',
    '- RPC: https://mainnet.base.org, then https://base-rpc.publicnode.com',
    '- Explorer: https://basescan.org',
    `- USDC: ${basescan(USDC.address)} (${USDC.decimals} decimals)`,
    `- Aero CL factory: ${basescan(AERO_CL_FACTORY)}`,
    `- Aerodrome CL factory (older): ${basescan(CL_FACTORY)}`,
    `- Swap router (KyberSwap MetaAggregationRouterV2), the only contract a swap calls and the only spender a swap approval names: ${basescan(KYBER_ROUTER)}`,
    `- Aave V4 MAG7 spoke, the only contract an in-app loan or USDC deposit calls and the only spender its approvals name: ${basescan(AAVE_MAG7_SPOKE)}`,
    '',
    `## Tracked stocks and pools (${STOCKS.length})`,
    '',
    'Each stock\'s deepest USDC pool. Addresses are checksummed and come from lib/stocks/tokens.ts.',
    '',
    '| Symbol | Stock | Token | Decimals | USDC pool | Factory |',
    '| --- | --- | --- | --- | --- | --- |',
    ...STOCKS.map((s) => `| ${s.symbol} | ${s.name} (${s.cashTicker}) | ${s.tokenAddress} | ${s.decimals} | ${s.pool.address} | ${venue(s.pool.factory)}, ${s.pool.factory} |`),
    '',
    '## Site routes',
    '',
    ...SITE_ROUTES.map((r) => `- ${r.path}: ${r.what}`),
    '',
    '## Generation',
    '',
    `- Script: ${GENERATOR}`,
    '- Built from: lib/agent/agentsMd.ts',
    '- Output: docs/agents/AGENTS.md and docs/agents/llms.txt (the same text the site serves at /AGENTS.md and /llms.txt)',
    '- Run: npm run generate-agents-md',
    '- Check: npm run generate-agents-md -- --check',
    '',
  ].join('\n');
}
