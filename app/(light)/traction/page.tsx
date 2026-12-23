// /traction (2026-11-21): what people actually signed through Afterbook. Every swap counted was found
// onchain carrying Afterbook's Builder Code and matched to a swap Afterbook's server built (lib/swap/swapLog.ts);
// Afterbook's own test wallets are left out and the page says how many. Numbers come from the data cache,
// refreshed at most hourly (lib/swap/traction.ts).
import Link from 'next/link';
import { getTraction, type WalletCounts } from '@/lib/swap/traction';
import type { SwapSource, SwapStats } from '@/lib/swap/swapLog';
import { usd } from '@/lib/format';
import { shareMetadata } from '@/lib/share/shareMeta';
import type { PaidCall } from '@/lib/server/x402Ledger';

export const dynamic = 'force-dynamic';

export const metadata = shareMetadata({
  title: 'Traction — Afterbook',
  description: 'Swaps signed through Afterbook on Base, each found onchain with its Builder Code, test wallets left out.',
  path: '/traction',
  card: { page: 'home' },
});

const SOURCES: { key: SwapSource; label: string; note: string }[] = [
  { key: 'x402', label: 'Signed by an agent’s own wallet', note: 'An agent paid for a checked trade over x402 (/api/v1/x402/trade), and its own wallet signed and sent it' },
  { key: 'agent', label: 'From an agent’s plan link', note: 'An agent made a plan (free over MCP, or paid over x402); a person opened its link and signed' },
  { key: 'telegram', label: 'From the Telegram bot', note: 'A person asked the bot for a plan with /plan, opened its link and signed' },
  { key: 'plan', label: 'Trade plan', note: '/plan, checked by the code, signed by the person' },
  { key: 'rule', label: 'Stock rules', note: 'A recurring buy, signed on each run' },
  { key: 'basket', label: 'Baskets', note: 'Several stocks in one go (/build and Describe a basket)' },
  { key: 'stock', label: 'Single stock', note: 'The swap on the home page and stock pages' },
  { key: 'meme', label: 'Memestocks', note: 'Base memes priced in stock tokens' },
];

const PAID_ROUTES: { key: PaidCall['route']; label: string }[] = [
  { key: 'plan', label: 'Trade plan' },
  { key: 'basket', label: 'Basket' },
  { key: 'loan-health', label: 'Loan health' },
  { key: 'liquidation-capacity', label: 'Liquidation capacity' },
  { key: 'lp-range', label: 'LP range' },
  { key: 'history', label: 'Gap history' },
  { key: 'open-gaps', label: 'Gaps at the open' },
  { key: 'gap-alerts', label: 'Gap alerts' },
  { key: 'quote', label: 'Quote' },
  { key: 'tape', label: 'Tape' },
  { key: 'execute-link', label: 'Trade link' },
  { key: 'trade', label: 'Agent trade' },
  { key: 'other', label: 'Other' },
];

// Definitions sit under each label, shown on phones too.
const WALLET_ROWS: { label: string; note: string; value: (w: WalletCounts) => number }[] = [
  { label: 'Wallets, 30 days', note: 'Signed at least one swap', value: (w) => w.month.wallets },
  { label: 'New', note: 'First swap in the last 30 days', value: (w) => w.month.new },
  { label: 'Returning', note: 'First swap more than 30 days ago', value: (w) => w.month.returning },
  { label: 'Wallets, all time', note: 'Signed at least one swap', value: (w) => w.all.wallets },
  { label: 'Came back, all time', note: 'Signed on two or more days', value: (w) => w.all.cameBack },
];

const date = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const num = (n: number) => n.toLocaleString('en-US');

function Totals({ s, title }: { s: SwapStats; title: string }) {
  return (
    <>
      <h2>{title}</h2>
      <div className="stat-grid traction-grid">
        <div className="stat-card">
          <div className="stat-value">{num(s.swaps)}</div>
          <div className="stat-label">Swaps signed</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{usd(s.volumeUsd, 0)}</div>
          <div className="stat-label">Volume</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{num(s.traders)}</div>
          <div className="stat-label">Wallets</div>
        </div>
      </div>
    </>
  );
}

