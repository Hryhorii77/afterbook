'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { erc20Abi } from 'viem';
import { base } from 'wagmi/chains';
import { useAccount, useReadContracts } from 'wagmi';
import type { TapeRow } from '@/lib/market/tape';
import { getStock, STOCKS, USDC } from '@/lib/stocks/tokens';
import { simpleName } from '@/lib/stocks/simpleStocks';
import { dollarsOf, sharePrice, sharesFigure, sharesOf } from '@/lib/swap/simpleTrade';
import { openProfit, positionOf, signedUsd, type WalletTrade } from '@/lib/swap/profit';
import { simpleStockPath, SIMPLE_STOCKS_PATH, type SimpleRegion } from '@/lib/mode';
import type { Lang } from '@/lib/i18n/lang';
import { usd } from '@/lib/format';
import { useLang } from '../layout/Lang';
import { SymbolTile } from '../ui/SymbolTile';
import { swapReports } from '../swap/swapClient';
import { useEthBalance, useEthPrice } from '../swap/useEthPay';
import { AddUsdc } from './SimpleSwap';

// Simple's Home (plan task 9): what the wallet holds, its stocks with their profit or loss, and its last trades. Read-only:
// balances from the chain, prices from the page's own tape, trades from the swap log (/api/simple/trades).

const HIDE_KEY = 'afterbook-hide-money';
const TRADES_SHOWN = 3;
const BALANCES = [USDC.address, ...STOCKS.map((s) => s.tokenAddress)];

/** Dollars as Simple shows them: rounded down to the cent, under $1 to a hundredth of a cent. */
const money = (n: number) => {
  const text = dollarsOf(BigInt(Math.floor(Math.max(0, n) * 1e6 + 1e-6)), 1, 6);
  return Number(text) < 1 ? `$${text}` : usd(Number(text));
};
const gainClass = (n: number) => (Math.abs(n) < 0.005 ? undefined : n > 0 ? 'basis-pos' : 'basis-neg');

function when(at: number, lang: Lang): string {
  return new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(at);
}

/** Read again this long after the first answer, and then this long after that: a trade from another tab or device, or one
 *  still being reported when the page was reloaded, reaches the log a little later than the chain. */
const READ_AGAIN_MS = [15_000, 30_000];
/** A trade this recent explains a balance that just changed. */
const RECENT_MS = 120_000;

/** The wallet's trades through Afterbook. `held`: its stock balances as one text, null until all are read. `failed`: the
 *  trades couldn't be read. `complete`: false when some are missing. `pending`: a trade may not be in the list yet. */
