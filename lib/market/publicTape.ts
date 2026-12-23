import type { TapeResult } from './tape';
import { isThinPool, noMarketText } from './liquidity';

// The frozen public shape shared by /api/v1/tape and the MCP get_tape tool —
// kept in one place so the two public-facing surfaces can't silently drift
// apart. Internal-only fields (cashTicker, name, cashStale, depthShares,
// cashAsOfMs) are deliberately dropped here, not just renamed.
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
  }>;
}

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
    })),
  };
}