export default async function TractionPage() {
  const t = await getTraction().catch(() => null);
  return (
    <main>
      <header className="top">
        <h1>Traction</h1>
      </header>
      <p className="geo-note" style={{ marginTop: 0 }}>
        What people signed through Afterbook on Base. Each swap here was found onchain carrying Afterbook&apos;s Builder Code and matched to a
        swap Afterbook&apos;s server built and checked; Afterbook&apos;s own test wallets are left out.
      </p>

      {!t ? (
        <section className="panel">
          <p className="geo-note geo-note-blocked">The numbers couldn&apos;t be read just now. Try again in a while.</p>
        </section>
      ) : (
        <>
          <section className="panel">
            <Totals s={t.month} title="Last 30 days" />
          </section>
          <section className="panel">
            <Totals s={t.all} title={t.sinceMs ? `Since ${date(t.sinceMs)}` : 'All time'} />
          </section>

          <section className="panel">
            <h2>New and returning wallets</h2>
            <p className="geo-note" style={{ marginTop: 0 }}>
              Agents are wallets that signed a trade from Afterbook&apos;s paid trade route themselves. Everyone else is counted under people,
              including a person who signed from an agent&apos;s plan link. A wallet that did both is counted once in each.
            </p>
            <table className="traction-table traction-wallets">
              <thead>
                <tr>
                  <th scope="col">Count</th>
                  <th scope="col">People</th>
                  <th scope="col">Agents</th>
                </tr>
              </thead>
              <tbody>
                {WALLET_ROWS.map((row) => (
                  <tr key={row.label}>
                    <th scope="row">
                      {row.label}
                      <span className="traction-when">{row.note}</span>
                    </th>
                    <td>{num(row.value(t.wallets.people))}</td>
                    <td>{num(row.value(t.wallets.agents))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="panel">
            <h2>Where the swaps came from</h2>
            <div className="traction-scroll">
              <table className="traction-table">
                <thead>
                  <tr>
                    <th scope="col">From</th>
                    <th scope="col">Swaps, 30 days</th>
                    <th scope="col">Swaps, all</th>
                    <th scope="col">Volume, all</th>
                  </tr>
                </thead>
                <tbody>
                  {SOURCES.map((src) => (
                    <tr key={src.key}>
                      <th scope="row">
                        {src.label}
                        <span className="traction-note">{src.note}</span>
                      </th>
                      <td>{num(t.month.bySource[src.key].swaps)}</td>
                      <td>{num(t.all.bySource[src.key].swaps)}</td>
                      <td>{usd(t.all.bySource[src.key].volumeUsd, 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Buys paid with ETH (2026-12-13), shown once there are any. */}
            {t.all.ethBuys.swaps > 0 && (
              <p className="geo-note">
                Buys paid with ETH: <strong>{num(t.month.ethBuys.swaps)}</strong> in 30 days, <strong>{num(t.all.ethBuys.swaps)}</strong> in all (
                {usd(t.all.ethBuys.volumeUsd, 0)}, {num(t.all.ethBuys.traders)} {t.all.ethBuys.traders === 1 ? 'wallet' : 'wallets'}).
              </p>
            )}
          </section>

          {t.agentSwaps.length > 0 && (
            <section className="panel">
              <h2>Latest trades signed by agents</h2>
              <p className="geo-note" style={{ marginTop: 0 }}>
                Each was built by Afterbook&apos;s paid trade route for the agent&apos;s own wallet, signed and sent by that wallet, and found onchain
                with Afterbook&apos;s Builder Code, whether or not the agent reported it. Check any of them on Basescan.
              </p>
              <div className="traction-scroll">
                <table className="traction-table traction-agent-swaps">
                  <thead>
                    <tr>
                      <th>Trade (date, UTC)</th>
                      <th>Size</th>
                      <th>Transaction</th>
                    </tr>
                  </thead>
                  <tbody>
                    {t.agentSwaps.map((s, i) => (
                      <tr key={`${s.tx}-${i}`}>
                        <th scope="row">
                          {s.side === 'buy' ? 'Bought' : 'Sold'} {s.symbol}
                          <span className="traction-when">{date(s.at)}</span>
                        </th>
                        <td>{usd(s.usd, 2)}</td>
                        <td className="traction-tx">
                          <a className="emph-link" href={`https://basescan.org/tx/${s.tx}`} target="_blank" rel="noopener noreferrer">
                            {s.tx.slice(0, 8)}…&nbsp;<span className="ext-arrow">↗</span>
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="panel">
            <h2>Plan links</h2>
            <p className="geo-note" style={{ marginTop: 0 }}>
              Agents make a checked plan, free over MCP or paid over x402 in USDC on Base, and get a link; people can also ask the Telegram bot for
              one with /plan. A person opens the link on Afterbook and signs each buy in their own wallet.
            </p>
            <p className="geo-note">
              Swaps signed from an agent&apos;s plan link: <strong>{num(t.all.bySource.agent.swaps)}</strong> ({usd(t.all.bySource.agent.volumeUsd, 0)}). From a
              Telegram /plan link, counted apart: <strong>{num(t.all.bySource.telegram.swaps)}</strong> ({usd(t.all.bySource.telegram.volumeUsd, 0)}).
            </p>
          </section>

          {t.paid && (
            <section className="panel">
              <h2>Paid agent calls</h2>
              <p className="geo-note" style={{ marginTop: 0 }}>
                Calls to Afterbook&apos;s paid routes, each paid in USDC on Base over x402 and settled onchain; one payment, one call.
              </p>
              <div className="stat-grid traction-grid">
                <div className="stat-card">
                  <div className="stat-value">{num(t.paid.month.calls)}</div>
                  <div className="stat-label">Paid calls, 30 days</div>
                </div>
                <div className="stat-card">
                  <div className="stat-value">{num(t.paid.all.calls)}</div>
                  <div className="stat-label">Paid calls, all</div>
                </div>
                <div className="stat-card">
                  <div className="stat-value">{usd(t.paid.all.usdc, 2)}</div>
                  <div className="stat-label">USDC paid, all</div>
                </div>
              </div>
              {t.paid.all.calls > 0 && (
                <div className="traction-scroll">
                  <table className="traction-table">
                    <thead>
                      <tr>
                        <th>Route</th>
                        <th className="num">Calls, 30 days</th>
                        <th className="num">Calls, all</th>
                        <th className="num">USDC, all</th>
                      </tr>
                    </thead>
                    <tbody>
                      {PAID_ROUTES.filter((r) => t.paid!.all.byRoute[r.key]).map((r) => (
                        <tr key={r.key}>
                          <th scope="row">{r.label}</th>
                          <td className="num">{num(t.paid!.month.byRoute[r.key]?.calls ?? 0)}</td>
                          <td className="num">{num(t.paid!.all.byRoute[r.key]!.calls)}</td>
                          <td className="num">{usd(t.paid!.all.byRoute[r.key]!.usdc, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="geo-note">
                <Link prefetch={false} href="/agents" className="page-link">
                  How agents use Afterbook<span className="arrow">→</span>
                </Link>
              </p>
            </section>
          )}

          <p className="geo-note">
            Left out as Afterbook&apos;s own tests: {num(t.all.testsLeftOut?.swaps ?? 0)} swaps ({usd(t.all.testsLeftOut?.volumeUsd ?? 0, 0)}). A swap from a
            smart account counts only from a genuine Coinbase Smart Wallet (Base Account). Updated at most hourly.{' '}
            <Link prefetch={false} href="/more" className="emph-link">
              More
            </Link>
          </p>
        </>
      )}
    </main>
  );
}
