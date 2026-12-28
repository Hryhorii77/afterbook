'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { TapeResult, TapeRow } from '@/lib/market/tape';
import type { ChartRange } from '@/lib/market/priceChart';
import { TAPE_DELAYED_AFTER_MS } from '../markets/Tape';
import { sessionClose } from '@/lib/market/marketClock';
import { getStock, type CbStock } from '@/lib/stocks/tokens';
import { simpleName, simpleStocks } from '@/lib/stocks/simpleStocks';
import { centsText, priceCheck, sharePrice, sharesFigure, sharesOf } from '@/lib/swap/simpleTrade';
import { SIMPLE_STOCKS_PATH, simpleStockPath, type SimpleRegion } from '@/lib/mode';
import type { SwapSide } from '@/lib/swap/swap';
import type { Lang } from '@/lib/i18n/lang';
import { usd } from '@/lib/format';
import { useLang } from '../layout/Lang';
import { SymbolTile } from '../ui/SymbolTile';
import { EligibilityText } from '../ui/EligibilityText';
import { useTrend } from '../markets/useMarketData';
import { useTokenBalance } from '../swap/useSwapWallet';
import { moveClass, PriceChart, signedPct, useChartLines } from './PriceChart';
import { SimpleMoney } from './SimpleMoney';
import { SimpleSwap } from './SimpleSwap';

// Simple's screens (plan tasks 8 and 9). A phone shows one thing per screen: Home (SimpleMoney.tsx) on `/`, the list on
// /simple/stocks, a stock on /simple/<SYMBOL>, and buying or selling it on the same address with `?do=buy` or `?do=sell`, so
// the phone's Back button works. From 1100px all are on one page: the money above the list, the stock, and the trade.
// Rendered only with a wallet connected, so never in the server's HTML (SimpleHome).

const WIDE = '(min-width: 1100px)';
const subscribeWide = (cb: () => void) => {
  const q = window.matchMedia(WIDE);
  q.addEventListener('change', cb);
  return () => q.removeEventListener('change', cb);
};

/** A moment in the person's own time: "23:00", or "Mon, 16:30" ("пн, 16:30") with the day. */
function localTime(at: Date, lang: Lang, day: boolean): string {
  return new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-GB', { ...(day ? { weekday: 'short' as const } : {}), hour: '2-digit', minute: '2-digit' }).format(at);
}

