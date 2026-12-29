'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { erc20Abi } from 'viem';
import { base } from 'wagmi/chains';
import { useAccount, useReadContracts } from 'wagmi';
import type { TapeResult, TapeRow } from '@/lib/market/tape';
import type { CorporateAction } from '@/lib/stocks/multiplierActions';
import { getStock } from '@/lib/stocks/tokens';
import { simpleName } from '@/lib/stocks/simpleStocks';
import { dayName, HISTORY_FILTERS, timeOf, tradesByDay, tradeShares, type HistoryFilter } from '@/lib/swap/history';
import { resultClass, resultText, saleResults, shortfall, type WalletTrade } from '@/lib/swap/profit';
import { centsText, sharesFigure, sharesPerToken, tradeCents } from '@/lib/swap/simpleTrade';
import { simpleStockPath, SIMPLE_STOCKS_PATH } from '@/lib/mode';
import { usd } from '@/lib/format';
import { useLang } from '../layout/Lang';
import { SymbolTile } from '../ui/SymbolTile';
import { ShareSale } from './ShareSale';
import { SimpleTabs } from './SimpleTabs';
import { useHiddenMoney, useWalletTrades } from './useWalletTrades';

const SHORT_KEY = 'afterbook-short';
const LATELY_MS = 60 * 60_000;
/** The stocks whose missing tokens (`shortfall`) were first noticed within the hour. The server finds a sale nobody reported within
 *  minutes (lib/swap/siteSwapIndex.ts), so after that they were sent away or sold elsewhere. */
function useLately(short: string): string[] {
  const [lately, setLately] = useState('');
  // Before the screen is drawn: a result must not show for a moment first.
  useLayoutEffect(() => {
    if (!short) return setLately('');
    const parts = short.split(',');
    let recent = parts;
    try {
      // Each stock's with its own time: another stock's or wallet's, or one seen while a new buy's balance is still on its way, must not
      // restart it.
      const saved = JSON.parse(localStorage.getItem(SHORT_KEY) ?? '[]') as unknown;
      const seen = new Map(Array.isArray(saved) ? (saved as [string, number][]) : []);
      const now = Date.now();
      const added = parts.filter((p) => !seen.has(p));
      recent = parts.filter((p) => now - (seen.get(p) ?? now) < LATELY_MS);
      if (added.length) localStorage.setItem(SHORT_KEY, JSON.stringify([...seen, ...added.map((p) => [p, now])].slice(-100)));
    } catch {
      // private mode: said on every visit
    }
    setLately(recent.map((p) => p.split(':')[0]).join());
  }, [short]);
  return lately ? lately.split(',') : [];
}

// Simple's History (plan task 29): the wallet's trades through Afterbook by day, and one of them (`?trade=<id>`, so the
// phone's Back button returns to the list). Read-only: the trades are the swap log's, the tape and `actions` (dividends and splits) only give shares per token.

const rowId = (id: string) => `trade-${id}`;

interface Place {
  id: string;
  y: number;
  filter: HistoryFilter;
}
// Kept for the tab, so Back still finds the list as it was after a reload, or after a visit to the stock from its trade.
const PLACE_KEY = 'afterbook-history-place';
function savedPlace(trade: string | null): Place | null {
  try {
    const place = JSON.parse(sessionStorage.getItem(PLACE_KEY) ?? 'null') as Place | null;
    return trade && place?.id === trade && HISTORY_FILTERS.includes(place.filter) ? place : null;
  } catch {
    return null;
  }
}
function savePlace(place: Place | null) {
  try {
    if (place) sessionStorage.setItem(PLACE_KEY, JSON.stringify(place));
    else sessionStorage.removeItem(PLACE_KEY);
  } catch {
    // private mode: Back opens the list at its top after leaving the page
  }
}

