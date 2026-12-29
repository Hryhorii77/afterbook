// One-off (2026-12-29): finds swaps made through Afterbook that never reached the swap log (the page was gone before it could
// report them, and a build is remembered for only two hours), and adds them. It only reads unless given --write, and then
// adds only the transactions in the list the dry run saved.
//   npx tsx --conditions=react-server scripts/backfill-missed-swaps.mts <list.json> [--write]     (with the site's environment loaded)
//
// How it finds them, since the Builder Code is in a call's data and not in any log:
//  - buys: KyberSwap's contract pays out almost every swap (211 of the 212 payouts logged so far), so its transfers of tracked
//    stocks name every buyer, and each such transaction is read for our code;
//  - sells: a sale needs the router approved for that stock, and Afterbook's approvals carry our code too, so they name our sellers;
//  - then every transfer of a tracked stock to or from those wallets, and the wallets already in the log.
// Not found: memes bought with USDC (they are in nobody's History), and buys by a wallet with over BUSY payouts (bots; counted in the output).
// Every one goes through logSwap itself (the code, the router's Swapped event, wallet, tokens, amount, a genuine Coinbase
// wallet, never twice): the script only puts back the build it no longer remembers, read from the mined call.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { decodeEventLog, decodeFunctionData, encodeEventTopics, erc20Abi, getAddress, keccak256, numberToHex, pad, parseAbi, type Hex } from 'viem';
import { getClient } from '../lib/market/quote';
import { redis } from '../lib/server/redis';
import { getStock, STOCKS, USDC } from '../lib/stocks/tokens';
import { ETH_USD_FEED, ethToUsd, WETH_USDC_POOL } from '../lib/swap/ethPay';
import { decodeSwapCall, KYBER_ROUTER, swapFee } from '../lib/swap/swap';
import { BUILT_KEY, isCoinbaseSmartWallet, logSwap, routerCalls, type BuiltSwap, type SwapRecord } from '../lib/swap/swapLog';
import { walletId } from '../lib/swap/testWallets';
import { BUILDER_CODE_SUFFIX } from '../lib/wallet/builderCode';

const KYBER_PAYER = getAddress('0x8F10B468b06c6FD214B65F87778827F7D113f996');
const SWAPPED = parseAbi(['event Swapped(address sender, address srcToken, address dstToken, address dstReceiver, uint256 spentAmount, uint256 returnAmount)']);
const WINDOW = BigInt(50_000);
const BUSY = 5_000;
/** Over two hours: until then the real build is still remembered, and the site counts the trade by itself. */
const FRESH_BLOCKS = BigInt(40_000);
const file = process.argv[2];
const write = process.argv.includes('--write');
if (!file || file.startsWith('--')) throw new Error('give the list file first');
if (!redis) throw new Error('no store configured');
if (swapFee()) throw new Error('written for swaps with no fee');
const store = redis;
const client = getClient();
const suffix = BUILDER_CODE_SUFFIX.slice(2).toLowerCase();
const topic = (a: string) => pad(a as Hex, { size: 32 }).toLowerCase() as Hex;

