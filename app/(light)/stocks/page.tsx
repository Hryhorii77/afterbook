import type { Metadata } from 'next';
import Link from 'next/link';
import { StockDirectory } from '@/app/components/markets/StockDirectory';
import { getStockDirectory } from '@/lib/stocks/stockDirectory';
import { getTape } from '@/lib/market/tape';
import { getLiquidBar } from '@/lib/market/liquidityBar';
import { LIQUID_BAR_USD } from '@/lib/market/liquidLabel';
import { LIQUID_DEPTH_THRESHOLD_USD } from '@/lib/market/liquidity';
import { usdCompact } from '@/lib/format';
import { shareMetadata } from '@/lib/share/shareMeta';

// Rendered per request (the tape's live depth for tracked rows, cached 20 s underneath). Coinbase's
// list and the daily pool snapshot are each cached an hour and the market data five minutes, so the page costs
// one chain multicall every five minutes for untracked tokens and at most one Redis request an hour.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = shareMetadata({
  title: 'Every tokenized stock on Base — Afterbook',
  description:
    "Every tokenized stock Coinbase issues on Base, with its contract and how deep its onchain pool is. Afterbook tracks the ones deep enough for a real price gap.",
  path: '/stocks',
  card: { page: 'home' },
});

/** The depth an untracked pool needs before it is worth adding (the discovery job's snippet line). */
const ADD_AT_USD = 250_000;

export default async function StocksPage() {
  const tape = await getTape().catch(() => null);
  const trackedDepth = Object.fromEntries((tape?.rows ?? []).map((r) => [r.symbol, r.depthUsd]));
  // Only multipliers really read: the tape falls back to 1 when it can't, and says so.
  const trackedRatio = Object.fromEntries((tape?.rows ?? []).flatMap((r) => (r.multiplierRead && r.multiplier ? [[r.symbol, r.multiplier]] : [])));
  const [dir, bar] = await Promise.all([getStockDirectory(trackedDepth, trackedRatio), getLiquidBar()]);
  const tracked = dir?.rows.filter((r) => r.status === 'tracked').length ?? 0;
  const deepestOther = dir?.rows.find((r) => r.status === 'pool' && r.depthUsd != null);
  const checked = dir?.checkedAt ? new Date(dir.checkedAt).toISOString().slice(0, 10) : null;

  return (
    <main>
      <header className="top">
        <h1>Every tokenized stock on Base</h1>
      </header>
      {!dir ? (
        <section className="panel">
          <p className="geo-note">Coinbase&apos;s list of tokenized stocks is unavailable right now. Try again shortly.</p>
        </section>
      ) : (
        <>
          <p className="geo-note" style={{ marginTop: 0 }}>
            Coinbase issues {dir.rows.length} tokenized stocks on Base. Afterbook tracks the {tracked} with a USDC pool on Aero
            deep enough for the gap to the stock market to mean something
            {deepestOther?.depthUsd != null && (
              <>
                ; the deepest of the rest holds {usdCompact(deepestOther.depthUsd)} ({deepestOther.symbol})
              </>
            )}
            . In pools that small one ordinary trade moves the price, so the &ldquo;gap&rdquo; would be noise; a stock joins the
            tape once its pool passes about {usdCompact(ADD_AT_USD)}.
          </p>
          <section className="panel">
            <StockDirectory rows={dir.rows} liquid={bar?.rows ?? null} />
            <p className="geo-note">
              Depth is the real value held in the stock&apos;s USDC pool (Aero or Aerodrome): live for tracked stocks (under{' '}
              {usdCompact(LIQUID_DEPTH_THRESHOLD_USD)} shows as a thin book on the tape), checked once a day for the rest
              {checked && <> (last {checked})</>}. Price is for one share, like the rest of the site; if we
              can&apos;t read how many shares a token stands for, it is marked &ldquo;per token&rdquo;. Price and 24h move are from
              one of the token&apos;s pools on Base, and the volume adds up its pools on every exchange there (up to 30; via
              Dexscreener, refreshed every few minutes). &ldquo;On Base&rdquo; is the value of all its tokens in circulation on
              Base, not the company&apos;s or fund&apos;s market cap. Memes are the verified ones on{' '}
              <Link prefetch={false} href="/memes" className="emph-link">
                Memestocks
              </Link>
              . Coinbase&apos;s stock tokens are not available to people in the United States.
            </p>
            <p className="geo-note">
              &ldquo;Liquid&rdquo; on a tracked stock means its pool stayed at or above {usdCompact(LIQUID_BAR_USD)} at its
              five-minute readings over the last 72 hours (at least 80% of them read; worked out once a day); &ldquo;Thin&rdquo; means
              it dipped below at least once, and the lowest reading is shown. A pool that only looks deep sometimes, because
              liquidity is added and pulled, counts as thin. &ldquo;Measuring&rdquo; means there aren&apos;t 72 hours of readings yet.
            </p>
          </section>
        </>
      )}

      <p className="geo-note">
        <Link prefetch={false} href="/memes" className="page-link">
          Memes traded against these stocks<span className="arrow">→</span>
        </Link>
      </p>
      <p className="geo-note">
        <Link prefetch={false} href="/markets" className="page-link">
          Open the Tape<span className="arrow">→</span>
        </Link>
      </p>
    </main>
  );
}
