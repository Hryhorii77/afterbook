'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useAccount } from 'wagmi';
import { USDC, type CbStock } from '@/lib/stocks/tokens';
import type { TapeRow } from '@/lib/market/tape';
import { MAX_SWAP_USD } from '@/lib/swap/swapConstants';
import { SLIPPAGE_BPS, type SwapQuote, type SwapSide } from '@/lib/swap/swap';
import type { Strings } from '@/lib/i18n/en';
import { usd, usdExact } from '@/lib/format';
import { simpleName } from '@/lib/stocks/simpleStocks';
import { BASE_ACCOUNT_FEE_USD, buyChoices, centsOf, dollarsOf, highCostShare, offTyped, type PriceCheck, rawForUsd, sellForUsd, sellPart, sharesFigure, sharesOf, SIMPLE_MIN_BUY_USD, tradeCostUsd, tradeFeeUsd, usdcFigure } from '@/lib/swap/simpleTrade';
import { ethAfterReserve, ethBuysEnabled } from '@/lib/swap/ethPay';
import { routeGasOf } from '@/lib/swap/dryRun';
import { USDC_FEE_RESERVE_RAW } from '@/lib/wallet/feeReserve';
import { WALLET_EARLY, WALLET_EXPIRED, WALLET_LOST, WALLET_STOPPED, WALLET_UNSENT } from '@/lib/wallet/walletStop';
import { useLang } from '../layout/Lang';
import { useNotify } from '../notifications/notify';
import { fmt, logSwapHash } from '../swap/swapClient';
import { WalletStep } from '../swap/WalletStep';
import {
  ACCOUNT_CHANGED,
  ACCOUNT_CHANGED_AFTER_APPROVAL,
  afterFeeReserve,
  buildSwap,
  leavesNoFeeRoom,
  parseAmount,
  ROUTE_WOULD_FAIL,
  ROUTE_WOULD_FAIL_AFTER_APPROVAL,
  SWAP_CANCELLED,
  SWAP_REPLACED,
  TX_UNKNOWN,
  useBusySignal,
  useLiveQuote,
  useReviewedSwap,
  useTokenBalance,
} from '../swap/useSwapWallet';
import { useEthBalance, useEthPrice, useEthReserve } from '../swap/useEthPay';
import { SimpleDone, type FinishedTrade } from './SimpleDone';
import { BASE_ACCOUNT_ID } from './StartScreen';

// Simple's Buy and Sell (plan task 8): the same trade as Pro's SwapPanel in plain words. The amount, then the exact numbers
// with the legal tick box, then one button. Every step that touches money is Pro's own (useSwapWallet.ts): the build and its
// checks on the server and in the browser, the exact approval, the dry run, the Builder Code and the caps. This file only
// chooses an amount and words. The price limit is always the default 0.5% (SLIPPAGE_BPS): one saved in Pro would rule here
// with nothing on screen to show it or change it. Amounts are dollars everywhere: a sale's and an ETH buy's become tokens or
// ETH when typed, and again if the price moves before the review: never behind a card. A tapped part, or "All" in ETH, stays
// the same tokens or ETH, and its dollars follow the price.

const SELL_PARTS = [25, 50, 100];
const MIN_BUY_CENTS = SIMPLE_MIN_BUY_USD * 100;
/** About 1.5 cents (2026-12-28), when an approval and a swap took under half a cent. */
const MIN_FEE_WEI = BigInt(10_000_000_000_000);
/** `dollarsOf` with its $ and thousands commas. */
const usdText = (dollars: string) => (Number(dollars) < 1 ? `$${dollars}` : usd(Number(dollars)));
const inUsdc = (raw: string | bigint) => `${usdcFigure(raw).slice(1)} USDC`;

