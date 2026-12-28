// One-off (2026-12-28, plan task 9): fills in `tokens` on swaps logged before it was kept, read from each transaction's own
// receipt, and `paidStock` on memes bought with a stock, and lists every stock swap under its wallet. Safe to run twice.
// Run it right after the deploy that keeps `tokens`: until then an older
// buy is missing from its wallet's list, and a profit can be wrong. It only reads unless given --write.
//   npx tsx --conditions=react-server scripts/backfill-swap-tokens.mts [--write]     (with the site's environment loaded)
import { decodeEventLog, getAddress, parseAbi, type Hex } from 'viem';
import { getClient } from '../lib/market/quote';
import { redis } from '../lib/server/redis';
import { getStock, STOCKS, USDC } from '../lib/stocks/tokens';
import { KYBER_ROUTER } from '../lib/swap/swap';
import { indexForWallet, type SwapRecord } from '../lib/swap/swapLog';
import { walletId } from '../lib/swap/testWallets';

const write = process.argv.includes('--write');
const SWAPPED = parseAbi(['event Swapped(address sender, address srcToken, address dstToken, address dstReceiver, uint256 spentAmount, uint256 returnAmount)']);
const count = { swaps: 0, memes: 0, memesPaidWithStock: 0, had: 0, filled: 0, unclear: 0 };

if (!redis) throw new Error('no store configured');
const ids = await redis.zrange<string[]>('swaps', 0, -1);
/** Router events already given to a swap of the same transaction (a basket holds several). */
const used = new Set<string>();
for (const id of ids) {
  const record = await redis.get<SwapRecord>(`swap:${id}`);
  if (!record) continue;
  count.swaps++;
  if (record.source === 'meme') {
    count.memes++;
    let paidStock = record.paidStock;
    if (!paidStock) {
      const receipt = await getClient().getTransactionReceipt({ hash: id.split(':')[0] as Hex });
      const mine = receipt.logs.flatMap((l) => {
        if (getAddress(l.address) !== KYBER_ROUTER) return [];
        try {
          const { args: a } = decodeEventLog({ abi: SWAPPED, data: l.data, topics: l.topics });
          return walletId(a.sender) === record.wallet ? [a] : [];
        } catch {
          return [];
        }
      });
      const stock = mine.length === 1 && STOCKS.find((s) => getAddress(s.tokenAddress) === getAddress(mine[0].srcToken));
      if (mine.length !== 1) {
        count.unclear++;
        console.log('left alone:', id.slice(0, 12), record.symbol, `${mine.length} matching events`);
      }
      if (stock) {
        paidStock = { symbol: stock.symbol, tokens: mine[0].spentAmount.toString() };
        if (write) await redis.set(`swap:${id}`, { ...record, paidStock }, { keepTtl: true, xx: true });
      }
    }
    if (paidStock) {
      count.memesPaidWithStock++;
      if (write) await indexForWallet({ ...record, paidStock }, id);
    }
    continue;
  }
  if (record.tokens) count.had++;
  else {
    const token = getAddress(getStock(record.symbol)?.tokenAddress ?? '0x0000000000000000000000000000000000000000');
    const receipt = await getClient().getTransactionReceipt({ hash: id.split(':')[0] as Hex });
    const mine = receipt.logs.flatMap((l) => {
      if (getAddress(l.address) !== KYBER_ROUTER || used.has(`${id.split(':')[0]}:${l.logIndex}`)) return [];
      try {
        const { args: a } = decodeEventLog({ abi: SWAPPED, data: l.data, topics: l.topics });
        if (walletId(a.sender) !== record.wallet || getAddress(record.side === 'buy' ? a.dstToken : a.srcToken) !== token) return [];
        const usdc = record.side === 'buy' ? (getAddress(a.srcToken) === getAddress(USDC.address) ? a.spentAmount : null) : a.returnAmount;
        // The dollars must be this record's too (an ETH buy has none in the event).
        if (usdc !== null && Math.abs(Number(usdc) / 1e6 - record.usd) > 0.01) return [];
        return [{ key: `${id.split(':')[0]}:${l.logIndex}`, tokens: record.side === 'buy' ? a.returnAmount : a.spentAmount }];
      } catch {
        return [];
      }
    });
    if (mine.length !== 1) {
      count.unclear++;
      console.log('left alone:', id.slice(0, 12), record.symbol, record.side, `${mine.length} matching events`);
    } else {
      used.add(mine[0].key);
      count.filled++;
      if (write) await redis.set(`swap:${id}`, { ...record, tokens: mine[0].tokens.toString() }, { keepTtl: true, xx: true });
    }
  }
  if (write) await indexForWallet(record, id);
}
console.log(write ? 'written' : 'dry run, nothing written', count);
