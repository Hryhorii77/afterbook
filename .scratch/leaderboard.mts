// Trading week standings (read-only): Dec 8 17:00 UTC to Dec 15 17:00 UTC, from the verified swap log.
// Counts stock buys and sells of $10+ from every source but memes; round trips count; the owner's test wallets left out.
import { getAddress, createPublicClient, http, type Hex } from 'viem';
import { base } from 'viem/chains';
import { swapRecords } from '../lib/swap/swapLog';
import { testWalletIds, walletId } from '../lib/swap/testWallets';

const FROM = Date.parse(process.env.FROM ?? '2026-12-08T17:00:00Z');
const TO = Math.min(Date.parse(process.env.TO ?? '2026-12-15T17:00:00Z'), Date.now());
const MIN_USD = Number(process.env.MIN_USD ?? 10);
const all = (await swapRecords(9)) ?? [];
const tests = testWalletIds();
const inWindow = all.filter((r) => r.at >= FROM && r.at < TO);
// Test wallets are ranked too, and marked, so a wallet wrongly listed as a test can't drop out unseen.
const counted = inWindow.filter((r) => r.source !== 'meme' && r.usd >= MIN_USD);
const by = new Map<string, { usd: number; n: number; buys: number; sells: number; sources: Set<string>; hashes: string[] }>();
for (const r of counted) {
  const w = by.get(r.wallet) ?? { usd: 0, n: 0, buys: 0, sells: 0, sources: new Set(), hashes: [] };
  w.usd += r.usd; w.n++; r.side === 'buy' ? w.buys++ : w.sells++; w.sources.add(r.source ?? 'stock'); w.hashes.push(r.hash.split(':')[0]);
  by.set(r.wallet, w);
}
// The log keeps only a hashed wallet id: find the address in one of its transactions (sender, or any address in the logs).
const c = createPublicClient({ chain: base, transport: http('https://base-rpc.publicnode.com') });
async function addressOf(id: string, hash: string): Promise<string> {
  const [tx, rc] = await Promise.all([c.getTransaction({ hash: hash as Hex }), c.getTransactionReceipt({ hash: hash as Hex })]);
  const cands = new Set<string>([tx.from, ...(tx.to ? [tx.to] : [])]);
  for (const l of rc.logs) {
    cands.add(l.address);
    for (const t of l.topics.slice(1)) if (t && /^0x0{24}/.test(t)) cands.add('0x' + t.slice(26));
    for (let i = 2; i + 64 <= l.data.length; i += 64) { const w = l.data.slice(i, i + 64); if (/^0{24}/.test(w)) cands.add('0x' + w.slice(24)); }
  }
  for (const a of cands) { try { if (walletId(a) === id) return getAddress(a); } catch {} }
  return `(id ${id})`;
}
const rows = [...by].sort((a, b) => b[1].usd - a[1].usd);
console.log(`Window ${new Date(FROM).toISOString()} → ${new Date(TO).toISOString()}${TO < Date.parse('2026-12-15T17:00:00Z') ? ' (still running)' : ''}`);
console.log(`Logged swaps in window: ${inWindow.length}; counted (stocks, $${MIN_USD}+): ${counted.length}; wallets: ${rows.length}`);
console.log(`Left out: ${inWindow.filter((r) => r.source === 'meme').length} meme, ${inWindow.filter((r) => r.source !== 'meme' && r.usd < MIN_USD).length} under $${MIN_USD}`);
let rank = 0;
for (const [id, w] of rows) {
  rank++;
  console.log(`${rank}. ${await addressOf(id, w.hashes[0])}  $${w.usd.toFixed(2)}  ${w.n} trades (${w.buys} buys, ${w.sells} sells)  via ${[...w.sources].join(',')}${tests.has(id) ? '  [listed as a test wallet]' : ''}`);
}
