import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SymbolTile } from '@/app/components/ui/SymbolTile';
import { SessionPill } from '@/app/components/ui/SessionPill';
import { ShareButton } from '@/app/components/ui/ShareButton';
import { BasketRunProvider } from '@/app/components/baskets/BasketRun';
import { BasketPicker } from '@/app/components/baskets/BasketPicker';
import { getTape } from '@/lib/market/tape';
import { isLiquid, NO_MARKET_LABEL, noMarketText } from '@/lib/market/liquidity';
import { STOCKS, getStock } from '@/lib/stocks/tokens';
import { parseSpec, formatSpec, basketLabel, basketGapBp, basketReferenceLabel, legGapBp } from '@/lib/build/customBasket';
import { getBasketCost, MAX_COST_BP } from '@/lib/build/basketCost';
import { bp, usd, usdCompact, gapVsText, bpClass, formatNextOpen } from '@/lib/format';
import { shareMetadata } from '@/lib/share/shareMeta';
import { basketShareText } from '@/lib/share/shareText';
import { getGeoInfo } from '@/lib/server/geo';
import { BasketBuySection } from '@/app/components/baskets/BasketBuySection';

// Live tape and pool reads on every request (each cached 20–60s
// underneath), same as /today and /borrow.
export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ spec: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const legs = parseSpec((await params).spec);
  if (!legs) return {};
  const spec = formatSpec(legs);
  return shareMetadata({
    title: `${basketLabel(legs)} — Afterbook basket`,
    description: `How far this basket of Base tokenized stocks (${basketLabel(legs)}) trades from the cash market, and what it costs to buy onchain.`,
    path: `/build/${spec}`,
    card: { page: 'build', spec },
    searchParams: await searchParams,
  });
}

