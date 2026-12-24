---
name: add-tokenized-stock
description: Verify and add a new Coinbase tokenized-stock symbol (B20 token + Aero or Aerodrome Slipstream USDC pool) to lib/stocks/tokens.ts. Use when the discover-tokens cron sends a Telegram digest naming a candidate, or the user asks to add a new stock symbol to Afterbook. Coinbase lists far more tokens than Afterbook tracks (218 vs 38 on 2026-10-27; 92 vs 12 on 2026-10-07); adding one never changes the Basis Tilt basket.
---

# Add a new tokenized stock

`lib/stocks/tokens.ts`'s `STOCKS` array is the **single source of truth** for
what the tape tracks — the tape, Lot Lab, My Lots, the ticker strip, the
trend charts, the earnings/fee-snapshot crons, and the MCP route all
derive from it (including the per-stock pages in `sitemap.xml`, and the token's row on `/stocks` turning to Tracked, matched by contract address). Nothing else needs separate registration. The
liquid-vs-thin split is automatic (driven by live depth, not a hardcoded
list) — a new addition doesn't need to be sorted into a bucket by hand.
A pool under `LIQUID_DEPTH_THRESHOLD_USD` ($1M, `lib/market/liquidity.ts`) lands
in the "thin books" tier, which is correct for most new names.

**Adding a stock does NOT add it to the Basis Tilt basket.** The basket
universe is `BASKET_SYMBOLS` in `lib/baskets/tilt.ts`. Widening the
basket is a separate decision (new strategy version, wording to
Glider/users) — don't do it as part of this skill.

## 1. Find and rank candidates

*State on 2026-12-24:* 41 tracked (the first two index funds, IVVc and IQQc, added and held). *On 2026-11-20:* 39 tracked (ANTc added that day, held out of automatic baskets by `AUTO_PICK_HOLD` in `lib/agent/limits.ts` until its depth proves itself; consider the same hold for any brand-new listing). *On 2026-10-27:* 38 tracked (12 moved to their Aero pools, 26 added the day Base announced them; README "Contract addresses"). The other ~180 listed tokens all had under $15k of USDC depth on either factory. Re-check only when the daily digest names a candidate.

Coinbase's own public list (read through the shrink guard in `lib/stocks/coinbaseListGuard.ts` since 2026-11-19; 90 tokens that day) is the source of truth for *which tokens
exist*: `GET https://api.coinbase.com/v1/tokenized-stocks` (keyless; each
entry has `symbol`, `name`, `contract_address`, `decimals`, `icon_url`,
`multiplier`, `nav_price`). The older base.org/stocks page it replaced
listed only ten tokens and is stale — don't use it.

The daily `discover-tokens` cron (`app/api/cron/discover-tokens/route.ts`)
diffs that list against `STOCKS` and sends **one Telegram digest** of new
USDC pools with real depth (Aero's factory or the older Aerodrome one, any tick spacing; each token reported on its deepest pool), deepest first, plus a
ready-to-paste snippet for any pool over $250k. A pool over $50k on one read is judged
by the lowest its depth has been in the last three hours
(`lowestRecentDepthUsd` in `lib/stocks/discovery.ts`, from the pool's Mint/Burn
logs): on 2026-10-19 a bot moving ~$200k in and out of the LLYc pool made one
read say $254k for a pool whose three-hour low was $39k. When you verify a
candidate, use that function too, not a single `poolDepth` read. `?dry=1` (with the
`CRON_SECRET` bearer) returns the digest without sending or storing
anything — use it to see what it would report. A token is reported once
when it first has a pool and once more when that pool first becomes
liquid. A "Skipped:" part names, once each, any listed token that `/stocks` and the
check leave out (`splitListedTokens` in `lib/stocks/coinbaseStockList.ts`: odd symbol, no
address, duplicate); if it is a real stock, widen that function (BRK.Bc's dot, 2026-11-04).
Each real run also saves every untracked token's pool and depth
(`saveDirectoryPools`), which is what `/stocks` shows; `/stocks` with the
Small pool filter is the quickest way to see how close a candidate is.

Most listed tokens have no pool or an empty one (~$0–1 depth), and a pool
can be initialised at a nonsense price that reads as astronomically deep
(`verifyCandidate` rejects those as "depth unreadable"). Don't add a name
on the strength of "it exists" — add it when depth is real.

**Check the pool's price against the real stock's** (`checkPoolPrice` in `lib/stocks/discovery.ts`; the daily job runs it on every pool over $50k since 2026-12-21). Depth is valued at the pool's own price, so a pool set to a nonsense price with a few tokens left in it reads as deep, and the three-hour low doesn't catch it (it uses the same price). HTZc read $1.23M on 2026-12-21 at $21.3M a share, against Hertz at $0.99, with about $1 of USDC in the pool. The daily job treats a pool holding under 5% of its depth in USDC as not real (`MIN_USDC_SHARE`; real deep pools held 18-48% that day), and a price more than twice off with a real USDC side as needing a look: the pool may be mispriced, or Yahoo's `cashTicker` may be another security. A pool whose balances can't be read counts as unknown, never as empty. None of these gets a snippet.

## 2. Get on-chain verification

If the candidate came from the digest, its snippet already has
`decimals`, `pool.address`, `pool.token0`, `pool.feePpm`, `name` (from
Coinbase's list) and a `multiplier() present/MISSING` note. Use that as
the starting point, but still do the checks below.

From scratch (same checks `verifyCandidate` in `lib/stocks/discovery.ts` does):

```bash
cast call <tokenAddress> "decimals()(uint8)" --rpc-url base
cast call <AERO_CL_FACTORY or CL_FACTORY> "getPool(address,address,int24)(address)" <tokenAddress> <USDC> <tickSpacing> --rpc-url base
cast call <poolAddress> "token0()(address)" --rpc-url base
cast call <poolAddress> "fee()(uint24)" --rpc-url base
cast call <tokenAddress> "multiplier()(uint256)" --rpc-url base   # confirm it exists; note if missing
```

(`AERO_CL_FACTORY`, `CL_FACTORY` and `USDC` are the constants at the top of `lib/stocks/tokens.ts`.
Check both factories at tick spacings 1, 10, 50, 100 and 200 and take the deepest pool: on
2026-10-27 Aero pools used 10 and the older factory's new pools used 1. Set `pool.factory` to
the factory constant; for an Aero pool `feePpm` is 500, its ceiling, because the live fee is
dynamic and read per quote.)
`cast` may not be installed; the same reads work with viem via
`getClient()` from `lib/market/quote.ts` in a `tsx` script.)

**USDC must be `token0`.** All 41 pools list USDC first (2026-12-24). The browser's swap check
(`poolFillProblem` in `lib/swap/swapFloor.ts`) refuses every swap in a pool that lists the stock
first, so a candidate whose pool has `token0` = the stock would be untradeable in the app. Don't
add it that way: extend and test `poolFillProblem` for that order in the same PR first.

Measure real depth the way the app does: build a `CbStock`, then
`poolDepth(await readPoolState(stock), stock).totalUsd` (`lib/market/quote.ts`), and
`lowestRecentDepthUsd(stock, 3)` (`lib/stocks/discovery.ts`) for the three-hour low;
the low is the number that must clear the line. Don't trust Dexscreener's
liquidity number alone.

## 3. Manual checks the automation doesn't do

- **Cross-check against Dexscreener's Aerodrome pair listing** for this
  token (`https://api.dexscreener.com/latest/dex/tokens/<address>`): the
  pair address must equal the pool you found. This is the repo's trust
  boundary precedent for every existing entry.
- **The contract address must match Coinbase's list** for that symbol —
  a vanity-looking `0xb200…` address is not proof (any B20 token,
  including memecoins, shares the prefix and identical on-chain code).
- **`cashTicker`** — the symbol minus the trailing `c` is usually right
  (`PLTRc` → `PLTR`); confirm against Yahoo Finance rather than assuming.
  `name` comes from Coinbase's list.
- **`multiplier()` presence** — if missing, flag it to the user before
  adding, don't silently work around it.
- **Checksummed addresses**: paste them as `getAddress()` returns them.

## 4. Add the entry

Append a `CbStock` object to `STOCKS` in `lib/stocks/tokens.ts`, matching the
existing entries' field order and style exactly. No explanatory comment —
the interface above documents the fields.

## 5. Update everything that counts or lists the stocks

```bash
grep -rnE "\bten\b|10 stocks" app lib README.md | grep -v "^app/(light)/baskets/risks"
```

- Wording that describes the **tracked list** must change (My Lots empty
  state, public API / MCP descriptions, README). Wording that describes
  the **basket** ("ten Base tokenized stocks" on `/baskets`) stays — the
  basket is still `BASKET_SYMBOLS`.
- Run `npm run generate-agents-md` and commit `docs/agents/AGENTS.md` and `docs/agents/llms.txt`: /AGENTS.md lists every tracked token and pool, and the test and CI check fail until the committed copies match.
- Add the token + pool row to the README's contract address table, and
  note the verification date in "Why the math is done the way it is".
- Add the symbol to `lib/stocks/earningsDates.ts` (the company's own announced date, or `next: null` with the page checked);
  `tests/earningsDates.test.ts` fails without it. An ETF gets `fund: true` in `tokens.ts` and no entry here.
- Add its sector and themes to `lib/stocks/sectors.ts` (a fund: `sector: null`, no themes, a note). Re-register on x402scan
  after the deploy (the paid routes list the symbols), and update the Bankr skill's pinned tokens.
- The earnings/history/trend data for a new symbol starts empty and
  fills in as samples accumulate. Expect, for a brand-new token: a
  "New · Nd" pill instead of a trend chart until it has 3 days of
  samples; a 24h change measured over slightly under 24 hours (nearest
  sample within a 3-hour tolerance) or a dash if none; and no card in
  "who mean-reverts at the open" on `/today` until it has 8 usable
  trading sessions (`MIN_DAYS_FOR_OPEN_SNAP` in `lib/market/history.ts`), so
  roughly 1.5 to 2 calendar weeks. None of that is a bug.

## 6. Verify

- `npm run build` (typecheck).
- Run the production build (`npm run build && npx next start -p <port>`)
  and `curl /api/tape`: the new row must have a real price, a basis and
  a depth, not NaN/null.
- Look at it in a browser: it appears in the tape, the ticker strip, the
  stock chooser, and — if thin — behind "Show N thin books".
- `curl "/api/cron/basket-tilt?dry=1"` (with the cron bearer) against
  the **live** strategy id: it must still report the ten basket names
  and not be `blocked`. If it is blocked, the basket universe changed by
  accident.
