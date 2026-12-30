// /stocks: every tokenized stock Coinbase lists, not only the ones the tape tracks. The list comes
// from Coinbase (cached an hour); each untracked token's Aerodrome pool and depth come from the daily
// discover-tokens job, which already measures them and saves one snapshot (`saveDirectoryPools`).
// Price, 24h move and value on Base come from Dexscreener's batch token endpoint, which answers one pool per
// token; 24h volume adds up all the token's pools from its per-token endpoint; and each token's multiplier()
// turns the price of a token into the price of a share, as the tape does (SNDKc is 8 shares; 2026-12-23). Each
// of the three is cached five minutes on its own, so one source failing never makes the others old. Memes come from the /memes board.
// Nothing here writes Redis on a page view, and the snapshot read is cached an hour.
import { unstable_cache } from 'next/cache';
import { splitListedTokens } from './coinbaseStockList';
import { getCoinbaseStockList } from './coinbaseListGuard';
import { trustedIconUrl } from './coinbaseIcons';
import { getMemeBoard } from '../memes/memestocks';
import { redis } from '../server/redis';
import { getClient, MULTIPLIER_ONE, TOKEN_ABI } from '../market/quote';
import { STOCKS } from './tokens';

const POOLS_KEY = 'directory:pools';

export type DirectoryStatus = 'tracked' | 'pool' | 'none' | 'unchecked';

export interface DirectoryMeme {
  symbol: string;
  address: string;
  imageUrl: string | null;
}

export interface DirectoryRow {
  symbol: string;
  name: string;
  tokenAddress: string;
  /** Coinbase's icon, only from its own metadata host; null draws the letter tile. */
  iconUrl: string | null;
  status: DirectoryStatus;
  /** Real pool depth in USD: the tape's for tracked rows, the daily job's for the rest. */
  depthUsd: number | null;
  /** From one of the token's pools on Base (any venue; Dexscreener picks it). Null when it has none. See `priceUnit`. */
  priceUsd: number | null;
  /** 'share' as everywhere on the site; 'token' when the multiplier couldn't be read, and the page says so. */
  priceUnit: PriceUnit;
  change24Pct: number | null;
  /** All the token's pools together. */
  volume24Usd: number | null;
  /** A token's price x tokens in circulation on Base: what exists onchain, not the company's market cap. */
  onBaseUsd: number | null;
  /** Verified memes priced in this stock (/memes), busiest first. */
  memes: DirectoryMeme[];
}

export interface DirectoryPools {
  checkedAt: number;
  pools: Record<string, { pool: string | null; depthUsd: number | null }>;
}

export type PriceUnit = 'share' | 'token';

/** Called by the daily discover-tokens job with what it just measured. Never throws. */
export async function saveDirectoryPools(snapshot: DirectoryPools): Promise<void> {
  if (!redis) return;
  try {
    await redis.set(POOLS_KEY, JSON.stringify(snapshot));
  } catch (err) {
    console.error('[directory] could not save pool snapshot', err);
  }
}

async function fetchDirectoryPools(): Promise<DirectoryPools | null> {
  if (!redis) return null;
  const raw = await redis.get<DirectoryPools | string>(POOLS_KEY);
  if (!raw) return null;
  return typeof raw === 'string' ? (JSON.parse(raw) as DirectoryPools) : raw;
}

// Next's data cache holds the snapshot for an hour across requests and instances, so page views
// don't each cost a Redis request. A failed read throws inside, so it is not cached.
const cachedDirectoryPools = unstable_cache(fetchDirectoryPools, ['directory-pools'], { revalidate: 60 * 60 });

async function readDirectoryPools(): Promise<DirectoryPools | null> {
  try {
    return await cachedDirectoryPools();
  } catch (err) {
    console.error('[directory] could not read pool snapshot', err);
    return null;
  }
}

interface DexTokenPair {
  pairAddress?: string;
  priceUsd?: string;
  priceNative?: string;
  priceChange?: { h24?: number };
  volume?: { h24?: number };
  liquidity?: { usd?: number };
  marketCap?: number | null;
  baseToken: { address: string };
  quoteToken: { address: string };
}

/** What Dexscreener's batch endpoint says of a token, its price still per token. */
type TokenMarket = Pick<StockMarket, 'priceUsd' | 'change24Pct' | 'onBaseUsd'>;

export interface StockMarket {
  priceUsd: number | null;
  priceUnit: PriceUnit;
  change24Pct: number | null;
  volume24Usd: number | null;
  onBaseUsd: number | null;
}

