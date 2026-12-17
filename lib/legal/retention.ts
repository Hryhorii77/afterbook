// How long Afterbook keeps what it stores (2026-12-09). The code that writes each record and the terms page
// (/terms) both read these, so what the terms say can't drift from what the code does. Change a number here
// and both move; add a new kind of stored record here and to /terms in the same PR.

const DAY_S = 24 * 60 * 60;

/** A verified swap in the swap log (`swap:<id>`): pseudonymous wallet hash, stock, side, size. */
export const SWAP_RECORD_TTL_S = 400 * DAY_S;
/** An agent trade's declaration per wallet (`agenttrade:declared:<wallet>`), from its last build. No IP. */
export const AGENT_DECLARATION_TTL_S = 400 * DAY_S;
/** A share's frozen tape (`share:<id>`). */
export const SHARE_SNAPSHOT_TTL_S = 30 * DAY_S;
/** A plan link's verified buys (`agentplan:<id>:fills`), a little longer than the link itself. */
export const PLAN_FILLS_TTL_S = 8 * DAY_S;
/** A free API key's record (`apikey:h:<sha256>`: created, expires, tier; never the key itself). */
export const API_KEY_TTL_S = 365 * DAY_S;
/** The outbound-click log keeps only this many newest entries (stock, size, venue, country, time). */
export const CLICK_LOG_MAX_ENTRIES = 10_000;
/** A paid agent trade's pending note (`agenttrade:pending`: wallet, token, window), until it is looked for onchain;
 *  dropped this long after the trade's deadline at the latest. */
export const AGENT_PENDING_MAX_MIN = 90;

export const days = (seconds: number) => Math.round(seconds / DAY_S);