async function tries<T>(what: string, run: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await run();
    } catch (err) {
      if (i === 5) throw new Error(`${what}: ${err instanceof Error ? err.message.slice(0, 200) : err}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
    }
  }
}
async function pool<T, R>(all: readonly T[], size: number, run: (one: T) => Promise<R>, name: string): Promise<R[]> {
  const out: R[] = new Array(all.length);
  let next = 0;
  let done = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < all.length) {
      const i = next++;
      out[i] = await run(all[i]);
      if (++done % 500 === 0) console.error(`${name}: ${done} of ${all.length}`);
    }
  }));
  return out;
}

/** Wallets (hashed) whose logged trades are all agent trades. */
const agents = new Set<string>();

interface Found {
  hash: Hex;
  n: number;
  at: string;
  wallet: string;
  symbol: string;
  side: 'buy' | 'sell';
  usd: number;
  tokens: string;
  build: BuiltSwap;
  /** keccak256 of the call as it was built, without the Builder Code. */
  id: Hex;
}

/** The transaction's swaps by our code that the log doesn't have; a reason for each that can't be added. */
async function missing(hash: Hex): Promise<{ found: Found[]; left: string[] }> {
  const [receipt, tx] = await Promise.all([tries('receipt', () => client.getTransactionReceipt({ hash })), tries('transaction', () => client.getTransaction({ hash }))]);
  if (receipt.status !== 'success') return { found: [], left: [] };
  const direct = tx.to !== null && getAddress(tx.to) === KYBER_ROUTER;
  // The same order and count as logSwap, so `n` is the record's own number.
  const calls = routerCalls(tx, receipt.logs).filter((c) => c.input.toLowerCase().endsWith(suffix));
  const found: Found[] = [];
  const left: string[] = [];
  if (!calls.length) return { found, left };
  const [done, ...records] = await store.mget<(SwapRecord | number | null)[]>(`swapdone:${hash}`, ...calls.map((_, n) => (direct ? `swap:${hash}` : `swap:${hash}:${n}`)));
  if (records.every((r) => r !== null)) return { found, left };
  const block = await tries('block', () => client.getBlock({ blockNumber: receipt.blockNumber }));
  const at = new Date(Number(block.timestamp) * 1000).toISOString();
  const events = receipt.logs.flatMap((l) => {
    if (getAddress(l.address) !== KYBER_ROUTER) return [];
    try {
      return [decodeEventLog({ abi: SWAPPED, data: l.data, topics: l.topics }).args];
    } catch {
      return [];
    }
  });
  for (const [n, call] of calls.entries()) {
    if (records[n] !== null) continue;
    const no = (why: string) => left.push(`${at} ${hash} #${n}: ${why}`);
    const swap = decodeSwapCall(call.input);
    if (!swap) {
      no('not a stock against USDC or ETH (a meme, or a token not tracked)');
      continue;
    }
    if (done !== null) {
      no('its transaction is already marked as logged');
      continue;
    }
    if (!direct && !(await tries('wallet', () => isCoinbaseSmartWallet(call.account, receipt.blockNumber, call.deployedBy ?? null)))) {
      no('not a genuine Coinbase wallet');
      continue;
    }
    const stock = getAddress(swap.stock.tokenAddress);
    const ran = events.find((e) => getAddress(e.sender) === call.account && getAddress(swap.side === 'buy' ? e.dstToken : e.srcToken) === stock && e.spentAmount === swap.amountIn && getAddress(e.dstReceiver) === call.account);
    if (!ran || swap.recipient !== call.account) {
      no('the router did not report this swap for this wallet');
      continue;
    }
    let usd = Number(swap.side === 'buy' ? ran.spentAmount : ran.returnAmount) / 10 ** USDC.decimals;
    if (swap.payWith === 'ETH') {
      // The build's Chainlink price is forgotten: Chainlink's own at that block is the same to a few cents in a hundred dollars.
      const [, answer] = (await tries('ETH price', () => client.readContract({ address: ETH_USD_FEED, abi: parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']), functionName: 'latestRoundData', blockNumber: receipt.blockNumber }))) as readonly bigint[];
      usd = ethToUsd(swap.amountIn, Number(answer) / 1e8);
    }
    const input = call.input.toLowerCase();
    found.push({
      hash, n, at, wallet: call.account, symbol: swap.stock.symbol, side: swap.side, usd, tokens: (swap.side === 'buy' ? ran.returnAmount : ran.spentAmount).toString(),
      id: keccak256(input.slice(0, input.length - suffix.length) as Hex),
      // Which panel built it isn't known any more: 'stock', the plain one, or an agent's when all of the wallet's logged trades are (that route opened on 2026-12-03).
      build: { account: call.account, symbol: swap.stock.symbol, side: swap.side, feeBps: 0, amountInUsd: usd, restored: true, source: at >= '2026-12-03' && agents.has(walletId(call.account)) ? 'x402' : 'stock', ...(swap.payWith === 'ETH' ? { payWith: 'ETH' as const } : {}) },
    });
  }
  return { found, left };
}

if (write) {
  const list = JSON.parse(readFileSync(file, 'utf8')) as Found[];
  const hashes = [...new Set(list.map((f) => f.hash))];
  let added = 0;
  for (const hash of hashes) {
    // Read again from the chain and the log: only what is still missing, and only what the list shows.
    const now = (await missing(hash)).found.filter((f) => list.some((l) => l.hash === hash && l.id === f.id && l.wallet === f.wallet && l.tokens === f.tokens));
    if (!now.length) {
      console.log('already logged, or no longer the same:', hash);
      continue;
    }
    // The list's own label (which wallets are agents' was read for it).
    for (const f of list.filter((l) => now.some((n) => n.id === l.id && n.hash === l.hash))) await store.set(BUILT_KEY(f.id), f.build, { ex: 600, nx: true });
    const r = await logSwap(hash);
    if (r.ok && !r.duplicate) added += r.records.length;
    console.log(r.ok ? `added ${r.records.length}` : `NOT added (${r.reason})`, hash);
  }
  console.log(`written: ${added} of ${list.length}`);
  process.exit(0);
}

if (existsSync(file)) throw new Error('that list exists already: give a new file');
const ids = await store.zrange<string[]>('swaps', 0, -1);
const logged = (await store.mget<(SwapRecord | null)[]>(...ids.map((id) => `swap:${id}`))).flatMap((r) => (r ? [r] : []));
for (const r of logged) if (logged.every((o) => o.wallet !== r.wallet || o.source === 'x402')) agents.add(r.wallet);
/** Our wallets: those in the log (it holds only their hash, so the address is read from one of each wallet's trades). */
const wallets = new Set<string>();
await pool([...new Map(logged.map((r) => [r.wallet, r])).values()], 4, async (r) => {
  const hash = r.hash.split(':')[0] as Hex;
  const [receipt, tx] = await Promise.all([tries('receipt', () => client.getTransactionReceipt({ hash })), tries('transaction', () => client.getTransaction({ hash }))]);
  const own = routerCalls(tx, receipt.logs).find((c) => walletId(c.account) === r.wallet);
  if (own) wallets.add(getAddress(own.account));
}, 'logged wallets');
const first = await client.getTransactionReceipt({ hash: logged.sort((a, b) => a.at - b.at)[0].hash.split(':')[0] as Hex });
const to = (await client.getBlockNumber()) - FRESH_BLOCKS;
// The public node keeps logs for some months only: start at the oldest block it still answers for, and say which.
const answers = async (block: bigint) => {
  for (let i = 0; i < 3; i++) {
    try {
      await client.request({ method: 'eth_getLogs', params: [{ address: USDC.address, topics: [pad('0x1', { size: 32 })], fromBlock: numberToHex(block), toBlock: numberToHex(block + BigInt(1)) }] });
      return true;
    } catch (err) {
      if (/archive/i.test(`${(err as Error).message} ${(err as { details?: string }).details}`)) return false;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  return false;
};
let from = first.blockNumber - BigInt(400_000);
if (!(await answers(from))) {
  let good = to;
  while (good - from > BigInt(20_000)) {
    const mid = (from + good) / BigInt(2);
    if (await answers(mid)) good = mid;
    else from = mid;
  }
  from = good + BigInt(20_000);
  console.log(`no logs before ${new Date(Number((await client.getBlock({ blockNumber: from })).timestamp) * 1000).toISOString().slice(0, 10)} on this node: older trades aren't checked`);
}
console.log(`log: ${logged.length} swaps, ${wallets.size} wallets; blocks ${from} to ${to}`);

const tokenGroups = Array.from({ length: Math.ceil(STOCKS.length / 10) }, (_, i) => STOCKS.slice(i * 10, i * 10 + 10).map((s) => s.tokenAddress));
const windows: { address: `0x${string}`[]; fromBlock: bigint; toBlock: bigint }[] = [];
for (const address of tokenGroups) for (let b = from; b <= to; b += WINDOW) windows.push({ address, fromBlock: b, toBlock: b + WINDOW - BigInt(1) < to ? b + WINDOW - BigInt(1) : to });
type Log = { topics: Hex[]; transactionHash: Hex };
async function logs(topics: (Hex | Hex[] | null)[], name: string): Promise<Log[]> {
  const read = async (w: (typeof windows)[number]): Promise<Log[]> => {
    try {
      return (await client.request({ method: 'eth_getLogs', params: [{ address: w.address, topics, fromBlock: numberToHex(w.fromBlock), toBlock: numberToHex(w.toBlock) }] })) as Log[];
    } catch (err) {
      // Too many in one window: halves. Anything else: again (tries).
      if (!/10,?000|too many|limit|size/i.test(String((err as Error).message)) || w.toBlock - w.fromBlock < BigInt(500)) throw err;
      const mid = (w.fromBlock + w.toBlock) / BigInt(2);
      return [...(await tries(name, () => read({ ...w, toBlock: mid }))), ...(await tries(name, () => read({ ...w, fromBlock: mid + BigInt(1) })))];
    }
  };
  return (await pool(windows, 6, (w) => tries(name, () => read(w)), name)).flat();
}
const [transfer] = encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer' });
const [approval] = encodeEventTopics({ abi: erc20Abi, eventName: 'Approval' });
const addressOf = (t: Hex) => getAddress(`0x${t.slice(26)}`);
const candidates = new Set<Hex>();
const NODE = 'https://base-rpc.publicnode.com';
/** Which of these transactions carry the Builder Code, read a hundred at a time. */
const ours = async (hashes: Hex[], name: string) => {
  const groups = Array.from({ length: Math.ceil(hashes.length / 100) }, (_, i) => hashes.slice(i * 100, i * 100 + 100));
  const mine = await pool(groups, 3, (group) => tries(name, async () => {
    const res = await fetch(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(group.map((hash, id) => ({ jsonrpc: '2.0', id, method: 'eth_getTransactionByHash', params: [hash] }))) });
    const rows = (await res.json()) as { result?: { hash: Hex; input: Hex } }[];
    if (!Array.isArray(rows) || rows.length !== group.length || rows.some((x) => !x.result)) throw new Error(`a batch came back incomplete (${res.status})`);
    return rows.flatMap((x) => (x.result!.input.toLowerCase().includes(suffix) ? [x.result!.hash.toLowerCase() as Hex] : []));
  }), name);
  return new Set(mine.flat());
};

/** Whoever made a call with our code in these transactions. A bundler's transaction holds strangers' operations too: never theirs. */
const addWallets = (hashes: Hex[]) => pool(hashes, 6, async (hash) => {
  const [receipt, tx] = await Promise.all([tries('receipt', () => client.getTransactionReceipt({ hash })), tries('transaction', () => client.getTransaction({ hash }))]);
  // A plain wallet's own approval, sent to the token itself.
  if (tx.to && STOCKS.some((s) => getAddress(s.tokenAddress) === getAddress(tx.to!)) && tx.input.toLowerCase().endsWith(suffix)) wallets.add(getAddress(tx.from));
  for (const c of routerCalls(tx, receipt.logs)) if (c.input.toLowerCase().endsWith(suffix)) wallets.add(getAddress(c.account));
}, 'our transactions');

const approvals = await logs([approval, null, topic(KYBER_ROUTER)], 'approvals');
const ourApprovals = await ours([...new Set(approvals.map((l) => l.transactionHash))], 'approval transactions');
await addWallets([...ourApprovals]);
console.log(`approvals of the router for a stock: ${approvals.length}, ours ${ourApprovals.size}; wallets now ${wallets.size}`);

const payouts = await logs([transfer, topic(KYBER_PAYER)], 'payouts');
const byBuyer = new Map<string, Set<Hex>>();
for (const l of payouts) byBuyer.set(addressOf(l.topics[2]), (byBuyer.get(addressOf(l.topics[2])) ?? new Set<Hex>()).add(l.transactionHash));
const busy = [...byBuyer].filter(([a, txs]) => txs.size > BUSY && !wallets.has(a));
const toRead = [...new Set([...byBuyer].filter(([, txs]) => txs.size <= BUSY).flatMap(([, txs]) => [...txs]))];
console.log(`payouts: ${payouts.length} to ${byBuyer.size} addresses; ${busy.length} busy ones left out; ${toRead.length} transactions to read`);
if (process.argv.includes('--count')) process.exit(0);
const ourBuys = await ours(toRead, 'buy transactions');
await addWallets([...ourBuys]);
ourBuys.forEach((h) => candidates.add(h));
console.log(`with our code: ${ourBuys.size}; wallets now ${wallets.size}`);

const own = [...wallets].map(topic);
for (const topics of [[transfer, own], [transfer, null, own]]) for (const l of await logs(topics, 'our wallets’ transfers')) candidates.add(l.transactionHash);
if (candidates.size > 50_000) throw new Error(`${candidates.size} transactions to check: some wallet here isn't a person's`);
const checked = await pool([...candidates], 6, missing, 'checked');
const found = checked.flatMap((c) => c.found).sort((a, b) => (a.at < b.at ? -1 : 1));
writeFileSync(file, JSON.stringify(found, null, 1));
console.log(`\nour wallets’ transactions looked at: ${candidates.size}\nmissing from the log: ${found.length}`);
for (const f of found) console.log(f.at.slice(0, 16), f.wallet, f.side.padEnd(4), f.symbol.padEnd(6), `$${f.usd.toFixed(f.usd < 1 ? 4 : 2)}`.padStart(9), (Number(f.tokens) / 10 ** (getStock(f.symbol)?.decimals ?? 18)).toPrecision(6), f.build.payWith ?? '', f.build.source, f.hash);
// The code is public: the owner looks at every wallet before anything is written.
for (const a of new Set(found.map((f) => f.wallet))) console.log(a, `${found.filter((f) => f.wallet === a).length} missing, ${logged.filter((r) => r.wallet === walletId(a)).length} logged,`, (await store.exists(`agenttrade:declared:${a.toLowerCase()}`)) ? 'has used agent trades' : 'never used agent trades');
const left = checked.flatMap((c) => c.left).sort();
if (left.length) console.log(`\nleft alone: ${left.length}\n${left.join('\n')}`);
console.log(`\ndry run, nothing written; the list is in ${file}`);