const finite = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** Requests at once for the per-token volumes (Dexscreener allows 300 a minute; about one per token with a pool). */
const VOLUME_CONCURRENCY = 10;
const VOLUME_TIMEOUT_MS = 3_000;
/** For all the volumes together, retries included, so a slow Dexscreener can't hold the page. */
const VOLUME_BUDGET_MS = 6_000;
/** Per try, two tries: the client's own timeouts and retries add up to tens of seconds. */
const RATIO_TIMEOUT_MS = 2_500;
const RETRY_WAIT_MS = 500;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 24h volume of every pool holding the token, each pool once; null when none of them says, undefined with no such
 *  pool in the answer (the token was just seen with one, so that answer is a bad one). Pure. */
export function sumPoolVolumes(pairs: DexTokenPair[], address: string): number | null | undefined {
  const byPool = new Map<string, number | null>();
  for (const p of pairs) {
    if (!p.pairAddress) continue;
    if (p.baseToken.address.toLowerCase() !== address && p.quoteToken.address.toLowerCase() !== address) continue;
    byPool.set(p.pairAddress.toLowerCase(), finite(p.volume?.h24));
  }
  if (!byPool.size) return undefined;
  const known = [...byPool.values()].filter((v) => v != null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

/** Each token's volume over all its pools (Dexscreener answers at most 30 a token), in the order given. A failed read
 *  is tried once more, except after a 429, which ends the round: asking on would only prolong it. A token that failed
 *  is left out; one pool's volume in its place could be a tiny part of it (TSLAc: $10k of $6M). */
async function fetchVolumes(addresses: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  const budget = AbortSignal.timeout(VOLUME_BUDGET_MS);
  let limited = false;
  const pass = async (list: string[]) => {
    const queue = [...list];
    const failed: string[] = [];
    // Workers, not batches: one slow request holds up one worker, not the nine beside it.
    const worker = async () => {
      for (let a = queue.shift(); a; a = queue.shift()) {
        try {
          if (limited) throw new Error('rate limited');
          const signal = AbortSignal.any([budget, AbortSignal.timeout(VOLUME_TIMEOUT_MS)]);
          const res = await fetch(`https://api.dexscreener.com/token-pairs/v1/base/${a}`, { cache: 'no-store', signal });
          if (res.status === 429) limited = true;
          if (!res.ok) throw new Error(`Dexscreener ${res.status}`);
          const volume = sumPoolVolumes((await res.json()) as DexTokenPair[], a);
          if (volume === undefined) throw new Error('no pool in the answer');
          out[a] = volume;
        } catch {
          failed.push(a);
        }
      }
    };
    await Promise.all(Array.from({ length: VOLUME_CONCURRENCY }, worker));
    return failed;
  };
  let failed = await pass(addresses);
  if (failed.length && !limited && !budget.aborted) {
    await wait(RETRY_WAIT_MS);
    failed = await pass(failed);
  }
  // A warning: these keep their last volume. When too much is unknown to be cached, that is logged as an error (keepLastGood).
  if (failed.length) console.warn(`[directory] 24h volume unreadable for ${failed.length} of ${addresses.length} tokens${limited ? ' (rate limited)' : ''}`);
  return out;
}

/** Shares per token, for the tokens whose multiplier() could be read (two tries). Never assumes 1. */
async function fetchShareRatios(addresses: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (let attempt = 0; attempt < 2; attempt++) {
    const missing = addresses.filter((a) => !(a in out));
    if (!missing.length) break;
    if (attempt) await wait(RETRY_WAIT_MS);
    try {
      const results = await Promise.race([
        getClient().multicall({
          contracts: missing.map((address) => ({ address: address as `0x${string}`, abi: TOKEN_ABI, functionName: 'multiplier' as const })),
          allowFailure: true,
        }),
        wait(RATIO_TIMEOUT_MS).then(() => {
          throw new Error('timed out');
        }),
      ]);
      results.forEach((r, i) => {
        const ratio = r.status === 'success' ? Number(r.result) / MULTIPLIER_ONE : 0;
        if (Number.isFinite(ratio) && ratio > 0) out[missing[i]] = ratio;
      });
    } catch (err) {
      console.error('[directory] multipliers unreadable', err instanceof Error ? err.message : err);
    }
  }
  return out;
}

const TRACKED = new Set(STOCKS.map((s) => s.tokenAddress.toLowerCase()));

type ByToken<T> = Record<string, T>;
type Kept<T> = ByToken<{ value: T; at: number }>;

/** A split makes an old multiplier wrong, so it is kept briefly; an hour-old 24h volume is still about right. */
const KEEP_RATIO_MS = 15 * 60_000;
const KEEP_VOLUME_MS = 60 * 60_000;
/** After a read that left too much unknown, how long before asking again (background refreshes included). */
const COOLDOWN_MS = 60_000;
/** The longest a view waits for a refresh when what is kept is too old to show. */
const PAGE_WAIT_MS = 3_000;

/** Enough known to be cached: every tracked stock, and at least nine tenths of the rest. */
function isComplete(known: ByToken<unknown>, addresses: string[]): boolean {
  const missing = addresses.filter((a) => !(a in known));
  return missing.length <= addresses.length / 10 && !missing.some((a) => TRACKED.has(a));
}

/** Five minutes of cache for one value per token, merged token by token (reviews of #317): a refresh replaces what it
 *  read, and a token it couldn't read keeps its last good value, with that value's own time, up to `keepMs`. When too
 *  much is still unknown the refresh throws, so Next stores nothing and it is tried again in a minute, not in five.
 *  One read at a time per instance. The addresses are not part of the cache key: a token gaining a pool must not drop
 *  the kept values. */
function keepLastGood<T>(key: string, keepMs: number, read: (addresses: string[]) => Promise<ByToken<T>>) {
  let last: Kept<T> = {};
  let badAt = -Infinity;
  let running: Promise<Kept<T>> | null = null;
  const fresh = () => Object.fromEntries(Object.entries(last).filter(([, k]) => Date.now() - k.at < keepMs)) as Kept<T>;

  const load = async (addresses: string[]) => {
    if (Date.now() - badAt < COOLDOWN_MS) throw new Error('too much unread a moment ago');
    // A turn of the event loop first, so the view that started this refresh has put the cached values in `last`.
    await wait(0);
    const got = await read(addresses);
    const at = Date.now();
    last = { ...fresh(), ...Object.fromEntries(Object.entries(got).map(([a, value]) => [a, { value, at }])) };
    if (isComplete(last, addresses)) return last;
    badAt = at;
    throw new Error('too much unread; not cached');
  };

  return async (addresses: string[]): Promise<ByToken<T>> => {
    if (!addresses.length) return {};
    const loadOnce = () => (running ??= load(addresses).finally(() => (running = null)));
    try {
      const cached = await unstable_cache(loadOnce, [key], { revalidate: 300 })();
      for (const [a, k] of Object.entries(cached)) if (!last[a] || k.at > last[a].at) last[a] = k;
    } catch (err) {
      console.error(`[directory] ${key}:`, err instanceof Error ? err.message : err);
    }
    // A quiet page's first view in a while: the refresh it just started usually takes about a second.
    if (running && !isComplete(fresh(), addresses)) await Promise.race([running.catch(() => {}), wait(PAGE_WAIT_MS)]);
    return Object.fromEntries(Object.entries(fresh()).map(([a, k]) => [a, k.value]));
  };
}

const readShareRatios = keepLastGood('stock-share-ratios', KEEP_RATIO_MS, fetchShareRatios);
const readVolumes = keepLastGood('stock-volumes', KEEP_VOLUME_MS, fetchVolumes);

/** Dexscreener's one pair per token, 30 tokens a request. Keyed by lowercase address (which `addresses` already are). */
async function fetchTokenMarkets(addresses: string[]): Promise<ByToken<TokenMarket>> {
  const out: ByToken<TokenMarket> = {};
  const best: Record<string, { liq: number; pair: DexTokenPair; isBase: boolean }> = {};
  for (let i = 0; i < addresses.length; i += 30) {
    const chunk = addresses.slice(i, i + 30);
    const res = await fetch(`https://api.dexscreener.com/tokens/v1/base/${chunk.join(',')}`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Dexscreener ${res.status}`);
    const pairs = (await res.json()) as DexTokenPair[];
    const wanted = new Set(chunk.map((a) => a.toLowerCase()));
    for (const pair of pairs) {
      for (const isBase of [true, false]) {
        const a = (isBase ? pair.baseToken : pair.quoteToken).address.toLowerCase();
        if (!wanted.has(a)) continue;
        const liq = pair.liquidity?.usd ?? 0;
        if (!best[a] || liq > best[a].liq) best[a] = { liq, pair, isBase };
      }
    }
  }
  for (const [a, { pair, isBase }] of Object.entries(best)) {
    const price = Number(pair.priceUsd);
    const native = Number(pair.priceNative);
    // Dexscreener prices the base token; a stock quoted the other way is worth price / priceNative.
    const priceUsd = isBase ? finite(price) : native > 0 ? finite(price / native) : null;
    out[a] = {
      priceUsd,
      change24Pct: isBase ? finite(pair.priceChange?.h24) : null,
      onBaseUsd: isBase ? finite(pair.marketCap) : null,
    };
  }
  return out;
}

const cachedTokenMarkets = unstable_cache(fetchTokenMarkets, ['stock-token-markets'], { revalidate: 300 });

/** Every token's market data: the price per share where the multiplier is known, else per token. `liveRatios`: the
 *  tape's own multipliers (tracked stocks, read within the last seconds), which win over the cached ones. */
export async function readStockMarkets(addresses: string[], liveRatios: ByToken<number> = {}): Promise<ByToken<StockMarket>> {
  const tokens = await cachedTokenMarkets(addresses);
  // Tracked stocks first: if time runs out, it is the small ones that go without a volume.
  const withPool = Object.keys(tokens).sort((a, b) => Number(TRACKED.has(b)) - Number(TRACKED.has(a)));
  const [volumes, ratios] = await Promise.all([readVolumes(withPool), readShareRatios(withPool)]);
  return Object.fromEntries(
    withPool.map((a) => {
      const t = tokens[a];
      const ratio = liveRatios[a] ?? ratios[a];
      const priceUsd = t.priceUsd != null && ratio ? t.priceUsd / ratio : t.priceUsd;
      return [a, { ...t, priceUsd, priceUnit: ratio ? 'share' : 'token', volume24Usd: volumes[a] ?? null } satisfies StockMarket];
    }),
  );
}

const RANK: Record<DirectoryStatus, number> = { tracked: 0, pool: 1, unchecked: 2, none: 3 };

/** Tracked first, then small pools, deepest first; the rest by ticker. */
export function sortDirectory(rows: DirectoryRow[]): DirectoryRow[] {
  return [...rows].sort(
    (a, b) => RANK[a.status] - RANK[b.status] || (b.depthUsd ?? -1) - (a.depthUsd ?? -1) || a.symbol.localeCompare(b.symbol),
  );
}

/** The whole directory, or null if Coinbase's list can't be read. `trackedDepth` and `trackedRatio` are the tape's depth and multiplier by symbol. */
export async function getStockDirectory(trackedDepth: Record<string, number | null>, trackedRatio: Record<string, number> = {}): Promise<{ rows: DirectoryRow[]; checkedAt: number | null } | null> {
  const [list, pools, board] = await Promise.all([
    getCoinbaseStockList({ next: { revalidate: 60 * 60 } }).catch(() => null),
    readDirectoryPools(),
    getMemeBoard(),
  ]);
  if (!list) return null;

  const tokens = splitListedTokens(list).kept;
  // Market data is a nice-to-have: the list still renders without it.
  const liveRatios = Object.fromEntries(STOCKS.flatMap((s) => (trackedRatio[s.symbol] > 0 ? [[s.tokenAddress.toLowerCase(), trackedRatio[s.symbol]]] : [])));
  const markets = await readStockMarkets(tokens.map((t) => String(t.contract_address).toLowerCase()).sort(), liveRatios).catch((err) => {
    console.error('[directory] market data unavailable', err);
    return {} as ByToken<StockMarket>;
  });

  const memesByStock = new Map<string, DirectoryMeme[]>();
  for (const r of board?.rows ?? []) {
    const list = memesByStock.get(r.pool.stockSymbol) ?? [];
    list.push({ symbol: r.pool.meme.symbol, address: r.pool.meme.address, imageUrl: r.imageUrl });
    memesByStock.set(r.pool.stockSymbol, list);
  }

  const tracked = new Map(STOCKS.map((s) => [s.tokenAddress.toLowerCase(), s]));
  const rows: DirectoryRow[] = [];
  for (const t of tokens) {
    const symbol = t.symbol as string;
    const address = t.contract_address as string;
    const iconUrl = trustedIconUrl(t.icon_url, symbol);
    const name = typeof t.name === 'string' ? t.name : '';
    const market = markets[address.toLowerCase()] ?? { priceUsd: null, priceUnit: 'share', change24Pct: null, volume24Usd: null, onBaseUsd: null };
    // Tracked means the same contract as lib/stocks/tokens.ts, not just the same ticker.
    const stock = tracked.get(address.toLowerCase());
    if (stock) {
      rows.push({ symbol: stock.symbol, name: name || stock.name, tokenAddress: stock.tokenAddress, iconUrl, status: 'tracked', depthUsd: trackedDepth[stock.symbol] ?? null, ...market, memes: memesByStock.get(stock.symbol) ?? [] });
      continue;
    }
    const p = pools?.pools[symbol];
    const status: DirectoryStatus = !p ? 'unchecked' : p.pool ? 'pool' : 'none';
    rows.push({ symbol, name, tokenAddress: address, iconUrl, status, depthUsd: p?.depthUsd ?? null, ...market, memes: [] });
  }
  if (rows.length === 0) return null;
  return { rows: sortDirectory(rows), checkedAt: pools?.checkedAt ?? null };
}
