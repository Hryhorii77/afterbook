// Buying a tracked stock with native ETH on Base (2026-12-13, behind NEXT_PUBLIC_ETH_BUYS). Buys only, single stock
// swaps on the site only: never a sell to ETH, a basket, a meme, a /rules run, a plan link or an agent trade.
// KyberSwap takes ETH as its "native" placeholder token and the router checks msg.value == the swap's amount (read
// from the deployed router, 2026-12-13: one wei more or less reverts "Invalid msg.value"); the server and the browser
// still check the value themselves, and that no approval is ever sent for ETH.
// The dollar value of the ETH paid comes from Chainlink's ETH/USD feed on Base, cross-checked against Uniswap's
// WETH/USDC 0.05% pool: a price that is stale or where the two disagree by more than MAX_ETH_PRICE_GAP_BPS refuses the
// trade. Both are read independently of KyberSwap's route, on the server for the caps and in the browser for its own
// price check. Pure apart from `readEthUsd`, which takes the caller's client.
import { getAddress, parseAbi } from 'viem';

/** KyberSwap's (and the router's) placeholder for native ETH. */
export const NATIVE_ETH = getAddress('0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE');
/** Chainlink ETH / USD on Base (8 decimals; description "ETH / USD", read 2026-12-13). */
export const ETH_USD_FEED = getAddress('0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70');
/** Uniswap v3 WETH/USDC 0.05% on Base (token0 WETH, token1 USDC; factory 0x33128a8f…; ~$750k USDC, 2026-12-13). */
export const WETH_USDC_POOL = getAddress('0xd0b53D9277642d899DF5C87A3966A349A798F224');

/** Chainlink's L2 Sequencer Uptime Status Feed on Base (answer 0 = up, 1 = down; read 2026-12-14). */
export const SEQUENCER_UPTIME_FEED = getAddress('0xBCF85224fc0756B9Fa45aA7892530B47e10b6433');
/** After Base's sequencer comes back up, prices are not trusted for this long (Chainlink's suggested grace period): the
 *  feed may still carry a price from before the outage. */
export const SEQUENCER_GRACE_S = 3_600;

/** The feed and the pool may differ by at most this much (bp of the feed's price). */
export const MAX_ETH_PRICE_GAP_BPS = 50;
/** The feed's answer may be at most this old: twice its 20-minute heartbeat. */
export const MAX_FEED_AGE_S = 2_400;
/** A card is rebuilt before signing once it is this old: a minute for USDC, 30 s when paid with ETH (ETH moves while it
 *  waits, and each rebuild runs the caps again at a fresh price). */
export const CARD_MAX_AGE_MS = 60_000;
export const ETH_CARD_MAX_AGE_MS = 30_000;
/** The quote preview may reuse an ETH price read this recently (the build always reads a fresh one). */
export const ETH_PRICE_QUOTE_CACHE_MS = 10_000;
/** How long an ETH buy's transaction stays valid onchain (KyberSwap's `deadline`); the site's USDC swaps keep
 *  KyberSwap's default of about 20 minutes. */
export const ETH_SWAP_DEADLINE_S = 300;

/** Whether ETH buys are on. NEXT_PUBLIC_ so the browser and the server read the same switch (set at build time: turning
 *  it off is unsetting it and redeploying, no code change). Written out in full so Next inlines it in the browser. */
export function ethBuysEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ETH_BUYS?.trim() === '1';
}

const feedAbi = parseAbi(['function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)']);
const poolAbi = parseAbi(['function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool unlocked)']);