/** The swap steps' own English messages, in the person's language and Simple's words; null for any other. */
function knownError(msg: string, text: Strings['simple']['trade'], name: string): string | null {
  if (msg === SWAP_CANCELLED) return text.declined;
  if (msg === ACCOUNT_CHANGED) return text.accountChanged;
  if (msg === ACCOUNT_CHANGED_AFTER_APPROVAL) return text.accountChangedApproved;
  if (msg === WALLET_STOPPED) return text.stopped;
  if (msg === WALLET_EXPIRED) return text.expired;
  if (msg === WALLET_UNSENT) return text.unsent;
  if (msg === WALLET_EARLY) return text.early;
  if (msg === WALLET_LOST) return text.lost;
  if (msg === TX_UNKNOWN || msg === SWAP_REPLACED) return text.unknown;
  if (msg === ROUTE_WOULD_FAIL) return text.wouldFail;
  if (msg === ROUTE_WOULD_FAIL_AFTER_APPROVAL) return text.wouldFailApproved;
  if (/ETH price|sequencer/.test(msg)) return text.ethPriceFailed;
  if (msg.startsWith('The price moved since you reviewed it')) return text.moved;
  if (/limited to/.test(msg)) return text.tooBig(name);
  return null;
}

export function SimpleSwap({
  stock,
  row,
  check,
  delayed,
  side,
  eligible,
  eligibility,
  onReview,
  onBusy,
  onFinished,
}: {
  stock: CbStock;
  row: TapeRow;
  /** The page's own price check, null when there is nothing to compare with. */
  check: PriceCheck | null;
  /** The prices on the page are old, so no cost can be worked out from them. */
  delayed: boolean;
  side: SwapSide;
  /** The legal tick box, kept by the page (it locks it while `onBusy` is true), shown at the last step. */
  eligible: boolean;
  eligibility: React.ReactNode;
  /** A new review is about to show: the page unticks the box, so it is ticked for every trade. */
  onReview: () => void;
  onBusy: (busy: boolean) => void;
  /** The Done screen is up: it has its own title and buttons. */
  onFinished: (finished: boolean) => void;
}) {
  const { lang, t } = useLang();
  const text = t.simple.trade;
  const { notify } = useNotify();
  const { connector } = useAccount();
  const name = simpleName(stock);
  const buying = side === 'buy';
  const noMarket = !!row.noMarket;

  const { balance, refetchBalance } = useTokenBalance(buying ? USDC.address : stock.tokenAddress);
  const { balance: held, refetchBalance: refetchHeld } = useTokenBalance(stock.tokenAddress);
  // Paying with ETH: Pro's own path (lib/swap/ethPay.ts), behind the same switch.
  const ethAllowed = ethBuysEnabled() && buying;
  const [payWith, setPayWith] = useState<'USDC' | 'ETH'>('USDC');
  const payEth = ethAllowed && payWith === 'ETH';
  const { ethBalance, refetchEth, ethFailed } = useEthBalance(ethAllowed);
  // Base Account takes its network fee in USDC, but with none it paid in ETH (owner's trades, 2026-12-28). Which it picks
  // between is not documented: the 5 cents in `feeInUsdc` are our own line, and under it ETH is kept back too. Asked of the
  // wallet itself, not of `canBatch`: other wallets batch too and pay in ETH, and `canBatch` is false for Base Account as
  // well until its capabilities are read, or if that fails.
  const isBaseAccount = connector?.id === BASE_ACCOUNT_ID;
  const { balance: usdcHeld, refetchBalance: refetchUsdc } = useTokenBalance(USDC.address);
  const feeInUsdc = isBaseAccount && usdcHeld !== undefined && usdcHeld >= USDC_FEE_RESERVE_RAW;
  /** Said only when sure: a Base Account with under half a cent of USDC can't pay its fee in it. From there to 5 cents, or
   *  with its USDC unread, either coin is possible: its USDC fee is counted, the card names no coin, and ETH is still kept back. */
  const feeInEth = !isBaseAccount || (usdcHeld !== undefined && usdcHeld < BigInt(5_000));
  const usdcCents = !buying || balance === undefined ? undefined : centsOf(isBaseAccount ? afterFeeReserve(balance) : balance, 1, USDC.decimals);
  const usdcShort = usdcCents !== undefined && usdcCents < MIN_BUY_CENTS;
  // Also read when the USDC is too little: the ETH may be enough, and is then offered.
  const { ethUsd, failed: ethPriceFailed } = useEthPrice(payEth || (ethAllowed && usdcShort && !!ethBalance));
  const [wei, setWei] = useState<bigint | null>(null);
  /** The account and balance whose "All" in ETH was tapped: the ETH then stays as it is and its dollars follow the price. */
  const [allEthOf, setAllEthOf] = useState<{ account?: string; balance?: bigint } | null>(null);
  // The amount in dollars, typed or tapped. A sale's `part` is the tokens it stands for (`percent` only when
  // a part was tapped: typed dollars stay as typed, even when they are all of it).
  const [dollars, setDollars] = useState('');
  const [part, setPart] = useState<{ percent: number | null; raw: bigint; of: bigint; account?: string } | null>(null);
  /** A token's price, which a sale's dollars need; without a fresh one only the parts can be tapped. */
  const tokenUsd = !buying && !delayed && row.tokenUsd ? row.tokenUsd : null;
  const amountIn = payEth ? wei : buying ? parseAmount(dollars, USDC.decimals) : part && part.raw > BigInt(0) ? part.raw : null;
  const amountKey = amountIn?.toString() ?? '';
  const belowMin = buying && amountIn !== null && Number(dollars) < SIMPLE_MIN_BUY_USD;
  const paying = payEth ? ethBalance : balance;
  const overBalance = amountIn !== null && paying !== undefined && amountIn > paying;
  const typeDollars = (next: string) => {
    setDollars(next);
    setAllEthOf(null);
    if (payEth) setWei(ethUsd ? rawForUsd(next, ethUsd, 18) : null);
    if (!buying) {
      const raw = tokenUsd && balance !== undefined ? sellForUsd(next, tokenUsd, balance, stock.decimals) : null;
      setPart(raw !== null && balance !== undefined ? { percent: null, raw, of: balance, account: address } : null);
    }
  };
  const buyOff = noMarket && buying;
  const { quote: liveQuote, quoteError, clearQuote } = useLiveQuote(amountKey && !belowMin && !buyOff ? `/api/swap/quote?symbol=${stock.symbol}&side=${side}&amountIn=${amountKey}${payEth ? '&payWith=ETH' : ''}` : null);
  // The preview can still be the last amount's for a moment.
  const quote = liveQuote && liveQuote.amountIn === amountKey && liveQuote.side === side && (liveQuote.payWith === 'ETH') === payEth ? liveQuote : null;

  // Shares, or the tokens themselves when shares per token couldn't be read: never a blank next to a button that trades.
  const sharesText = (raw: string | bigint) => {
    const n = sharesOf(raw, stock, row);
    return n == null ? `${fmt(raw, stock.decimals, 8)} ${stock.symbol}` : t.simple.shares(sharesFigure(n));
  };

  const [finished, setFinished] = useState<FinishedTrade | null>(null);
  /** What the Done screen says about the card that was confirmed. */
  const confirmed = useRef<Pick<FinishedTrade, 'fair' | 'account' | 'heldBefore'>>({ fair: false });

  /** The wallet has sent this trade and nothing says it failed: any error from here on leaves its outcome unknown. */
  const sent = useRef(false);
  const words = (msg: string) => (sent.current ? text.unknown : knownError(msg, text, name));
  const { address, busy, step, error, review, setReview, done, setDone, startReview, confirm, reset, canBatch, hasLeft } = useReviewedSwap({
    oneSignature: true,
    build: async () => buildSwap({ symbol: stock.symbol, side, amountIn: amountKey, account: address, slippageBps: SLIPPAGE_BPS, source: 'stock', ...(payEth ? { payWith: 'ETH' } : {}) }),
    sameTrade: (tx, reviewed) => tx.quote.amountIn === reviewed.quote.amountIn && tx.quote.symbol === reviewed.quote.symbol && tx.quote.side === reviewed.quote.side && tx.tokenIn === reviewed.tokenIn,
    texts: {
      declined: text.declined,
      declinedTitle: text.declinedTitle,
      declinedBody: text.declined,
      // An approval whose outcome couldn't be read (TX_UNKNOWN) comes before the trade is sent.
      failedTitle: (_, e) => (sent.current || [TX_UNKNOWN, SWAP_REPLACED].includes((e as Error).message) ? text.unknownTitle : text.failedTitle),
      say: (msg) => words(msg) ?? msg,
      leftTitle: text.leftTitle,
      approvalReverted: text.approvalReverted,
      reverted: text.reverted,
    },
    onStarted: (_, late) => {
      // An earlier try signed late says nothing about this one.
      if (!late) sent.current = true;
    },
    onStartFailed: () => {
      sent.current = false;
    },
    onSwapped: (tx, hash) => {
      const said = buying ? text.bought(sharesText(tx.quote.amountOut), name) : text.sold(usdcFigure(tx.quote.amountOut), name);
      setDone({ hash, text: said });
      const q = tx.quote;
      setFinished({ ...confirmed.current, hash, side, usd: !buying ? Number(q.amountOut) / 1e6 : q.payWith === 'ETH' ? q.amountInUsd : Number(q.amountIn) / 1e6 });
      setDollars('');
      setWei(null);
      setAllEthOf(null);
      setPart(null);
      // No Done screen for someone who left or whose wallet moved to another account: the notification stays, with the receipt.
      const unseen = hasLeft() || confirmed.current.account !== accountNow.current;
      notify({ kind: 'tx', tone: 'success', title: buying ? text.boughtTitle(name) : text.soldTitle(name), body: said, stay: unseen, ...(unseen && { href: `https://basescan.org/tx/${hash}` }) });
      const reread = () => {
        void refetchBalance();
        if (ethAllowed) void refetchEth();
        void refetchHeld();
        if (!buying) void refetchUsdc();
      };
      reread();
      // Once more: a node a block or two behind still answers the balance from before the trade.
      setTimeout(reread, 5000);
      void logSwapHash(hash, address);
    },
  });
  useBusySignal(busy !== null, onBusy);
  const accountNow = useRef(address);
  accountNow.current = address;
  // Another account's trade isn't this one's news; its notification stays.
  const over = done !== null && finished !== null && finished.account === address;
  useBusySignal(over, onFinished);

  // A card is only good for the amount and account it was built for, and not once the pool has emptied.
  useEffect(() => setReview(null), [amountKey, payEth, address, setReview]);
  useEffect(() => {
    if (buyOff && busy === null) setReview(null);
  }, [buyOff, busy, setReview]);

  // A tapped part is of one wallet's holding: another account, or more tokens arriving, and it is no longer that part.
  // Typed dollars mean the same whatever the balance, so they stay (the balance is read again after a trade, while someone may
  // already type the next one); only a card for more than is held now closes. With nothing left to sell they clear too.
  const partGone = part !== null && (part.account !== address || balance === BigInt(0) || (part.percent !== null && part.of !== balance));
  useEffect(() => {
    if (busy !== null || !partGone) return;
    setPart(null);
    setDollars('');
  }, [busy, partGone]);
  useEffect(() => {
    if (busy !== null || !part || partGone || balance === undefined || part.of === balance) return;
    // A card that is still covered stays as it is; the amount is worked out again once it closes.
    if (review && part.raw <= balance) return;
    if (review) setReview(null);
    // Against what is held now: the same dollars may have become all of it.
    setPart({ ...part, raw: (tokenUsd && sellForUsd(dollars, tokenUsd, balance, stock.decimals)) || part.raw, of: balance });
  }, [busy, review, part, partGone, balance, dollars, tokenUsd, stock.decimals, setReview]);
  const allEthGone = allEthOf !== null && (allEthOf.account !== address || allEthOf.balance !== ethBalance);
  useEffect(() => {
    if (busy !== null || !allEthGone) return;
    setAllEthOf(null);
    setWei(null);
    setDollars('');
  }, [busy, allEthGone]);
  // The box and the amount behind it stay the same money as the price moves or comes back after a gap: typed dollars get a
  // new amount, a tapped part gets new dollars. Never under a card or a trade, nor for a part just
  // cleared above.
  useEffect(() => {
    if (review || busy !== null) return;
    if (payEth && ethUsd && wei && allEthOf) {
      const next = (centsOf(wei, ethUsd, 18) / 100).toFixed(2);
      if (!allEthGone && next !== dollars) setDollars(next);
    } else if (payEth && ethUsd && dollars) {
      const next = rawForUsd(dollars, ethUsd, 18);
      if (next !== wei && (wei === null || offTyped(wei, dollars, ethUsd, 18))) setWei(next);
    }
    if (!part || partGone || !tokenUsd) return;
    if (part.percent !== null) {
      const next = dollarsOf(part.raw, tokenUsd, stock.decimals);
      if (next !== dollars) setDollars(next);
    } else if (dollars && offTyped(part.raw, dollars, tokenUsd, stock.decimals)) {
      const next = sellForUsd(dollars, tokenUsd, part.of, stock.decimals);
      if (next !== null && next !== part.raw) setPart({ ...part, raw: next });
    }
  }, [review, busy, payEth, ethUsd, dollars, wei, allEthOf, allEthGone, part, partGone, tokenUsd, stock.decimals]);
  const minFeeUsd = feeInEth ? 0 : BASE_ACCOUNT_FEE_USD;
  // The prices the card was built beside, and how its fee is paid: its quote stands still, so its cost must not move with the
  // live price or a balance read again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const card = useMemo(() => ({ row, delayed, minFeeUsd, feeInEth }), [review]);
  const beside = review ? card : { row, delayed, minFeeUsd, feeInEth };

  const ethReserve = useEthReserve(payEth || (ethAllowed && usdcShort), routeGasOf(quote?.routeGas));
  /** What can be spent, in cents: an ETH balance at the ETH price, less the fee's ETH (none when Base Account pays it in USDC).
   *  At most 1% under the cap, which the server checks at its own ETH price: a button must not offer what it then refuses. */
  const maxEthCents = MAX_SWAP_USD * 99;
  const ethCents = ethBalance === undefined || !ethUsd ? undefined : Math.min(centsOf(feeInUsdc ? ethBalance : ethAfterReserve(ethBalance, ethReserve), ethUsd, 18), maxEthCents);
  const spendable = payEth ? ethCents : usdcCents;
  // Notes only, as in Pro: the dry run and the wallet decide.
  const ethShort = payEth && !feeInUsdc && (feeInEth || usdcHeld !== undefined) && amountIn !== null && ethBalance !== undefined && amountIn <= ethBalance && amountIn + ethReserve > ethBalance;
  const noFeeRoom = buying && !payEth && isBaseAccount && amountIn !== null && balance !== undefined && leavesNoFeeRoom(amountIn, balance);
  // On what can be spent, so $0.10 in a wallet that pays its fee in USDC still says to add a little.
  // ETH: on the smallest buy plus a usual fee. The larger reserve is only for "All"; into it, the note above warns.
  const ethEnough = ethBalance !== undefined && !!ethUsd && centsOf(feeInUsdc ? ethBalance : ethAfterReserve(ethBalance, MIN_FEE_WEI), ethUsd, 18) >= MIN_BUY_CENTS;
  const cantAfford = buying && spendable !== undefined && (payEth ? !ethEnough : usdcShort);
  /** No ETH for a fee that is paid in ETH: having USDC to spend doesn't help then. Far under what "All" keeps back, which is six
   *  times a usual fee: this only catches a wallet that really can't pay one. */
  const noEthForFee = ethAllowed && feeInEth && ethBalance !== undefined && ethBalance < MIN_FEE_WEI;
  const other = !cantAfford ? null : payEth ? (usdcCents !== undefined && !usdcShort && !noEthForFee ? 'USDC' : null) : ethEnough ? 'ETH' : null;
  // Too little USDC, and the ETH isn't known: wait for it before saying "Add money", and say so if it can't be read.
  const ethUnknown = ethAllowed && !payEth && usdcShort && (ethBalance === undefined || (ethBalance > BigInt(0) && !ethUsd));
  const ethUnreadable = ethUnknown && (ethBalance === undefined ? ethFailed : ethPriceFailed);
  const otherUnread = ethUnknown && !ethUnreadable;
  const choices = buyChoices(spendable);
  const pickPayWith = (p: 'USDC' | 'ETH') => {
    if (p === payWith) return;
    setPayWith(p);
    setDollars('');
    setWei(null);
    setAllEthOf(null);
    clearQuote();
    if (p === 'ETH') void refetchEth();
    if (said === text.ethPriceFailed) reset();
  };
  const said = error && words(error);
  const costOf = (q: SwapQuote) => (beside.delayed ? null : tradeCostUsd(q, stock, beside.row, beside.minFeeUsd));
  const costText = (q: SwapQuote) => {
    const cost = costOf(q);
    return cost == null ? '—' : cost < 0.01 ? '<$0.01' : usd(cost);
  };
  const facts = (q: SwapQuote, minOut?: string) => {
    const high = highCostShare(q, costOf(q) ?? tradeFeeUsd(q, beside.minFeeUsd));
    return (
      <>
        <dl className="simple-facts">
          {(minOut !== undefined || !buying || payEth) && (
            <div>
              <dt>{buying ? text.youPay : text.youSell}</dt>
              <dd>{q.payWith === 'ETH' ? `${usd(q.amountInUsd)} · ${fmt(q.amountIn, 18, 8)} ETH` : buying ? inUsdc(q.amountIn) : sharesText(q.amountIn)}</dd>
            </div>
          )}
          <div>
            <dt>{text.youGet}</dt>
            <dd>{buying ? sharesText(q.amountOut) : usdcFigure(q.amountOut)}</dd>
          </div>
          {minOut !== undefined && (
            <div>
              <dt>{text.atLeast}</dt>
              <dd>{buying ? sharesText(minOut) : usdcFigure(minOut)}</dd>
            </div>
          )}
          <div>
            <dt>{text.cost}</dt>
            <dd>{costText(q)}</dd>
          </div>
          <div>
            <dt>{text.priceCheck}</dt>
            <dd className={check?.verdict === 'fair' ? 'basis-pos' : undefined}>{t.simple.check.short[check?.verdict ?? 'none']}</dd>
          </div>
        </dl>
        {high && <p className="geo-note">{text.costHigh[side](high)}</p>}
      </>
    );
  };

  const tapPart = (percent: number) => {
    if (balance === undefined) return;
    const raw = sellPart(balance, percent);
    setPart({ percent, raw, of: balance, account: address });
    setDollars(tokenUsd ? dollarsOf(raw, tokenUsd, stock.decimals) : '');
  };
  const nothing = !buying && balance === BigInt(0);
  const have = () => {
    if (payEth) return ethPriceFailed ? text.ethPriceFailed : ethBalance === undefined || !ethUsd ? text.reading : text.youHave(`${usd(centsOf(ethBalance, ethUsd, 18) / 100)} · ${fmt(ethBalance, 18, 6)} ETH`);
    if (balance === undefined) return text.reading;
    if (nothing) return text.nothingToSell(name);
    if (buying) return text.youHave(inUsdc(balance));
    return text.youHave(tokenUsd ? `${usdText(dollarsOf(balance, tokenUsd, stock.decimals))} · ${sharesText(balance)}` : sharesText(balance));
  };

  if (over) return <SimpleDone trade={finished} stock={stock} row={row} delayed={delayed} onAgain={() => setDone(null)} />;
  return (
    <div className="simple-swap" lang={lang}>
      {buyOff && busy === null ? (
        <p className="geo-note">{t.simple.noMarket(name)}</p>
      ) : review ? (
        <>
          {facts(review.quote, review.minAmountOut)}
          <p className="geo-note">
            {text.costNote}
            {beside.feeInEth && ` ${text.ethFee}`}
            {!canBatch && !payEth && ` ${text.twoSteps}`}
          </p>
          {eligibility}
          <WalletStep on={busy !== null} step={step} wide>
          <button type="button" className="btn simple-wide-btn" onClick={() => {
              if (!eligible) return;
              sent.current = false;
              const q = review.quote;
              confirmed.current = { fair: check?.verdict === 'fair' && !highCostShare(q, costOf(q) ?? tradeFeeUsd(q, beside.minFeeUsd)), account: address, heldBefore: held };
              // The balance on the page may be from before the last trade. Not waited for, and no use once this trade is sent.
              const pending = confirmed.current;
              void refetchHeld().then((r) => {
                if (r.data !== undefined && !sent.current) pending.heldBefore = r.data;
              });
              void confirm();
            }} disabled={busy !== null || !eligible}>
            {busy ? text.busy[busy as keyof typeof text.busy] : text[side]}
          </button>
          <button type="button" className="btn btn-secondary simple-wide-btn" onClick={() => setReview(null)} disabled={busy !== null}>
            {text.change}
          </button>
          </WalletStep>
        </>
      ) : (
        <>
          {ethAllowed && (
            <div className="carry-direction-toggle swap-side-toggle simple-pay" role="group" aria-label={text.payWith}>
              {(['USDC', 'ETH'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={payWith === p}
                  className={payWith === p ? 'carry-direction-tab carry-direction-tab-active' : 'carry-direction-tab'}
                  onClick={() => pickPayWith(p)}
                  disabled={busy !== null}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
          {buying || (tokenUsd && !nothing) ? (
            <label className="simple-amount">
              <span aria-hidden="true">$</span>
              <input
                inputMode="decimal"
                aria-label={text.amount}
                placeholder="0"
                value={dollars}
                style={{ width: `${Math.max(1, dollars.length) + 0.3}ch` }}
                onChange={(e) => {
                  const next = e.target.value.replace(',', '.').replace(/[^0-9.]/g, '');
                  // Under $1 a sale's box shows a hundredth of a cent, so that can be typed and deleted there too.
                  if (/^\d{0,6}(\.\d{0,2})?$/.test(next) || (!buying && /^0*\.\d{0,4}$/.test(next))) typeDollars(next);
                }}
                disabled={busy !== null || (payEth && !ethUsd) || (!buying && balance === undefined)}
              />
            </label>
          ) : (
            <p className="simple-amount">{sharesText(part?.raw ?? BigInt(0))}</p>
          )}
          <p className="simple-have">{have()}</p>
          <div className="simple-choices" role="group" aria-label={text.choices}>
            {buying
              ? [...choices.picks, ...(choices.all === null ? [] : ['all' as const])].map((n) => {
                  const amount = n === 'all' ? choices.all! : n;
                  const on = n === 'all' && allEthOf !== null ? true : dollars !== '' && Number(dollars) === amount;
                  return (
                    <button
                      key={n}
                      type="button"
                      className={`preset-btn${on ? ' preset-btn-active' : ''}`}
                      aria-pressed={on}
                      onClick={() => {
                        typeDollars(Number.isInteger(amount) ? String(amount) : amount.toFixed(2));
                        // At the cap the dollars are the limit, so they stay and the ETH follows, as when typed.
                        if (n === 'all' && payEth && ethCents !== maxEthCents) setAllEthOf({ account: address, balance: ethBalance });
                      }}
                      disabled={busy !== null || (payEth && !ethUsd)}
                    >
                      {n === 'all' ? text.all : usdExact(n)}
                    </button>
                  );
                })
              : !nothing &&
                SELL_PARTS.map((n) => {
                  const on = part !== null && (part.percent === n || (n === 100 && part.raw === part.of));
                  return (
                    <button key={n} type="button" className={`preset-btn${on ? ' preset-btn-active' : ''}`} aria-pressed={on} onClick={() => tapPart(n)} disabled={busy !== null || !balance}>
                      {n === 100 ? text.all : `${n}%`}
                    </button>
                  );
                })}
          </div>
          {belowMin && !cantAfford && <p className="geo-note">{text.min(usdExact(SIMPLE_MIN_BUY_USD))}</p>}
          {overBalance && !cantAfford && <p className="geo-note">{text.tooMuch}</p>}
          {noFeeRoom && !cantAfford && <p className="geo-note">{text.keepFee}</p>}
          {ethShort && !cantAfford && <p className="geo-note">{text.keepEth}</p>}
          {payEth && cantAfford && <p className="geo-note">{text.ethTooLittle(usdExact(SIMPLE_MIN_BUY_USD))}</p>}
          {other && busy === null && (
            <>
              <p className="geo-note">{text.otherCoin(other === 'ETH' ? usd(centsOf(ethBalance!, ethUsd!, 18) / 100) : usdcFigure(balance!), other)}</p>
              <button type="button" className="btn simple-wide-btn" onClick={() => pickPayWith(other)}>
                {text.payWithCoin(other)}
              </button>
            </>
          )}
          {noEthForFee && !usdcShort && <p className="geo-note">{text.ethFee}</p>}
          {quote && !overBalance && facts(quote)}
          {quoteError && amountKey && !belowMin && !overBalance && <p className="geo-note">{/limited to/.test(quoteError) ? text.tooBig(name) : text.priceFailed}</p>}
          {otherUnread && busy === null && <p className="geo-note">{text.reading}</p>}
          {ethUnreadable && busy === null && <p className="geo-note">{text.ethUnread}</p>}
          {cantAfford && !other && !otherUnread && !(payEth && !usdcShort) && balance !== undefined && address && busy === null && <AddUsdc address={address} refetch={() => (refetchBalance(), ethAllowed && refetchEth())} feeShort={centsOf(balance, 1, USDC.decimals) >= MIN_BUY_CENTS} />}
          {/* Also while a trade is with the wallet: buying with everything leaves a balance under the minimum. */}
          {(busy !== null || (!cantAfford && !nothing)) && (
            <WalletStep on={busy !== null} step={step} wide>
              <button
                type="button"
                className="btn simple-wide-btn"
                onClick={() => {
                  sent.current = false;
                  onReview();
                  void startReview();
                }}
                disabled={busy !== null || amountIn === null || belowMin || overBalance || !quote || (payEth && !ethUsd)}
              >
                {busy ? text.busy[busy as keyof typeof text.busy] : text.next}
              </button>
            </WalletStep>
          )}
        </>
      )}
      {error && (
        <p className="geo-note geo-note-blocked" role="alert" lang={said || Object.values(text).includes(error) ? lang : 'en'}>
          {said ?? error}
        </p>
      )}
    </div>
  );
}

/** Too little in the wallet for the smallest buy, or "Add money" on Home (`title`): where to send USDC. Its own screens come with the plan's "Add money" tasks. */
export function AddUsdc({ address, refetch, feeShort, title }: { address: `0x${string}`; refetch: () => unknown; feeShort: boolean; title?: string }) {
  const { t } = useLang();
  const text = t.simple.trade;
  const [copied, setCopied] = useState(false);
  const latest = useRef(refetch);
  latest.current = refetch;
  useEffect(() => {
    const id = setInterval(() => document.visibilityState === 'visible' && latest.current(), 15_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);
  return (
    <div className="simple-add">
      <h3>{title ?? text.addTitle}</h3>
      {feeShort && <p>{text.addForFee(usdExact(SIMPLE_MIN_BUY_USD))}</p>}
      <p>{text.addBody}</p>
      <code>{address}</code>
      <button type="button" className="btn btn-secondary simple-wide-btn" onClick={() => navigator.clipboard.writeText(address).then(() => setCopied(true), () => {})}>
        {copied ? t.wallet.copied : t.wallet.copy}
      </button>
      <p>{text.addWait}</p>
    </div>
  );
}