export function SimpleMarket({ initialTape, symbol, list: onList, region }: { initialTape: TapeResult; symbol?: string; list: boolean; region: SimpleRegion }) {
  const { lang, t } = useLang();
  const text = t.simple;
  const [tape, setTape] = useState(initialTape);
  /** The stock whose trade is being prepared or is with the wallet. */
  const trading = useRef<string | null>(null);
  const wide = useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => false);
  const asked = useSearchParams().get('do');
  const wantedSide: SwapSide | null = asked === 'buy' || asked === 'sell' ? asked : null;
  const trend = useTrend();
  // The home page on a wide screen opens on the first stock there is, held for the visit so a refresh that reorders the
  // list can't swap it.
  const [first, setFirst] = useState(() => simpleStocks(initialTape.rows)[0]?.symbol);
  /** No fresh prices for 90 s, as on the Markets page: nothing on screen may then call a price fair. Timed on this
   *  device from the last fresh answer, so a wrong clock doesn't matter after the first one. */
  const [delayed, setDelayed] = useState(!!initialTape.error);

  useEffect(() => {
    let alive = true;
    // The page's own prices can be old already: Back brings a page back as it was left. Their age by this device's clock,
    // until the first refresh works.
    let freshAt = Math.min(Date.now(), initialTape.fetchedAt);
    let seen = 0;
    let failing = !!initialTape.error;
    const checkAge = () => alive && setDelayed(failing || Date.now() - freshAt > TAPE_DELAYED_AFTER_MS);
    const load = async () => {
      checkAge();
      try {
        const res = await fetch('/api/tape');
        if (!res.ok) return;
        const next = (await res.json()) as TapeResult;
        if (!alive || !Array.isArray(next.rows) || next.rows.length === 0) return;
        // A refresh that misses the stock being traded would close its panel part way: keep the last one.
        if (trading.current && !next.rows.some((r) => r.symbol === trading.current)) return;
        setTape(next);
        setFirst((f) => f ?? simpleStocks(next.rows)[0]?.symbol);
        failing = !!next.error;
        if (next.fetchedAt !== seen) freshAt = Date.now();
        seen = next.fetchedAt;
        checkAge();
      } catch {
        // keep the last prices
      }
    };
    void load(); // a page kept by the browser or the router can come back with old prices
    const id = setInterval(load, 20_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const list = simpleStocks(tape.rows);
  const shown = symbol ?? (wide || wantedSide ? first : undefined);
  const row = shown ? tape.rows.find((r) => r.symbol === shown) : undefined;
  const stock = shown ? getStock(shown) : undefined;
  const screen = shown && wantedSide ? 'trade' : symbol ? 'stock' : onList ? 'list' : 'home';

  return (
    <main className="simple-market" lang={lang} data-screen={screen}>
      <div className="simple-side">
        {(wide || screen === 'home') && <SimpleMoney rows={tape.rows} shown={shown} beside={wide} delayed={delayed} region={region} />}
        <section className="simple-list" aria-labelledby="simple-stocks">
          <Link href="/" className="simple-back simple-to-home">
            <span aria-hidden="true">←</span> {text.home}
          </Link>
          {wide ? <h2 id="simple-stocks">{text.stocks}</h2> : <h1 id="simple-stocks">{text.stocks}</h1>}
          {list.length === 0 && <p className="geo-note">{text.noPrices}</p>}
          <ul>
            {list.map((r) => {
              const s = getStock(r.symbol);
              const move = trend?.change24h[r.symbol];
              return (
                s && (
                  <li key={r.symbol}>
                    <Link href={simpleStockPath(r.symbol)} aria-current={r.symbol === shown ? 'page' : undefined}>
                      <SymbolTile cashTicker={r.cashTicker} />
                      <span className="simple-list-name">{simpleName(s)}</span>
                      <span className="simple-list-price">
                        <span>{usd(sharePrice(r))}</span>
                        {move != null && <span className={moveClass(move)}>{signedPct(move)}</span>}
                      </span>
                    </Link>
                  </li>
                )
              );
            })}
          </ul>
          <p className="geo-note">{text.proHasAll}</p>
          <p className="geo-note">
            {text.start.risk} {t.home.legal}{' '}
            <a className="emph-link" href="/terms">
              {t.home.terms}
            </a>
          </p>
        </section>
      </div>
      {stock && row ? (
        <StockAndTrade
          key={stock.symbol}
          stock={stock}
          row={row}
          tape={tape}
          delayed={delayed}
          region={region}
          wantedSide={wantedSide}
          wide={wide}
          onTrading={(b) => {
            trading.current = b ? stock.symbol : null;
          }}
        />
      ) : (
        shown && <p className="geo-note simple-stock">{text.noPrices}</p>
      )}
      {(screen === 'home' || screen === 'list') && (
        <nav className="tab-bar" aria-label={t.header.main}>
          <Link href="/" aria-current={screen === 'home' ? 'page' : undefined}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 11l8-7 8 7v9H4z" />
            </svg>
            <span>{text.home}</span>
          </Link>
          <Link href={SIMPLE_STOCKS_PATH} aria-current={screen === 'list' ? 'page' : undefined}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 17l5-6 4 3 7-8" />
            </svg>
            <span>{text.stocks}</span>
          </Link>
        </nav>
      )}
    </main>
  );
}

function StockAndTrade({ stock, row, tape, delayed, region, wantedSide, wide, onTrading }: { stock: CbStock; row: TapeRow; tape: TapeResult; delayed: boolean; region: SimpleRegion; wantedSide: SwapSide | null; wide: boolean; onTrading: (busy: boolean) => void }) {
  const { lang, t } = useLang();
  const text = t.simple;
  const name = simpleName(stock);
  const { state, nextOpenIso } = tape.session;
  const side: SwapSide = wantedSide ?? 'buy';
  const [range, setRange] = useState<ChartRange>('day');
  const { lines, failed } = useChartLines(row.noMarket ? null : stock.symbol);
  const { balance: held } = useTokenBalance(stock.tokenAddress);
  const [eligible, setEligible] = useState(false);
  // Unticking the box mid-trade would say one thing and do another, so it is locked while a step is with the wallet.
  const [swapBusy, setSwapBusy] = useState(false);
  /** The trade went through and the Done screen is up, with its own title and buttons. */
  const [finished, setFinished] = useState(false);
  /** Opened from the stock's screen here, so closing it is a step back rather than one more page in the history. */
  const opened = useRef(false);

  // The address only, no trip to the server: Next keeps useSearchParams in step with these.
  const open = (s: SwapSide) => {
    opened.current = true;
    window.history.pushState(null, '', `?do=${s}`);
    window.scrollTo(0, 0);
  };
  const close = () => {
    if (opened.current) window.history.back();
    else window.history.replaceState(null, '', window.location.pathname);
    opened.current = false;
  };
  const switchTo = (s: SwapSide) => window.history.replaceState(null, '', `?do=${s}`);

  const price = sharePrice(row);
  const change = lines?.[range].changePct;
  const check = delayed ? null : priceCheck(row, state);
  const own = held !== undefined && held > BigInt(0) ? sharesOf(held, stock, row) : null;
  const cents = Math.abs(check?.cents ?? 0);
  const amount = cents < 100 ? text.check.cents(cents) : usd(cents / 100);

  return (
    <>
      <section className="simple-stock" aria-labelledby="simple-stock-name">
        <Link href={SIMPLE_STOCKS_PATH} className="simple-back">
          <span aria-hidden="true">←</span> {text.stocks}
        </Link>
        <h2 id="simple-stock-name">
          <SymbolTile cashTicker={stock.cashTicker} />
          {name}
        </h2>
        {row.noMarket ? (
          <p className="geo-note">{text.noMarket(name)}</p>
        ) : (
          <>
            <p className="simple-price">{usd(price)}</p>
            <p className="simple-change">
              {change != null ? (
                <>
                  <span className={moveClass(change)}>{signedPct(change)}</span> {text.changeIn[range]}
                </>
              ) : (
                '\u00a0'
              )}
            </p>
            <PriceChart line={lines?.[range]} failed={failed} range={range} onRange={setRange} name={name} live={price} />
            <div className="simple-check" data-verdict={check?.verdict ?? 'none'}>
              <h3>{text.check.title[check?.verdict ?? 'none']}</h3>
              <p>{check ? `${text.check.ref[check.kind](usd(check.refUsd))} ${check.cents === 0 ? text.check.same : check.cents > 0 ? text.check.more(amount) : text.check.less(amount)}` : delayed ? text.delayed : price == null ? text.check.noPrice : text.check.none}</p>
            </div>
          </>
        )}
        <dl className="simple-facts">
          {own != null && (
            <div>
              <dt>{text.own}</dt>
              <dd>
                {text.shares(sharesFigure(own))}
                {price != null && ` · ${centsText(own * price)}`}
              </dd>
            </div>
          )}
          <div>
            <dt>{text.market}</dt>
            <dd>{state === 'open' ? text.openUntil(localTime(sessionClose(new Date()), lang, false)) : text.opensAt(localTime(new Date(nextOpenIso), lang, true))}</dd>
          </div>
        </dl>
        <div className="simple-stock-actions">
          <button type="button" className="btn btn-secondary" onClick={() => open('sell')} disabled={!held}>
            {text.trade.sell}
          </button>
          <button type="button" className="btn" onClick={() => open('buy')} disabled={!!row.noMarket}>
            {text.trade.buy}
          </button>
        </div>
      </section>

      {(wide || wantedSide) && (
        <section className="simple-trade" aria-labelledby="simple-trade-title">
          {!finished && (
            <>
              <button type="button" className="simple-back" onClick={close}>
                <span aria-hidden="true">←</span> {text.back}
              </button>
              <h2 id="simple-trade-title">{side === 'buy' ? text.trade.buyName(name) : text.trade.sellName(name)}</h2>
            </>
          )}
          {region === 'ok' ? (
            <>
              <SimpleSwap
                key={side}
                stock={stock}
                row={row}
                check={check}
                delayed={delayed}
                side={side}
                eligible={eligible}
                onReview={() => setEligible(false)}
                onBusy={(b) => {
                  setSwapBusy(b);
                  onTrading(b);
                  // A window made narrow mid-trade keeps this panel: the address then says it is open.
                  if (b && !wantedSide) switchTo(side);
                }}
                onFinished={setFinished}
                eligibility={
                  <label className="eligibility">
                    <input type="checkbox" checked={eligible} onChange={(e) => setEligible(e.target.checked)} disabled={swapBusy} />
                    <span lang="en">
                      <EligibilityText />
                    </span>
                  </label>
                }
              />
              {!finished && (
                <button type="button" className="simple-switch" onClick={() => switchTo(side === 'buy' ? 'sell' : 'buy')} disabled={swapBusy}>
                  {side === 'buy' ? text.trade.sellInstead : text.trade.buyInstead}
                </button>
              )}
            </>
          ) : (
            <p className="geo-note geo-note-blocked">{region === 'us' ? t.home.offUs : t.home.offUnknown}</p>
          )}
        </section>
      )}
    </>
  );
}