/** USD per ETH from the feed's round and the pool's sqrtPriceX96, or the reason to refuse. Pure, for the tests. */
export function ethUsdFrom(
  feed: { roundId: bigint; answer: bigint; updatedAt: bigint; answeredInRound: bigint },
  sqrtPriceX96: bigint,
  nowS: number,
  sequencer: { answer: bigint; startedAt: bigint },
): { price: number } | { problem: string } {
  // Base's sequencer down, or back up less than an hour ago: the feed's price can't be trusted yet.
  if (sequencer.answer !== BigInt(0)) return { problem: 'Base’s sequencer is down, so the ETH price can’t be trusted' };
  if (sequencer.startedAt <= BigInt(0) || nowS - Number(sequencer.startedAt) < SEQUENCER_GRACE_S) return { problem: 'Base’s sequencer restarted recently, so the ETH price can’t be trusted yet' };
  if (feed.answer <= BigInt(0)) return { problem: 'the ETH price feed has no price' };
  // An answer carried over from an earlier round. Chainlink's current feeds always return the two equal; kept as a guard.
  if (feed.answeredInRound < feed.roundId) return { problem: 'the ETH price feed is out of date' };
  const age = nowS - Number(feed.updatedAt);
  if (!(age <= MAX_FEED_AGE_S)) return { problem: 'the ETH price feed is out of date' };
  // A future timestamp is as wrong as an old one (a minute of clock skew allowed).
  if (age < -60) return { problem: 'the ETH price feed is out of date' };
  const price = Number(feed.answer) / 1e8;
  // token0 WETH (18 decimals), token1 USDC (6): USDC per WETH = (sqrtP / 2^96)^2 * 1e12.
  const sp = Number(sqrtPriceX96) / 2 ** 96;
  const poolPrice = sp * sp * 1e12;
  if (!(price > 0) || !(poolPrice > 0) || !Number.isFinite(poolPrice)) return { problem: 'the ETH price could not be read' };
  if ((Math.abs(poolPrice - price) / price) * 10_000 > MAX_ETH_PRICE_GAP_BPS) return { problem: 'the ETH price feed and the market disagree right now' };
  return { price };
}

/** The one call readEthUsd makes: any client with a `readContract` (viem's on the server, wagmi's in the browser, a test's). */
type ReadClient = { readContract: (args: { address: `0x${string}`; abi: typeof feedAbi | typeof poolAbi; functionName: string }) => Promise<unknown> };

/** Reads the sequencer's status, the feed and the pool with the caller's client (the server's, or the browser's own public
 *  RPC) and returns USD per ETH; throws a message safe to show when any read fails, the sequencer isn't trusted, or the
 *  feed and pool disagree. */
export async function readEthUsd(client: unknown, nowS = Math.floor(Date.now() / 1000)): Promise<number> {
  const c = client as ReadClient;
  const [seq, round, slot0] = await Promise.all([
    c.readContract({ address: SEQUENCER_UPTIME_FEED, abi: feedAbi, functionName: 'latestRoundData' }) as Promise<readonly [bigint, bigint, bigint, bigint, bigint]>,
    c.readContract({ address: ETH_USD_FEED, abi: feedAbi, functionName: 'latestRoundData' }) as Promise<readonly [bigint, bigint, bigint, bigint, bigint]>,
    c.readContract({ address: WETH_USDC_POOL, abi: poolAbi, functionName: 'slot0' }) as Promise<readonly [bigint, ...unknown[]]>,
  ]);
  const r = ethUsdFrom({ roundId: round[0], answer: round[1], updatedAt: round[3], answeredInRound: round[4] }, slot0[0], nowS, { answer: seq[1], startedAt: seq[2] });
  if ('problem' in r) throw new Error(r.problem);
  return r.price;
}

/** USD value of `wei` at `ethUsd`. */
export const ethToUsd = (wei: bigint, ethUsd: number): number => (Number(wei) / 1e18) * ethUsd;

/** The least ETH Max leaves for the network fee: 0.0002 ETH (about $0.30 at $1,500). */
export const MIN_ETH_RESERVE_WEI = BigInt(200_000_000_000_000);
/** The gas Max plans for when there is no route yet (as agent trades' GAS_FOR_TRADE). */
export const RESERVE_GAS = BigInt(1_500_000);
/** The calldata size Max plans Base's L1 data fee for (a swap's calldata is usually 1-3 kB). */
export const RESERVE_L1_BYTES = BigInt(4_000);

/** The ETH Max keeps back for the swap's network fee: the gas limit the site would send (gasLimit, from the route when
 *  there is one) at three times the current max fee (the margin swapGasLimit needs before it sets a limit), plus twice
 *  Base's L1 data fee for RESERVE_L1_BYTES, and never less than MIN_ETH_RESERVE_WEI. A fee read that is
 *  missing counts as zero, which leaves at least the floor. Pure, for the tests. */
export function ethGasReserve(gasLimit: bigint | undefined, maxFeePerGas: bigint | undefined, l1FeeWei: bigint | undefined): bigint {
  const est = (gasLimit ?? RESERVE_GAS) * (maxFeePerGas ?? BigInt(0)) * BigInt(3) + (l1FeeWei ?? BigInt(0)) * BigInt(2);
  return est > MIN_ETH_RESERVE_WEI ? est : MIN_ETH_RESERVE_WEI;
}

/** What Max may spend of an ETH balance: the balance less the reserve, never below zero. */
export const ethAfterReserve = (balance: bigint, reserve: bigint): bigint => (balance > reserve ? balance - reserve : BigInt(0));