export default async function BuildPage({ params }: PageProps) {
  const { spec } = await params;
  const legs = parseSpec(spec);
  if (!legs) notFound();
  const canonical = formatSpec(legs);

  const [tape, cost, geo] = await Promise.all([getTape().catch(() => null), getBasketCost(legs).catch(() => null), getGeoInfo()]);
  const state = tape?.session.state ?? 'open';
  const rows = tape?.rows ?? [];
  const gap = tape ? basketGapBp(legs, rows, state) : null;
  const reference = tape ? basketReferenceLabel(legs, rows, state) : 'the cash price';
  const marketOpen = state === 'open';
  // A stock without a real market can't be bought, so the basket has no gap, no cost and no buy.
  const emptyLegs = legs.filter((l) => rows.find((r) => r.symbol === l.symbol)?.noMarket);
  const emptyLeg = emptyLegs[0];

  const symbols = [...STOCKS]
    .map((s) => {
      const row = rows.find((r) => r.symbol === s.symbol);
      return { symbol: s.symbol, thin: row ? !isLiquid(row) : false, depth: row?.depthUsd ?? 0 };
    })
    .sort((a, b) => Number(a.thin) - Number(b.thin) || b.depth - a.depth)
    .map(({ symbol, thin }) => ({ symbol, thin }));

  const shareText = basketShareText(legs, gap, reference);

  return (
    <BasketRunProvider>
    <main>
      <header className="top">
        <h1>Build a basket</h1>
      </header>
      <p className="geo-note" style={{ marginTop: 0 }}>
        Pick 2 to 4 of the tokenized stocks and how much of each. See how far the basket trades from the cash market on
        Base (onchain), what it would cost to buy, and buy or sell it from your own wallet, one swap per stock.
      </p>

      <section className="panel gap-hero today-hero">
        <div className="today-top">
          <div className="sym-cell-text">
            <span className="today-id-label">Your basket</span>
            {/* Each leg stays whole ("GOOGLc 33%"), and the line wraps between legs on phones (review, 2026-11-26). */}
            <span className="symbol basket-legs">
              {legs.map((l, i) => (
                // A space between legs is where the line may wrap; the dot ends the leg before it, so a wrapped line
                // never starts with one.
                <span key={l.symbol}>
                  {i > 0 && ' '}
                  <span className="basket-leg">
                    {l.symbol} {l.weightPct}%{i < legs.length - 1 && ' ·'}
                  </span>
                </span>
              ))}
            </span>
          </div>
          {tape && <SessionPill state={tape.session.state} label={tape.session.label} nyTime={tape.session.nyTime} />}
        </div>

        <div className="today-stats">
          <div className="stat-card stat-card-hero">
            <div className="stat-label" style={{ marginTop: 0 }}>
              Onchain price vs cash price
            </div>
            <div className={`today-stat-value ${bpClass(gap)}`}>{bp(gap)}</div>
            <div className="stat-label">
              {gap == null
                ? emptyLeg ? `${noMarketText(emptyLeg.symbol)}.` : 'One of these stocks has no reading yet.'
                : `Onchain this basket is ${gapVsText(gap)} ${reference}.`}
              {!marketOpen && tape ? ` Cash reopens ${formatNextOpen(tape.session.nextOpenIso)}.` : ''} 100 bp = 1%.
            </div>
          </div>
          {cost && !emptyLeg && (
            <>
              <div className="stat-card">
                <div className="stat-value">{cost.points[1].costBp.toFixed(1)} bp</div>
                <div className="stat-label">Cost to buy {usdCompact(cost.points[1].usd)} of it, fees included</div>
              </div>
              <div className="stat-card">
                <div className="stat-value">
                  {cost.maxIsLowerBound ? '> ' : ''}
                  {usdCompact(cost.maxUsdUnderCap)}
                </div>
                <div className="stat-label">Largest buy under {MAX_COST_BP / 100}% total cost</div>
              </div>
            </>
          )}
        </div>

        <div className="hero-actions">
          <ShareButton
            path={`/build/${canonical}`}
            card={{ page: 'build', spec: canonical }}
            fileName={`afterbook-basket-${legs.map((l) => l.symbol).join('-')}.png`}
            text={shareText}
          />
        </div>
      </section>

      <section className="panel" id="buy">
        <h2>Buy or sell it</h2>
        <BasketBuySection
          key={canonical}
          legs={legs}
          stocks={legs.map((l) => { const st = getStock(l.symbol)!; return { symbol: st.symbol, decimals: st.decimals, tokenAddress: st.tokenAddress }; })}
          geo={geo}
          emptySymbols={emptyLegs.map((l) => l.symbol)}
        />
      </section>

      <section className="panel">
        <h2>Change it</h2>
        <BasketPicker key={canonical} symbols={symbols} initial={legs} />
      </section>

      <section className="panel">
        <h2>The stocks in it</h2>
        <div className="weight-grid">
          {legs.map((leg) => {
            const stock = getStock(leg.symbol)!;
            const row = rows.find((r) => r.symbol === leg.symbol);
            const legGap = row ? legGapBp(row, state) : null;
            const legCost = cost?.legsAtMid.find((l) => l.symbol === leg.symbol);
            return (
              <div className="weight-card" key={leg.symbol}>
                <div className="weight-card-top">
                  <SymbolTile cashTicker={stock.cashTicker} />
                  <div className="sym-cell-text">
                    <span className="symbol">{stock.symbol}</span>
                    <span className="symbol-name" title={stock.name}>
                      {stock.name}
                    </span>
                  </div>
                </div>
                <div className="weight-pct">{leg.weightPct}%</div>
                <div className="weight-bar" aria-hidden="true">
                  <span style={{ width: `${leg.weightPct}%` }} />
                </div>
                <div className="weight-meta">
                  <span>Gap</span>
                  <span className={bpClass(legGap)}>{bp(legGap)}</span>
                </div>
                <div className="weight-meta">
                  <span>Adds to basket gap</span>
                  <span>{legGap == null ? '—' : bp((legGap * leg.weightPct) / 100)}</span>
                </div>
                <div className="weight-meta">
                  <span>Onchain price</span>
                  <span>{row?.noMarket ? NO_MARKET_LABEL : usd(row?.onchainMidUsd ?? null)}</span>
                </div>
                {legCost && !emptyLeg && (
                  <div className="weight-meta">
                    <span>Cost of its {usdCompact(legCost.usd)}</span>
                    <span>{legCost.costBp.toFixed(1)} bp</span>
                  </div>
                )}
                <div className="weight-meta">
                  <Link className="emph-link" href={`/${stock.symbol}#lot-lab`}>
                    Size it in the trade calculator
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {cost && !emptyLeg && (
        <section className="panel">
          <h2>What it costs to buy</h2>
          <div className="stat-grid" style={{ marginTop: 0 }}>
            {cost.points.map((p) => (
              <div className="stat-card" key={p.usd}>
                <div className="stat-value">
                  {p.exhaustedWindow ? '> ' : ''}
                  {p.costBp.toFixed(1)} bp
                </div>
                <div className="stat-label">To buy {usdCompact(p.usd)} of the basket</div>
              </div>
            ))}
          </div>
          <p className="geo-note">
            The cost is how far your average price would sit above the onchain price, including each pool&apos;s fee (0.01–0.05%),
            with each stock&apos;s share of the money walked through that pool&apos;s real liquidity right now. It does not
            include network gas, and prices move between now and when you trade.
          </p>
        </section>
      )}

      <section className="panel">
        <h2>Good to know</h2>
        <ul className="geo-note">
          <li>
            The basket gap is the weighted average of each stock&apos;s gap. It tells you whether the basket is cheap or
            dear on-chain compared with the stock market, not whether it is a good buy.
          </li>
          <li>
            Buying here is a one-off: each stock lands in your wallet and nothing rebalances it afterwards. For a basket that is
            bought and rebalanced for you, see{' '}
            <Link className="emph-link" href="/baskets">
              Baskets
            </Link>
            .
          </li>
          <li>Not advice. Coinbase&apos;s stock tokens are not available to people in the United States.</li>
        </ul>
      </section>
    </main>
    </BasketRunProvider>
  );
}
