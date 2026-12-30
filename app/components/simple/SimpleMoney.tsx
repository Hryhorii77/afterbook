'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { erc20Abi } from 'viem';
import { base } from 'wagmi/chains';
import { useAccount, useReadContracts } from 'wagmi';
import type { TapeRow } from '@/lib/market/tape';
import { STOCKS, USDC } from '@/lib/stocks/tokens';
import { simpleName } from '@/lib/stocks/simpleStocks';
import { centsText, sharePrice, sharesFigure, sharesOf } from '@/lib/swap/simpleTrade';
import { openProfit, positionOf, signedUsd, type WalletTrade } from '@/lib/swap/profit';
import { simpleStockPath, SIMPLE_STOCKS_PATH, type SimpleRegion } from '@/lib/mode';
import { useLang } from '../layout/Lang';
import { SymbolTile } from '../ui/SymbolTile';
import { useEthBalance, useEthPrice } from '../swap/useEthPay';
import { AddUsdc } from './SimpleSwap';
import { useHiddenMoney, useWalletTrades } from './useWalletTrades';

// Simple's Home (plan task 9): what the wallet holds and its stocks with their profit or loss. Read-only: balances from
// the chain, prices from the page's own tape, trades (for the profit) from the swap log. The trades themselves are listed on
// /history (SimpleHistory.tsx).

const BALANCES = [USDC.address, ...STOCKS.map((s) => s.tokenAddress)];

const gainClass = (n: number) => (Math.abs(n) < 0.005 ? undefined : n > 0 ? 'basis-pos' : 'basis-neg');

/** `beside`: the stock and its trade are on the page too. `delayed`: the prices are old. */
export function SimpleMoney({ rows, shown, beside, delayed, region }: { rows: TapeRow[]; shown?: string; beside: boolean; delayed: boolean; region: SimpleRegion }) {
  const { address } = useAccount();
  const { t } = useLang();
  const text = t.simple.money;
  const [adding, setAdding] = useState(false);
  const [hidden, hide] = useHiddenMoney();
  const show = (s: string) => (hidden ? '••••' : s);

  const { data, refetch, isError } = useReadContracts({
    contracts: BALANCES.map((token) => ({ address: token, abi: erc20Abi, functionName: 'balanceOf' as const, args: [address!] as const, chainId: base.id })),
    query: { enabled: !!address },
  });
  const { ethBalance, refetchEth, ethFailed } = useEthBalance(true);
  const hasEth = ethBalance !== undefined && ethBalance > BigInt(0);
  const { ethUsd, failed: ethPriceFailed } = useEthPrice(hasEth);
  const held = data?.every((d) => d.status === 'success') ? data.slice(1).map((d) => String(d.result)).join() : null;
  const { trades, complete, failed: tradesFailed, pending, reports } = useWalletTrades(address, held);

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
    if (!reports.length) return;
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
      <p className="simple-total">{total === null ? (unread ? '—' : '…') : show(centsText(total))}</p>
      <p className="simple-change">
        {gain !== null ? (
          <>
            <span className={hidden ? undefined : gainClass(gain)}>{show(signedUsd(gain))}</span> {[...positions.values()].some((p) => p?.realizedUsd) ? text.sinceSold : text.since}
          </>
        ) : (
          '\u00a0'
        )}
      </p>
      {unread && <p className="geo-note">{total === null ? text.noTotal : text.unread}</p>}
      {delayed && <p className="geo-note">{t.simple.delayed}</p>}
      {unpriced.length > 0 && <p className="geo-note">{text.unpriced(unpriced.join(', '))}</p>}

      {/* The solid button is the one in use: "Add money" while its box is open (owner, 2026-12-30). */}
      <div className="simple-money-actions">
        {!beside && (
          <Link href={SIMPLE_STOCKS_PATH} className={adding ? 'btn btn-secondary' : 'btn'}>
            {t.simple.trade.buy}
          </Link>
        )}
        {/* Not where trading is off: the money couldn't be used here. */}
        {region === 'ok' && (
          <button type="button" className={adding ? 'btn' : 'btn btn-secondary'} aria-expanded={adding} onClick={() => setAdding(!adding)}>
            {text.add}
          </button>
        )}
      </div>
      {adding && region === 'ok' && address && <AddUsdc address={address} refetch={reread} feeShort={false} title={text.add} />}

      <h2>{text.ready}</h2>
      <ul>
        <li className="simple-coin">
          <span className="simple-list-name">
            USDC
          </span>
          <span className="simple-list-price">{usdc === undefined ? '…' : show(centsText(Number(usdc) / 1e6))}</span>
        </li>
        {hasEth && (
          <li className="simple-coin">
            <span className="simple-list-name">
              ETH
              <span className="simple-sub">{show(`${sharesFigure(Number(ethBalance) / 1e18)} ETH`)}</span>
            </span>
            <span className="simple-list-price">{ethValue === null ? '…' : show(centsText(ethValue))}</span>
          </li>
        )}
      </ul>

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
                  <span>{value == null ? '—' : show(centsText(value))}</span>
                  {g != null && <span className={hidden ? undefined : gainClass(g)}>{show(signedUsd(g))}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {tradesFailed ? <p className="geo-note">{text.gainUnread}</p> : trades !== null && trades.length > 0 && <p className="geo-note">{complete ? text.gainNote : text.gainPartial}</p>}
    </section>
  );
}
