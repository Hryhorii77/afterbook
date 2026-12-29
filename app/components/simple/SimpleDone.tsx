'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { CbStock } from '@/lib/stocks/tokens';
import type { TapeRow } from '@/lib/market/tape';
import type { SwapSide } from '@/lib/swap/swap';
import { centsText, sharePrice, sharesFigure, sharesOf, tradeCents } from '@/lib/swap/simpleTrade';
import { simpleName } from '@/lib/stocks/simpleStocks';
import { usd } from '@/lib/format';
import { useLang } from '../layout/Lang';
import { SymbolTile } from '../ui/SymbolTile';
import { useTokenBalance } from '../swap/useSwapWallet';

// Simple's last step (plan task 10): what was bought or sold, what is owned now, and the receipt. Shown only once the trade is
// known to have gone through. Display only: it reads the balance and asks the wallet for nothing.

export interface FinishedTrade {
  hash: string;
  side: SwapSide;
  /** What was paid (to the nearest cent, as on the card), or received, in dollars. */
  usd: number;
  /** The price check said "fair" on the card that was confirmed, and the cost wasn't high. */
  fair: boolean;
  /** Whose trade it was and what they held before it: the new balance shows only once it has moved the right way. */
  account?: string;
  heldBefore?: bigint;
}

const READ_EVERY_MS = 4000;
const READS = 10;

export function SimpleDone({ trade, stock, row, delayed, onAgain }: { trade: FinishedTrade; stock: CbStock; row: TapeRow; delayed: boolean; onAgain: () => void }) {
  const { lang, t } = useLang();
  const text = t.simple.done;
  const { balance, refetchBalance } = useTokenBalance(stock.tokenAddress);
  const [reads, setReads] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const name = simpleName(stock);

  useEffect(() => {
    // The button that was pressed is gone, so a screen reader would be left nowhere.
    title.current?.focus({ preventScroll: true });
    if (!window.matchMedia('(min-width: 1100px)').matches) window.scrollTo(0, 0);
  }, []);

  const before = trade.heldBefore;
  const settled = balance !== undefined && before !== undefined && (trade.side === 'buy' ? balance > before : balance < before);
  // Read on for a while even once it has moved: a node that is behind may have answered with an earlier trade's balance.
  const reading = before !== undefined && reads < READS;
  useEffect(() => {
    if (!reading) return;
    const id = setTimeout(() => {
      void refetchBalance();
      setReads((n) => n + 1);
    }, READ_EVERY_MS);
    return () => clearTimeout(id);
  }, [reading, reads, refetchBalance]);

  const own = settled ? sharesOf(balance, stock, row) : null;
  const price = delayed ? null : sharePrice(row);
  return (
    <div className="simple-done" lang={lang}>
      <div className="simple-done-mark">
        <SymbolTile cashTicker={stock.cashTicker} size="lg" letter={name[0]} />
        <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <circle cx="16" cy="16" r="16" />
          <path d="M9.5 16.5l4.5 4.5 8.5-9.5" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      <h2 id="simple-trade-title" ref={title} tabIndex={-1}>
        {trade.side === 'buy' ? text.yours(name) : text.sold(name)}
      </h2>
      <p>{trade.side === 'buy' ? (trade.fair ? text.boughtFair : text.bought)(usd(trade.usd)) : text.got(tradeCents(trade.usd))}</p>
      <dl className="simple-facts">
        {(own !== null || (reading && !settled)) && (
          <div>
            <dt>{text.own}</dt>
            <dd>{own === null ? '…' : t.simple.shares(sharesFigure(own))}</dd>
          </div>
        )}
        {own !== null && own > 0 && price != null && (
          <div>
            <dt>{text.worth}</dt>
            <dd>{centsText(own * price)}</dd>
          </div>
        )}
        <div>
          <dt>{text.receipt}</dt>
          <dd>
            <a href={`https://basescan.org/tx/${trade.hash}`} target="_blank" rel="noopener noreferrer" className="emph-link simple-receipt">
              {text.open}&nbsp;<span className="ext-arrow">↗</span>
            </a>
          </dd>
        </div>
      </dl>
      <div className="simple-done-actions">
        <button type="button" className="btn btn-secondary" onClick={onAgain}>
          {text.again}
        </button>
        <Link href="/" className="btn">
          {t.simple.home}
        </Link>
      </div>
    </div>
  );
}
