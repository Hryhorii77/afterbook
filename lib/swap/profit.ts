// Profit or loss on the stocks a wallet bought through Afterbook (plan task 9), at the average price paid. Before network
// fees: they are paid apart and the log doesn't hold them. Display only: nothing here prices, checks or builds a trade. Pure.

/** One logged trade as /api/simple/trades gives it. `tokens`: raw units of the stock's token, null when the log has none. */
export interface WalletTrade {
  /** Its own, unlike `hash`: one transaction can hold several trades. */
  id: string;
  hash: string;
  at: number;
  symbol: string;
  side: 'buy' | 'sell';
  usd: number;
  tokens: string | null;
  /** 'ETH' on a buy paid with ETH; left out when paid with USDC, and on a sale. */
  payWith?: 'ETH';
  /** Afterbook's own fee only: not the pool's fee, the effect on the price or the network fee. */
  feeUsd: number;
  /** The stock was spent on a memecoin: a sale here, though no dollars came in. */
  meme?: true;
}

/** The most trades kept in a wallet's list as it is read. At this many the oldest may be missing, so no profit is shown. */
export const MAX_WALLET_TRADES = 500;

export interface Position {
  /** Raw tokens bought here and not sold here. */
  tokens: bigint;
  /** What they cost. */
  costUsd: number;
  /** Already made or lost on what was bought and sold here. */
  realizedUsd: number;
}

/** What one sale made or lost against the average price paid. */
export interface SaleResult {
  /** What the sold tokens had cost. */
  costUsd: number;
  gainUsd: number;
  gainPct: number;
}

const part = (a: bigint, b: bigint) => Number(a) / Number(b);

/** Where one stock's trades (in any order) leave it. A sale of more than was bought here counts only the part that was:
 *  the rest came from elsewhere, at a price nobody told us. Null when a trade's tokens are unknown. */
export function positionOf(trades: readonly WalletTrade[]): Position | null {
  return walk(trades)?.position ?? null;
}

/** Each sale's own result by trade id, for one stock's trades: together they are `realizedUsd`. A sale is left out when its result can't
 *  be known: a trade's tokens are unknown, part of what was sold came from elsewhere, or it was swapped for a meme. */
export function saleResults(trades: readonly WalletTrade[]): ReadonlyMap<string, SaleResult> {
  return walk(trades)?.sales ?? new Map();
}

function walk(trades: readonly WalletTrade[]): { position: Position; sales: Map<string, SaleResult> } | null {
  const sales = new Map<string, SaleResult>();
  let tokens = BigInt(0);
  let costUsd = 0;
  let realizedUsd = 0;
  for (const t of [...trades].sort((a, b) => a.at - b.at || (a.side === b.side ? 0 : a.side === 'buy' ? -1 : 1))) {
    const n = t.tokens === null ? BigInt(0) : BigInt(t.tokens);
    if (n <= BigInt(0)) return null;
    if (t.side === 'buy') {
      tokens += n;
      costUsd += t.usd;
      continue;
    }
    if (tokens === BigInt(0)) continue;
    const sold = n < tokens ? n : tokens;
    const cost = costUsd * part(sold, tokens);
    const gainUsd = t.usd * part(sold, n) - cost;
    realizedUsd += gainUsd;
    if (sold === n && !t.meme && cost > 0) sales.set(t.id, { costUsd: cost, gainUsd, gainPct: (gainUsd / cost) * 100 });
    tokens -= sold;
    costUsd = tokens === BigInt(0) ? 0 : costUsd - cost;
  }
  return { position: { tokens, costUsd, realizedUsd }, sales };
}

/** What the wallet lacks of the stocks its trades leave it with ("NVDAc:702495"), or '' when nothing: a sale may not be in the
 *  log yet, or the tokens were sent away. `held`: raw tokens by symbol; one that isn't read says nothing. */
export function shortfall(trades: readonly WalletTrade[], held: ReadonlyMap<string, bigint>): string {
  return [...held]
    .flatMap(([symbol, tokens]) => {
      const position = positionOf(trades.filter((t) => t.symbol === symbol));
      return position !== null && tokens < position.tokens ? [`${symbol}:${position.tokens - tokens}`] : [];
    })
    .sort()
    .join();
}

/** The profit or loss still open on what the wallet holds now, in dollars. Tokens it no longer has (sent away, or sold
 *  elsewhere) leave with their share of the cost, and tokens from elsewhere are left out. Null when nothing bought here is
 *  held. `tokenUsd`: a whole token's price. */
export function openProfit(position: Position, held: bigint, tokenUsd: number, decimals: number): number | null {
  const kept = held < position.tokens ? held : position.tokens;
  if (kept <= BigInt(0)) return null;
  return (Number(kept) / 10 ** decimals) * tokenUsd - position.costUsd * part(kept, position.tokens);
}

/** "+$1.20", "−$0.35", and "$0.00" for less than half a cent either way. */
export const signedUsd = (n: number): string => {
  const abs = Math.abs(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  return Math.abs(n) < 0.005 ? '$0.00' : `${n > 0 ? '+' : '−'}${abs}`;
};

/** "+3.1%", "−1.2%", and "0.0%" with no sign when it rounds to nothing. */
export const signedPct = (n: number): string => (Math.abs(n) < 0.05 ? '0.0%' : `${n > 0 ? '+' : '−'}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);

/** A sale's result in words: "+$0.12 (+3.1%)". Only the percent under half a cent, or when dollars are hidden. */
export const resultText = (r: SaleResult, hidden = false): string => (hidden || Math.abs(r.gainUsd) < 0.005 ? signedPct(r.gainPct) : `${signedUsd(r.gainUsd)} (${signedPct(r.gainPct)})`);

/** Green for a profit, red for a loss, neither when the percent rounds to 0.0%. */
export const resultClass = (r: SaleResult): 'basis-pos' | 'basis-neg' | undefined => (Math.abs(r.gainPct) < 0.05 ? undefined : r.gainPct > 0 ? 'basis-pos' : 'basis-neg');
