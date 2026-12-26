'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type { TapeResult, TapeRow } from '@/lib/market/tape';
import type { GeoInfo } from '@/lib/server/geo';
import { STOCKS, getStock } from '@/lib/stocks/tokens';
import { TAPE_MAIN_DEPTH_USD } from '@/lib/market/liquidity';
import { bpClass, bpPct, usd } from '@/lib/format';
import { heroGapBp } from '@/lib/share/shareText';
import { SwapPanel } from '../swap/SwapPanel';
import { AUTO_PICK_HOLD } from '@/lib/agent/limits';
import { SymbolTile } from '../ui/SymbolTile';
import { EligibilityText } from '../ui/EligibilityText';
import { useLang } from '../layout/Lang';
import type { StockPriceKind } from '@/lib/i18n/en';

// The home page (owner, 2026-11-03, from an external review): one sentence on what the site is,
// the market's state, the five deepest stocks and one action card (Swap, Borrow, Lend). The tape,
// the calculators and each stock's history moved to /markets. Swap is a real in-app trade (the same
// SwapPanel and eligibility check as before); Borrow links to the in-app Aave loan on /borrow (and
// Morpho's own site); Lend links to the in-app Aave deposit on /borrow#lend-here (and Aave's site).

const TOP_N = 5;
const AAVE_URL = 'https://app.aave.com/';
const MORPHO_URL = 'https://app.morpho.org/base/borrow';

type CardTab = 'swap' | 'borrow' | 'lend';

/** The real stock's price the gap is measured against, and what it is. Labels come from the row's
 *  data (cashPriceType), never from the clock alone (CLAUDE.md). */
function stockReference(row: TapeRow, state: string): { usd: number | null; kind: StockPriceKind } {
  if (state === 'open') return { usd: row.cashLastUsd, kind: 'live' };
  const { cashPriceType } = row;
  if (!state.startsWith('closed') && (cashPriceType === 'pre-market' || cashPriceType === 'after-hours')) return { usd: row.cashLastUsd, kind: cashPriceType };
  return { usd: row.closeUsd ?? row.cashLastUsd, kind: 'close' };
}

function gapClass(gapBp: number | null): string {
  return bpClass(gapBp);
}