export function SimpleHistory({ rows: firstRows, actions }: { rows: TapeRow[]; actions: readonly CorporateAction[] | null }) {
  const { address } = useAccount();
  const { lang, t } = useLang();
  const text = t.simple.trades;
  const { trades, complete, failed, stale, sending, missed: unreported, rereading, pending } = useWalletTrades(address, null);
  const [hidden] = useHiddenMoney();
  // What the wallet holds now of the stocks it traded, only to notice a sale the log doesn't have.
  const traded = [...new Set(trades?.map((x) => x.symbol) ?? [])].flatMap((symbol) => getStock(symbol) ?? []);
  const { data: balances, refetch: rereadBalances } = useReadContracts({
    contracts: traded.map((stock) => ({ address: stock.tokenAddress, abi: erc20Abi, functionName: 'balanceOf' as const, args: [address!] as const, chainId: base.id })),
    query: { enabled: !!address && traded.length > 0 },
  });
  // Read again with the trades, or a buy made elsewhere would look like tokens gone.
  useEffect(() => void rereadBalances(), [trades, rereadBalances]);
  const held = new Map(traded.flatMap((stock, i) => (balances?.[i]?.status === 'success' ? [[stock.symbol, balances[i].result as bigint] as const] : [])));
  const lately = useLately(trades ? shortfall(trades, held) : '');
  const results = useMemo(() => new Map([...new Set(trades?.map((x) => x.symbol) ?? [])].flatMap((symbol) => [...saleResults(trades!.filter((x) => x.symbol === symbol))])), [trades]);
  /** A sale's profit or loss. Null while any trade may be missing: one not in the list could change the average price paid. A balance
   *  that isn't read may be hiding one. */
  const resultOf = (trade: WalletTrade) => {
    const missing = !complete || sending || unreported.length > 0 || !held.has(trade.symbol) || lately.includes(trade.symbol);
    return missing ? null : (results.get(trade.id) ?? null);
  };
  // Shares per token are read again with the trades (a stock can split while the page is open), and every 20 s while one a trade
  // needs is missing.
  const [readLater, setReadLater] = useState<Record<string, TapeRow>>({});
  const rowOf = (symbol: string) => readLater[symbol] ?? firstRows.find((r) => r.symbol === symbol);
  const unknown = (trades ?? []).some((x) => {
    const row = rowOf(x.symbol);
    return x.tokens && getStock(x.symbol) && (!row || sharesPerToken(row) === null);
  });
  useEffect(() => {
    if (!trades?.length) return;
    let off = false;
    const load = async () => {
      const res = await fetch('/api/tape').catch(() => null);
      const next = res?.ok ? ((await res.json().catch(() => null)) as TapeResult | null) : null;
      if (off || !Array.isArray(next?.rows)) return;
      const known = next.rows.filter((r) => sharesPerToken(r) !== null);
      setReadLater((before) => ({ ...before, ...Object.fromEntries(known.map((r) => [r.symbol, r])) }));
    };
    void load();
    const id = unknown ? setInterval(load, 20_000) : undefined;
    return () => {
      off = true;
      clearInterval(id);
    };
  }, [trades, unknown]);
  const wanted = useSearchParams().get('trade');
  const shown = trades?.find((x) => x.id === wanted);
  const shownId = shown?.id;

  /** Where the list was when a trade was opened from it. Null: the trade was opened by its address. */
  const [start] = useState(() => savedPlace(wanted));
  const from = useRef(start);
  const [filter, setFilter] = useState<HistoryFilter>(start?.filter ?? 'all');
  /** A tap already taken but not drawn yet: a second one would open the trade twice, or go back twice. */
  const opening = useRef(false);
  const closing = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const loaded = trades !== null;
  useLayoutEffect(() => {
    if (!loaded) return;
    opening.current = false;
    if (shownId) {
      window.scrollTo(0, 0);
      title.current?.focus({ preventScroll: true });
      return;
    }
    if (from.current) {
      window.scrollTo(0, from.current.y);
      document.getElementById(rowId(from.current.id))?.focus({ preventScroll: true });
    }
    from.current = null;
    savePlace(null);
  }, [shownId, loaded]);
  useEffect(() => {
    const moved = () => {
      closing.current = false;
      opening.current = false; // Back before the trade was drawn: nothing else would clear it
    };
    window.addEventListener('popstate', moved);
    return () => window.removeEventListener('popstate', moved);
  }, []);
  // The address only, as a stock's `?do=buy` (SimpleMarket.tsx).
  const open = (id: string) => {
    if (opening.current) return;
    opening.current = true;
    from.current = { id, y: window.scrollY, filter };
    savePlace(from.current);
    window.history.pushState(null, '', `?trade=${encodeURIComponent(id)}`);
  };
  const close = () => {
    if (closing.current || !window.location.search) return;
    if (!from.current) return window.history.replaceState(null, '', window.location.pathname);
    closing.current = true;
    window.history.back();
  };

  const show = (s: string) => (hidden ? '••••' : s);
  // To the nearest cent both ways: a sale rounded down looked like a loss beside its buy.
  // A stock swapped for a meme brought in no dollars: its amount is an estimate from when it was built.
  const money = (trade: WalletTrade) => {
    const amount = tradeCents(trade.usd);
    return trade.meme && amount.startsWith('$') ? `≈${amount}` : amount;
  };
  const about = (trade: WalletTrade) => {
    const stock = getStock(trade.symbol);
    return { stock, name: stock ? simpleName(stock) : trade.symbol, per: tradeShares(trade, stock, rowOf(trade.symbol), actions) };
  };

  if (shown) {
    const { stock, name, per } = about(shown);
    const buy = shown.side === 'buy';
    const result = resultOf(shown);
    const facts: [string, string][] = [
      ...(per ? [[buy ? text.got : text.sold, show(t.simple.shares(sharesFigure(per.shares)))] as [string, string]] : []),
      ...(per && !shown.meme ? [[text.perShare, usd(per.perShare)] as [string, string]] : []),
      // What the sold shares had cost, over the same number of shares, so the page's numbers add up.
      ...(result && per ? [[text.avgPaid, usd(result.costUsd / per.shares)] as [string, string]] : []),
      // A stock swapped for a meme brought in no coin to name.
      ...(shown.meme ? [] : [[buy ? text.paidWith : text.paidIn, shown.payWith ?? 'USDC'] as [string, string]]),
      [text.fee, show(centsText(shown.feeUsd))],
    ];
    return (
      <main className="simple-history simple-one" lang={lang}>
        <button type="button" className="simple-back" onClick={close}>
          <span aria-hidden="true">←</span> {t.simple.back}
        </button>
        <SymbolTile cashTicker={stock?.cashTicker ?? shown.symbol} tickerFirst />
        <h1 ref={title} tabIndex={-1}>
          {shown.meme ? text.memeTitle(name) : buy ? t.simple.trade.boughtTitle(name) : t.simple.trade.soldTitle(name)}
        </h1>
        <p className="simple-total">{show(money(shown))}</p>
        <p className="simple-change">{text.at(dayName(shown.at, Date.now(), lang, text), timeOf(shown.at, lang))}</p>
        <dl className="simple-facts">
          {result && (
            <div>
              <dt>{result.gainUsd < 0 ? text.loss : text.profit}</dt>
              <dd className={resultClass(result)}>{resultText(result, hidden)}</dd>
            </div>
          )}
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {result && <p className="geo-note">{text.beforeFees}</p>}
        <p>
          <a href={`https://basescan.org/tx/${shown.hash}`} target="_blank" rel="noopener noreferrer" className="emph-link simple-receipt">
            {text.basescan}&nbsp;<span className="ext-arrow">↗</span>
          </a>
        </p>
        {result && stock && address && <ShareSale key={shown.id} address={address} trade={shown.id} symbol={stock.symbol} name={name} inDollars={Math.abs(result.gainUsd) >= 0.005} />}
        {stock && (
          <Link href={simpleStockPath(stock.symbol)} className="btn simple-wide-btn">
            {text.open(name)}
          </Link>
        )}
      </main>
    );
  }

  const days = tradesByDay(trades ?? [], filter);
  // One made in this tab, still being reported or read back.
  const late = sending || (rereading && trades?.length === 0);
  /** One made in this tab whose report failed for good, and still isn't in the list. */
  const missed = unreported.some((hash) => !trades?.some((x) => x.hash === hash));
  /** "None" is said only when it is known: the last read worked, the list is whole, and no trade is on its way to it. */
  const whole = complete && !pending && !late;
  return (
    <main className="simple-history" lang={lang}>
      <h1>{t.simple.history}</h1>
      {trades === null ? (
        <p className="geo-note" role="status">
          {failed ? text.unread : t.simple.loading}
        </p>
      ) : (
        <>
          {stale ? <p className="geo-note">{text.stale}</p> : late ? <p className="geo-note">{text.late}</p> : missed && <p className="geo-note">{text.missed}</p>}
          {trades.length > 0 && (
            <div className="simple-choices" role="group" aria-label={text.show}>
              {HISTORY_FILTERS.map((f) => (
                <button key={f} type="button" className={`preset-btn${f === filter ? ' preset-btn-active' : ''}`} aria-pressed={f === filter} onClick={() => setFilter(f)}>
                  {text.filter[f]}
                </button>
              ))}
            </div>
          )}
          {days.map(({ day, trades: list }) => (
            <section key={day} className="simple-day">
              <h2>{dayName(list[0].at, Date.now(), lang, text)}</h2>
              <ul>
                {list.map((trade) => {
                  const { stock, name, per } = about(trade);
                  const amount = money(trade);
                  const sold = trade.side === 'sell' && !trade.meme;
                  const result = resultOf(trade);
                  // No sign on a stock swapped for a meme, or on "<$0.000001".
                  const sign = trade.meme || !amount.startsWith('$') ? '' : sold ? '+' : '−';
                  return (
                    <li key={trade.id}>
                      <button type="button" id={rowId(trade.id)} onClick={() => open(trade.id)}>
                        <SymbolTile cashTicker={stock?.cashTicker ?? trade.symbol} />
                        <span className="simple-list-name">
                          {name}
                          <span className="simple-sub">
                            {trade.meme ? text.meme : text.filter[trade.side]}, {timeOf(trade.at, lang)}
                          </span>
                        </span>
                        <span className="simple-list-price">
                          <span>{show(`${sign}${amount}`)}</span>
                          {result && <span className={resultClass(result)}>{resultText(result, hidden)}</span>}
                          {per && <span className="simple-sub">{show(t.simple.shares(sharesFigure(per.shares)))}</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {trades.length > 0 && days.length === 0 && filter !== 'all' && whole && <p className="geo-note">{filter === 'sell' && lately.length > 0 ? text.recent : text.noneOf[filter]}</p>}
          {trades.length === 0 && whole && <p className="geo-note">{text.none}</p>}
          {trades.length === 0 && (
            <Link href={SIMPLE_STOCKS_PATH} className="btn">
              {text.toStocks}
            </Link>
          )}
          <p className="geo-note">
            {text.onlyHere}
            {!complete && ` ${text.partial}`}
          </p>
        </>
      )}
      <SimpleTabs current="history" />
    </main>
  );
}