function useTrades(address: string | undefined, held: string | null) {
  const [got, setGot] = useState<{ address: string; trades: WalletTrade[]; complete: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const reports = useSyncExternalStore(swapReports.subscribe, swapReports.get, swapReports.get);
  const [again, setAgain] = useState(0);
  /** The wallet whose stock balances changed with no trade seen for it yet. */
  const [unexplained, setUnexplained] = useState<string | null>(null);

  const before = useRef<{ address: string; held: string } | null>(null);
  useEffect(() => {
    if (!address || held === null) return;
    const changed = before.current?.address === address && before.current.held !== held;
    before.current = { address, held };
    if (!changed) return;
    setUnexplained(address);
    setAgain((n) => n + 1);
  }, [address, held]);
  useEffect(() => {
    const seen = () => document.visibilityState === 'visible' && setAgain((n) => n + 1);
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);

  useEffect(() => {
    if (!address) return;
    let off = false;
    let fails = 0;
    const waits = [...READ_AGAIN_MS];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const res = await fetch(`/api/simple/trades?address=${address}`).catch(() => null);
      const json = res?.ok ? ((await res.json().catch(() => null)) as { trades?: WalletTrade[]; complete?: boolean } | null) : null;
      if (off) return;
      const trades = json?.trades;
      setFailed(!trades);
      if (!trades) {
        timer = setTimeout(load, Math.min(60_000, 5000 * 2 ** fails++));
        return;
      }
      fails = 0;
      setGot({ address, trades, complete: json.complete === true });
      const wait = waits.shift();
      if (wait === undefined || trades.some((x) => Date.now() - x.at < RECENT_MS)) setUnexplained(null);
      if (wait !== undefined) timer = setTimeout(load, wait);
    };
    void load();
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [address, reports.logged, again]);
  // Never another account's trades, not even while its own are on the way.
  const mine = got && got.address === address ? got : null;
  return { trades: mine?.trades ?? null, complete: mine?.complete ?? false, failed: failed && !mine, pending: reports.open > 0 || failed || unexplained === address, reports };
}

/** `beside`: the stock and its trade are on the page too. `delayed`: the prices are old. */
export function SimpleMoney({ rows, shown, beside, delayed, region }: { rows: TapeRow[]; shown?: string; beside: boolean; delayed: boolean; region: SimpleRegion }) {
  const { address } = useAccount();
  const { lang, t } = useLang();
  const text = t.simple.money;
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  // Only ever drawn in the browser (SimpleHome waits for the wallet), so this can be read at once.
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(HIDE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const hide = (h: boolean) => {
    setHidden(h);
    try {
      localStorage.setItem(HIDE_KEY, h ? '1' : '0');
    } catch {
      // private mode: for this visit only
    }
  };
  const show = (s: string) => (hidden ? '••••' : s);

  const { data, refetch, isError } = useReadContracts({
    contracts: BALANCES.map((token) => ({ address: token, abi: erc20Abi, functionName: 'balanceOf' as const, args: [address!] as const, chainId: base.id })),
    query: { enabled: !!address },
  });
  const { ethBalance, refetchEth, ethFailed } = useEthBalance(true);
  const hasEth = ethBalance !== undefined && ethBalance > BigInt(0);
  const { ethUsd, failed: ethPriceFailed } = useEthPrice(hasEth);
  const held = data?.every((d) => d.status === 'success') ? data.slice(1).map((d) => String(d.result)).join() : null;
  const { trades, complete, failed: tradesFailed, pending, reports } = useTrades(address, held);

  const reread = () => {
    void refetch();
    void refetchEth();
  };
  const latest = useRef(reread);
  latest.current = reread;
  useEffect(() => {
    const id = setInterval(() => document.visibilityState === 'visible' && latest.current(), 20_000);
    return () => clearInterval(id);
  }, []);
  // After a trade: now, and once more for a node that was a block behind.
  useEffect(() => {
    if (!reports.open && !reports.logged) return;
    latest.current();
    const id = setTimeout(() => latest.current(), 5000);
    return () => clearTimeout(id);
  }, [reports]);

  const read = (i: number) => (data?.[i]?.status === 'success' ? (data[i].result as bigint) : undefined);
  const usdc = read(0);
  const positions = useMemo(() => {
    const by = new Map<string, WalletTrade[]>();
    for (const trade of trades ?? []) by.set(trade.symbol, [...(by.get(trade.symbol) ?? []), trade]);
    return new Map([...by].map(([symbol, list]) => [symbol, positionOf(list)]));
  }, [trades]);

  const mine = STOCKS.flatMap((stock, i) => {
    const held = read(i + 1);
    if (!held) return [];
    const row = rows.find((r) => r.symbol === stock.symbol);
    const shares = row ? sharesOf(held, stock, row) : null;
    const price = row && !row.noMarket ? sharePrice(row) : null;
    const value = shares != null && price != null ? shares * price : null;
    const position = positions.get(stock.symbol);
    const gain = position && value != null && !delayed && !pending && complete ? openProfit(position, held, value / (Number(held) / 10 ** stock.decimals), stock.decimals) : null;
    return [{ stock, shares, value, gain }];
  }).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));

  const ethValue = ethBalance === undefined ? null : !hasEth ? 0 : ethUsd != null ? (Number(ethBalance) / 1e18) * ethUsd : null;
  const unread = isError || (data?.some((d) => d.status !== 'success') ?? false) || ethFailed || (hasEth && ethPriceFailed);
  // No total without the USDC, or while the ETH may still come: "$0.00" would say the money is gone.
  const total = usdc === undefined || (ethValue === null && !unread) ? null : Number(usdc) / 1e6 + (ethValue ?? 0) + mine.reduce((sum, m) => sum + (m.value ?? 0), 0);
  const unpriced = mine.filter((m) => m.value == null).map((m) => simpleName(m.stock));
  // Every stock traded here, also those sold since; not until the balances are in, not at old prices, and not with one position
  // unknown, a trade still on its way or older ones missing.
  const gainKnown = data !== undefined && !unread && !delayed && !pending && complete && trades !== null && trades.some((x) => x.side === 'buy') && [...positions].every(([symbol, p]) => p !== null && (p.tokens === BigInt(0) || !mine.some((m) => m.stock.symbol === symbol && m.value == null)));
  const gain = gainKnown ? [...positions.values()].reduce((sum, p) => sum + p!.realizedUsd, 0) + mine.reduce((sum, m) => sum + (m.gain ?? 0), 0) : null;

  return (
    <section className="simple-money" aria-labelledby="simple-money-title">
      <div className="simple-money-head">
        <h1 id="simple-money-title">{text.title}</h1>
        <button type="button" className="simple-eye" aria-pressed={hidden} aria-label={text.hide} onClick={() => hide(!hidden)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
            <circle cx="12" cy="12" r="3" />
            {hidden && <path d="M4 4l16 16" />}
          </svg>
        </button>
      </div>
      <p className="simple-total">{total === null ? (unread ? '—' : '…') : show(money(total))}</p>
      <p className="simple-change">
        {gain !== null ? (
          <>
            <span className={hidden ? undefined : gainClass(gain)}>{show(signedUsd(gain))}</span> {text.since}
          </>
        ) : (
          '\u00a0'
        )}
      </p>
      {unread && <p className="geo-note">{total === null ? text.noTotal : text.unread}</p>}
      {delayed && <p className="geo-note">{t.simple.delayed}</p>}
      {unpriced.length > 0 && <p className="geo-note">{text.unpriced(unpriced.join(', '))}</p>}

      <div className="simple-money-actions">
        {!beside && (
          <Link href={SIMPLE_STOCKS_PATH} className="btn">
            {t.simple.trade.buy}
          </Link>
        )}
        {/* Not where trading is off: the money couldn't be used here. */}
        {region === 'ok' && (
          <button type="button" className="btn btn-secondary" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            {text.add}
          </button>
        )}
      </div>
      {adding && region === 'ok' && address && <AddUsdc address={address} refetch={reread} feeShort={false} title={text.add} />}

      <h2>{text.stocks}</h2>
      {data === undefined && !isError ? (
        <p className="geo-note" role="status">{t.simple.loading}</p>
      ) : mine.length === 0 ? (
        !unread && <p className="geo-note">{text.noStocks}</p>
      ) : (
        <ul>
          {mine.map(({ stock, shares, value, gain: g }) => (
            <li key={stock.symbol}>
              <Link href={simpleStockPath(stock.symbol)} aria-current={beside && stock.symbol === shown ? 'page' : undefined}>
                <SymbolTile cashTicker={stock.cashTicker} />
                <span className="simple-list-name">
                  {simpleName(stock)}
                  {shares != null && <span className="simple-sub">{show(t.simple.shares(sharesFigure(shares)))}</span>}
                </span>
                <span className="simple-list-price">
                  <span>{value == null ? '—' : show(money(value))}</span>
                  {g != null && <span className={hidden ? undefined : gainClass(g)}>{show(signedUsd(g))}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {tradesFailed ? <p className="geo-note">{text.gainUnread}</p> : trades !== null && trades.length > 0 && <p className="geo-note">{complete ? text.gainNote : text.gainPartial}</p>}

      <h2>{text.ready}</h2>
      <ul>
        <li className="simple-coin">
          <span className="simple-list-name">
            USDC
            <span className="simple-sub">{text.usdc}</span>
          </span>
          <span className="simple-list-price">{usdc === undefined ? '…' : show(money(Number(usdc) / 1e6))}</span>
        </li>
        {hasEth && (
          <li className="simple-coin">
            <span className="simple-list-name">
              ETH
              <span className="simple-sub">{show(`${sharesFigure(Number(ethBalance) / 1e18)} ETH`)}</span>
            </span>
            <span className="simple-list-price">{ethValue === null ? '…' : show(money(ethValue))}</span>
          </li>
        )}
      </ul>

      {trades !== null && trades.length > 0 && (
        <div className="simple-last">
          <h2>{text.last}</h2>
          <ul>
            {trades.slice(0, all ? undefined : TRADES_SHOWN).map((trade, i) => {
              const stock = getStock(trade.symbol);
              const name = stock ? simpleName(stock) : trade.symbol;
              return (
                <li key={`${trade.hash}:${i}`}>
                  <a href={`https://basescan.org/tx/${trade.hash}`} target="_blank" rel="noopener noreferrer">
                    <SymbolTile cashTicker={stock?.cashTicker ?? trade.symbol} />
                    <span className="simple-list-name">
                      {trade.side === 'buy' ? t.simple.trade.boughtTitle(name) : t.simple.trade.soldTitle(name)}
                      <span className="simple-sub">{when(trade.at, lang)}</span>
                    </span>
                    <span className="simple-list-price">
                      <span>
                        {show(money(trade.usd))}&nbsp;<span className="ext-arrow" aria-hidden="true">↗</span>
                      </span>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
          {trades.length > TRADES_SHOWN && (
            <button type="button" className="simple-switch" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? text.fewer : text.allTrades}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