export default function TradeHome({
  initialTape,
  initialGeo,
  initialSymbol,
  lendApr,
}: {
  initialTape: TapeResult;
  initialGeo: GeoInfo;
  initialSymbol?: string;
  /** What lenders in Aave's Equities pool earn now (APR, before incentive programs); null if unread. */
  lendApr?: number | null;
}) {
  const { lang, t: strings } = useLang();
  const text = strings.home;
  const [tape, setTape] = useState(initialTape);
  const geo = initialGeo;
  /** The stock whose swap panel is preparing, approving or sending right now. */
  const swapping = useRef<string | null>(null);

  // Same 20 s refresh as the tape page; a failed fetch keeps the last good tape.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/tape');
        if (!res.ok) return;
        const next = (await res.json()) as TapeResult;
        if (!alive || !Array.isArray(next.rows) || next.rows.length === 0) return;
        // A refresh that misses the stock being swapped would replace its panel mid-buy: keep the last tape.
        if (swapping.current && !next.rows.some((r) => r.symbol === swapping.current)) return;
        setTape(next);
      } catch {
        // keep the last tape
      }
    };
    const id = setInterval(load, 20_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const state = tape.session.state;
  const rows = useMemo(() => [...tape.rows].sort((a, b) => (b.depthUsd ?? 0) - (a.depthUsd ?? 0)), [tape.rows]);
  const top = rows.slice(0, TOP_N);
  const liquid = rows.filter((r) => (r.depthUsd ?? 0) >= TAPE_MAIN_DEPTH_USD);
  const thin = rows.filter((r) => !liquid.includes(r));

  // Falls back to the deepest pool that isn't a new listing held out of automatic picks (AUTO_PICK_HOLD).
  const [symbol, setSymbol] = useState(() => initialSymbol ?? rows.find((r) => !AUTO_PICK_HOLD[r.symbol])?.symbol ?? STOCKS[0].symbol);
  const [tab, setTab] = useState<CardTab>('swap');
  const [eligible, setEligible] = useState(false);
  // Unticking the box closes the swap panel, so it is locked while a swap is with the wallet.
  const [swapBusy, setSwapBusy] = useState(false);
  const cardRef = useRef<HTMLElement>(null);

  // The prices and the swap below always describe the same stock: if a refresh drops the chosen
  // row, the card falls back to the first stock as a whole, never one stock's prices over another's swap.
  const chosen = tape.rows.find((r) => r.symbol === symbol);
  const row = chosen ?? top[0];
  const stock = row ? getStock(row.symbol) : undefined;
  const gap = row ? heroGapBp(row, tape.session) : null;
  const ref = row ? stockReference(row, state) : null;
  const unlocked = geo.nonUs === true && eligible;

  const buy = (sym: string) => {
    setSymbol(sym);
    setTab('swap');
    // On a phone the card sits under the list: bring it up. On desktop it is already beside it.
    if (window.matchMedia('(max-width: 900px)').matches) cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const others = Math.max(0, STOCKS.length - 3);
  const marketLine = state === 'open' ? text.marketOpen(tape.session.nyTime) : text.marketShut(state, tape.session.nextOpenIso);

  return (
    <main className="trade-home" lang={lang}>
      <div className="trade-home-grid">
        <div className="trade-home-main">
          <header className="trade-home-intro">
            <h1>{text.title}</h1>
            <p>{text.intro(others)}</p>
            <p className="trade-home-status">
              <span className={`dot ${state}`} aria-hidden="true" />
              {marketLine}
            </p>
          </header>

          <section className="panel trade-top" aria-labelledby="top-stocks">
            <div className="trade-top-head">
              <h2 id="top-stocks">{text.topTitle}</h2>
              <span className="trade-top-note">{text.topNote}</span>
            </div>
            <table className="trade-top-table">
              <thead>
                <tr>
                  <th scope="col">{text.stock}</th>
                  <th scope="col" className="num">{text.onBase}</th>
                  <th scope="col" className="num col-ref">{text.realStock}</th>
                  <th scope="col" className="num">{text.gap}</th>
                  <th scope="col">
                    <span className="sr-only">{text.buy}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {top.map((r) => {
                  const g = heroGapBp(r, tape.session);
                  const rr = stockReference(r, state);
                  return (
                    <tr key={r.symbol} data-selected={r.symbol === symbol || undefined}>
                      <td>
                        <Link href={`/${r.symbol}`} className="trade-top-stock" title={r.name}>
                          <SymbolTile cashTicker={r.cashTicker} />
                          <span>
                            <span className="trade-top-sym">{r.cashTicker}</span>
                            <span className="trade-top-name">{r.name}</span>
                            {AUTO_PICK_HOLD[r.symbol] && (
                              <span className="trade-top-new">
                                {text.settling}
                              </span>
                            )}
                          </span>
                        </Link>
                      </td>
                      <td className="num">{usd(r.onchainMidUsd)}</td>
                      <td className="num col-ref">{usd(rr.usd)}</td>
                      <td className={`num ${gapClass(g)}`}>{bpPct(g)}</td>
                      <td className="trade-top-action">
                        <button type="button" className="btn btn-secondary" onClick={() => buy(r.symbol)} aria-label={text.buyStock(r.cashTicker)}>
                          {text.buy}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="trade-top-foot">
              {text.gapNote}
              {top.some((r) => AUTO_PICK_HOLD[r.symbol]) && <> {text.settlingNote}</>}
            </p>
            <Link href="/markets" className="page-link">
              {text.seeAll(STOCKS.length)}
              <span className="arrow">→</span>
            </Link>
          </section>

          <section className="panel trade-tools" aria-labelledby="plan-tools">
            <h2 id="plan-tools">{text.planTitle}</h2>
            <p className="trade-tools-note">{text.planNote}</p>
            <ul className="trade-tools-list">
              <li>
                <Link href="/plan" className="page-link">
                  {text.planTrade}
                  <span className="arrow">→</span>
                </Link>
                <span>{text.planTradeBody}</span>
              </li>
              <li>
                <Link href="/plan#basket" className="page-link">
                  {text.basket}
                  <span className="arrow">→</span>
                </Link>
                <span>{text.basketBody}</span>
              </li>
              <li>
                <Link href="/rules" className="page-link">
                  {text.rules}
                  <span className="arrow">→</span>
                </Link>
                <span>{text.rulesBody}</span>
              </li>
            </ul>
          </section>
        </div>

        <aside className="panel action-card" ref={cardRef} aria-label={text.cardLabel}>
          <div className="carry-direction-toggle swap-side-toggle action-tabs" role="tablist" aria-label={text.tabsLabel}>
            {(['swap', 'borrow', 'lend'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className={tab === t ? 'carry-direction-tab carry-direction-tab-active' : 'carry-direction-tab'}
                onClick={() => setTab(t)}
              >
                {text[t]}
              </button>
            ))}
          </div>

          {tab === 'swap' && row && stock && (
            <div role="tabpanel" aria-label={text.swap}>
              <label className="action-field">
                <span className="action-field-label">{text.stock}</span>
                <select value={row.symbol} onChange={(e) => setSymbol(e.target.value)} aria-label={text.stock}>
                  <optgroup label={text.deepPools}>
                    {liquid.map((r) => (
                      <option key={r.symbol} value={r.symbol}>
                        {r.cashTicker} · {r.name}
                      </option>
                    ))}
                  </optgroup>
                  {thin.length > 0 && (
                    <optgroup label={text.smallPools}>
                      {thin.map((r) => (
                        <option key={r.symbol} value={r.symbol}>
                          {r.cashTicker} · {r.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>
              {/* The card opens on the day's biggest liquid gap (owner, 2026-11-03), which needn't be one of the five
                  deepest in the table: say so rather than look like a mismatch (review, 2026-11-26). */}
              {row.symbol === initialSymbol && !top.some((t) => t.symbol === row.symbol) && (
                <p className="action-hint">{text.biggestGap}</p>
              )}

              <dl className="action-prices">
                <div>
                  {/* "On Base", like the table beside it (owner, 2026-12-20: "On Aero"/"On Aerodrome" per pool read as two
                      names for one price here; stock pages, Lot Lab and share cards still name the pool's venue). */}
                  <dt>{text.onBase}</dt>
                  <dd>{row.noMarket ? text.noMarket : usd(row.onchainMidUsd)}</dd>
                </div>
                <div>
                  <dt>{ref && text.priceKind[ref.kind]}</dt>
                  <dd>{usd(ref?.usd ?? null)}</dd>
                </div>
                <div>
                  <dt>{text.gap}</dt>
                  <dd className={gapClass(gap)}>{bpPct(gap)}</dd>
                </div>
              </dl>

              {geo.nonUs === true ? (
                <>
                  {text.formInEnglish && <p className="action-hint">{text.formInEnglish}</p>}
                  <label className="eligibility">
                    <input type="checkbox" checked={eligible} onChange={(e) => setEligible(e.target.checked)} disabled={swapBusy} />
                    <span lang="en">
                      <EligibilityText />
                    </span>
                  </label>
                  {unlocked ? (
                    <div lang="en">
                      <SwapPanel key={stock.symbol} stock={stock} noMarket={row.noMarket} onBusy={(b) => {
                        swapping.current = b ? stock.symbol : null;
                        setSwapBusy(b);
                        // The card may be showing a fallback for a missing row: stay on the stock being swapped if that row returns.
                        if (b) setSymbol(stock.symbol);
                      }} />
                    </div>
                  ) : (
                    <p className="geo-note">{text.tickBox(row.cashTicker, !!row.noMarket)}</p>
                  )}
                </>
              ) : (
                <p className="geo-note geo-note-blocked">
                  {geo.us ? text.offUs : text.offUnknown}
                </p>
              )}
              <p className="action-foot">
                {text.swapFoot}{' '}
                <Link href={`/${stock.symbol}`} className="emph-link">
                  {text.details(row.cashTicker)}
                </Link>
              </p>
            </div>
          )}

          {tab === 'borrow' && (
            <div role="tabpanel" aria-label={text.borrow}>
              <h2 className="action-title">{text.borrowTitle}</h2>
              <p className="geo-note" style={{ marginTop: 0 }}>
                {text.borrowBody}
              </p>
              <div className="basket-row">
                <Link href="/borrow#borrow-here" className="btn">
                  {text.borrow}
                </Link>
                <Link href="/borrow#check" className="btn btn-secondary">
                  {text.checkLoan}
                </Link>
              </div>
              <p className="action-foot">
                {text.borrowFoot}
              </p>
              <a href={MORPHO_URL} target="_blank" rel="noopener noreferrer" className="emph-link action-link">
                {text.openMorpho}&nbsp;<span className="ext-arrow">↗</span>
              </a>
            </div>
          )}

          {tab === 'lend' && (
            <div role="tabpanel" aria-label={text.lend}>
              <h2 className="action-title">{text.lendTitle}</h2>
              <p className="geo-note" style={{ marginTop: 0 }}>
                {text.lendBody} {lendApr != null && lendApr > 0 ? text.lendRate((lendApr * 100).toFixed(1)) : text.lendNoRate}
              </p>
              <div className="basket-row">
                <Link href="/borrow#lend-here" className="btn">
                  {text.lend}
                </Link>
                <a href={AAVE_URL} target="_blank" rel="noopener noreferrer" className="btn btn-secondary">
                  {text.openAave}&nbsp;<span className="ext-arrow">↗</span>
                </a>
              </div>
              <p className="action-foot">
                {text.lendFoot}
              </p>
            </div>
          )}
        </aside>
      </div>

      <ol className="how-steps trade-home-steps" aria-label={text.howLabel}>
        <li>
          <span className="how-step-n">1</span>
          <span>
            <strong>{text.step1}</strong> {text.step1Body}
          </span>
        </li>
        <li>
          <span className="how-step-n">2</span>
          <span>
            <strong>{text.step2}</strong> {text.step2Body}
          </span>
        </li>
        <li>
          <span className="how-step-n">3</span>
          <span>
            <strong>{text.step3}</strong> {text.step3Body}
          </span>
        </li>
      </ol>

      <footer className="site-footer trade-home-footer">
        <div className="footer-links">
          <a href="https://x.com/afterbookapp" target="_blank" rel="noopener noreferrer">X</a>
          <a href="https://github.com/Hryhorii77/afterbook" target="_blank" rel="noopener noreferrer">GitHub</a>
          <a href="https://github.com/Hryhorii77/afterbook#readme" target="_blank" rel="noopener noreferrer">README</a>
          <a href="/terms">{text.terms}</a>
        </div>
        <div className="footer-legal">
          <p>{text.legal}</p>
          <p>{text.logos}</p>
        </div>
      </footer>
    </main>
  );
}
