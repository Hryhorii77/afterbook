import type { TapeResult } from './tape';
import { TAPE_MAIN_DEPTH_USD } from './liquidity';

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
     *  Added 2026-12-02 from agents' feedback (BILIc at -232 bp with $0 depth and no mark). */
    thinPool: boolean;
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
      thinPool: r.depthUsd == null || r.depthUsd < TAPE_MAIN_DEPTH_USD,
    })),
  };
}
