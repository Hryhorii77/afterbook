import type { TapeResult, TapeRow } from './tape';
import { isThinPool, noMarketText } from './liquidity';
import { nightReference, sourcesDiffer } from './realPrice';

// The frozen public shape shared by /api/v1/tape and the MCP get_tape tool —
// kept in one place so the two public-facing surfaces can't silently drift
// apart. Internal-only fields (cashTicker, name, cashStale, depthShares) are deliberately dropped here, not just renamed.
export interface PublicTape {
  session: { state: string; label: string; nyTime: string };
  asOf: number;
  rows: Array<{
    symbol: string;
    cashUsd: number | null;
    midUsd: number | null;
    basisBp: number | null;
    depthUsd: number | null;
    /** The pool holds under $250k (the site tape's main-list line), or its depth couldn't be read: its mid price
     *  may be stale (a pool nobody trades keeps its last price), so its gap is not a price anyone can trade at.
     *  Added 2026-12-02 from agents' feedback (BILIc at -232 bp with $0 depth and no mark); since 2026-12-09 also
     *  true for a one-sided pool, under $1,000 of USDC (`isThinPool`). */
    thinPool: boolean;
    /** Why midUsd and basisBp are null when the pool is too empty to have a price (under $10,000, or almost nothing on
     *  one side); null otherwise. Added 2026-12-23: WRDc read +154% on a pool of $0. */
    noPriceReason: string | null;
    /** Where cashUsd is from, which price it is and when (2026-12-29). cashUsd and basisBp are always against this one. */
    cashSource: 'yahoo';
    cashPriceType: 'regular' | 'pre-market' | 'after-hours';
    cashAsOf: number | null;
    /** Chainlink's price for the same share, the second source; null without one. `differs`: over 1% from cashUsd, told
     *  only while the US market is open (null otherwise). */
    cashCheck: { source: 'chainlink'; usd: number; asOf: number; differs: boolean | null } | null;
    /** At night, when Chainlink's price is newer than cashUsd: that price and the gap against it. Approximate. */
    overnight: PublicOvernight | null;
  }>;
}

export interface PublicOvernight {
  source: 'chainlink';
  type: 'overnight';
  approximate: true;
  usd: number;
  asOf: number;
  basisBp: number | null;
}

/** The night price as every API answer gives it: always apart from the exact gap, never in its place. */
export function publicOvernight(row: TapeRow, state: string): PublicOvernight | null {
  const night = nightReference(row, state);
  return night && { source: 'chainlink', type: 'overnight', approximate: true, usd: round(night.usd, 4), asOf: night.asOfMs, basisBp: night.bp == null ? null : round(night.bp, 0) };
}
const round = (n: number, digits: number) => Number(n.toFixed(digits));

export function toPublicTape(tape: TapeResult): PublicTape {
  return {
    session: { state: tape.session.state, label: tape.session.label, nyTime: tape.session.nyTime },
    asOf: tape.fetchedAt,
    rows: tape.rows.map((r) => ({
      symbol: r.symbol,
      cashUsd: r.cashLastUsd,
      midUsd: r.onchainMidUsd,
      basisBp: r.basisBp,
      depthUsd: r.depthUsd,
      thinPool: isThinPool(r),
      noPriceReason: r.noMarket ? noMarketText(r.symbol) : null,
      cashSource: 'yahoo',
      cashPriceType: r.cashPriceType,
      cashAsOf: r.cashAsOfMs ?? null,
      cashCheck: r.chainlink
        ? { source: 'chainlink', usd: round(r.chainlink.usd, 4), asOf: r.chainlink.asOfMs, differs: tape.session.state === 'open' && !r.cashStale ? sourcesDiffer(r, tape.session.state) : null }
        : null,
      overnight: publicOvernight(r, tape.session.state),
    })),
  };
}
