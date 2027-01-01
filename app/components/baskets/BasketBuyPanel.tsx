'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatUnits, type Hex } from 'viem';
import { KYBER_ROUTER, type SwapTx } from '@/lib/swap/swap';
import { USDC } from '@/lib/stocks/tokens';
import type { BasketLeg } from '@/lib/build/customBasket';
import { basketAmountProblem, legFloor, splitBasketUsdc, type BasketLegAmount } from '@/lib/swap/basketBuy';
import { basketBatchCalls } from '@/lib/swap/basketBatch';
import { leftBasketText, LeftPageError, openInWallet, stopReason } from '@/lib/swap/leftPage';
import { walletStopOf } from '@/lib/wallet/walletStop';
import { WalletConnectButton } from '../layout/WalletConnectButton';
import { useNotify } from '../notifications/notify';
import { fmt, logSwapHash, usd, venueNames } from '../swap/swapClient';
import { ACCOUNT_CHANGED, afterFeeReserve, BATCH_FAILED, FEE_RESERVE_NOTE, leavesNoFeeRoom, SWAP_CANCELLED, buildSwap, parseAmount, useBusySignal, useSwapWallet, useTokenBalance, useTxRun } from '../swap/useSwapWallet';
import { GetUsdcGuide } from '../swap/GetUsdcGuide';
import { SlippageControl, useSlippage } from '../swap/slippage';
import { NETWORK_FEE_NOTE } from '@/lib/wallet/feeReserve';
import { WalletStep, WalletStepAlone } from '../swap/WalletStep';

// Buy a /build basket in one go: one USDC amount, split by the basket's weights, one KyberSwap swap
// per stock. Every leg is built and checked by the server exactly like a single swap (lib/swap/swap.ts);
// the wallet approves exactly the basket's total for the router once, then signs one swap per leg,
// each with Afterbook's Builder Code (the wallet steps are useSwapWallet.ts). A leg is rebuilt just before it is signed and only sent if its
// minimum is at least the "at least" figure on the review card. Anything that stops the run stops
// it: what was bought is stated, nothing is retried on its own. Leaving the page stops it too, before the
// next wallet request (2026-12-24); a notification then says what was bought (lib/swap/leftPage.ts).
//
// One signature (2026-11-17): a wallet that can run a batch atomically on Base (Base Account) gets the
// approval (if needed) and every swap as one batch (lib/swap/basketBatch.ts); a review over a minute old,
// or made for another account, is rebuilt and held to the same "at least" floors first. It goes through
// together or not at all. A rule run
// (onRunSent set) keeps the one-swap-at-a-time flow: its pending record is keyed by a transaction hash,
// which a batch doesn't have until it is mined.

/** Pause after each confirmed leg before asking for the next. On the owner's first real basket
 *  (2026-10-14) Rabby simulated the second swap a moment after the first confirmed and showed a false
 *  "TRANSFER_FROM_FAILED": its simulation counted the first swap twice (pending and mined), so it saw
 *  no allowance left. The same swap simulated fine on-chain and went through seconds later. */
const LEG_PAUSE_MS = 4000;
const SWITCHED = 'Your wallet switched to another account or disconnected, so this stopped';
/** A one-signature batch signs the reviewed swaps as they are while the review is this fresh (as a single
 *  swap does, useReviewedSwap); older, every leg is rebuilt first, REBUILD_GAP_MS apart. Rebuilding all
 *  legs straight after the review's own builds got KyberSwap's 429 in testing (2026-11-18). */
const BATCH_FRESH_MS = 60_000;
const REBUILD_GAP_MS = 1000;

interface StockInfo {
  symbol: string;
  decimals: number;
}

type LegStatus = 'waiting' | 'sending' | 'done' | 'stopped';
interface Progress {
  symbol: string;
  status: LegStatus;
  hash?: string;
  text?: string;
}
interface Review {
  legs: { plan: BasketLegAmount; tx: SwapTx }[];
  at: number;
  /** The account the swaps were built to pay: a review is never signed as built from another one. */
  account: `0x${string}`;
}

export function BasketBuyPanel({
  legs,
  stocks,
  onBusy,
  defaultUsd,
  maxUsd,
  maxLabel = 'This run',
  onRunAsked,
  onRunSent,
  onRunDone,
  onRunNothing,
  onUnknown,
  noRest,
  source = 'basket',
  planId,
  emptySymbols = [],
}: {
  legs: BasketLeg[];
  stocks: StockInfo[];
  onBusy?: (busy: boolean) => void;
  /** Prefills the amount box (the trade plan's basket); what the person types is what they buy. */
  defaultUsd?: number;
  /** A /rules rebalance run: the most it may spend; a bigger total can't be reviewed. */
  maxUsd?: number;
  /** Names what `maxUsd` caps in the over-cap note: a rule's run, or an agent's plan link. */
  maxLabel?: string;
  /** Bookkeeping for a rule run (nothing here changes what is built, approved or signed). The wallet
   *  sent the run's first swap: the run is pending from here, so a closed tab can't invite a second. */
  onRunSent?: (totalUsd: number, hash: Hex) => void;
  /** The wallet is being asked for one of the run's swaps (`later`: the first was sent already); what it returns runs once that
   *  request can't be signed any more, or its hash is known. */
  onRunAsked?: (usd: number, later: boolean) => () => void;
  /** The run ended with at least one swap mined: what was paid (a swap sent but not known to have failed
   *  counts), every hash, and the stocks not bought. Also called after a one-signature batch succeeds. */
  /** `late`: the last swap was signed after Cancel and isn't known to be mined; `paidUsd` counts it, `hashes` doesn't. */
  onRunDone?: (r: { paidUsd: number; hashes: Hex[]; notBought: string[]; late?: { hash: Hex | null; usd: number } }) => void;
  /** The run's first swap was mined and reverted, or cancelled in the wallet: nothing was bought. */
  onRunNothing?: (firstSwap: Hex) => void;
  /** A swap (or the one-signature basket) was sent but its outcome couldn't be read: it may have been bought. */
  onUnknown?: () => void;
  /** A rule run is one buy: no "Review the rest" after it stops. */
  noRest?: boolean;
  /** For the swap metrics only (lib/swap/swapLog.ts): 'agent' on an agent's saved plan link, 'telegram' on one from the bot's /plan. */
  source?: 'basket' | 'agent' | 'telegram';
  /** A plan link's id (/plan/<id>): sent with each leg's build so the fills show on that plan's receipts. Label only. */
  planId?: string;
  /** Stocks of this basket that lost their real market after the panel was used: nothing that includes one can be reviewed
   *  or bought any more. A run already going is left alone (the server refuses that stock's swap). */
  emptySymbols?: string[];
}) {
  const { notify } = useNotify();
  const wallet = useSwapWallet();
  const { address } = wallet;
  const { busy, setBusy, error, run, whenIdle } = useTxRun({
    declined: 'Declined in your wallet. That step was not submitted.',
    declinedTitle: 'Declined',
    declinedBody: 'That step was not submitted.',
    failedTitle: 'Basket buy stopped',
    leftTitle: 'You left during a basket buy',
  });

  const [amount, setAmount] = useState(defaultUsd != null && Number.isFinite(defaultUsd) && defaultUsd > 0 ? String(Math.floor(defaultUsd * 100) / 100) : '100');
  const slippageBps = useSlippage();
  const [review, setReview] = useState<Review | null>(null);
  const [progress, setProgress] = useState<Progress[] | null>(null);
  /** Legs not bought yet after a run stopped: "Buy the rest" reviews just these. */
  const [rest, setRest] = useState<BasketLegAmount[] | null>(null);
  /** This run approved the router: if it then stops before every leg is bought, say what is left approved. */
  const [approvedFor, setApprovedFor] = useState<BasketLegAmount[] | null>(null);
  /** The one stock whose swap was sent with an outcome that couldn't be read (one swap at a time): never told as not bought. */
  const [unknownSymbol, setUnknownSymbol] = useState<string | null>(null);
  /** Stocks signed after Cancel: never offered as the rest while this panel is open, only in the whole basket. */
  const [late, setLate] = useState<string[]>([]);
  /** How many late answers came in: a review being prepared meanwhile is dropped. */
  const lates = useRef(0);
  /** The account the last run was on: what it bought and approved is that account's. */
  const [runAccount, setRunAccount] = useState<string | null>(null);
  /** A swap was sent whose outcome couldn't be read (it may have bought): the run isn't "nothing bought". */
  const [maybeSent, setMaybeSent] = useState(false);
  // Lets the page lock its Buy/Sell switch and eligibility box while a run is asking the wallet.
  useBusySignal(busy !== null, onBusy);
  // A review is only valid for the slippage limit it was built with.
  useEffect(() => setReview(null), [slippageBps]);
  // ...and for the account it was built for (each swap pays that account).
  useEffect(() => setReview(null), [address]);
  // A card reviewed before one of its stocks lost its market must not be signed: the first legs would be bought, the rest refused.
  const hasEmpty = (l: BasketLegAmount[]) => l.some((x) => emptySymbols.includes(x.symbol));
  const reviewOff = busy === null && !!review && hasEmpty(review.legs.map((l) => l.plan));
  useEffect(() => {
    if (reviewOff) setReview(null);
  }, [reviewOff]);

  const decimalsOf = (symbol: string) => stocks.find((s) => s.symbol === symbol)?.decimals ?? 8;

  const { balance, refetchBalance } = useTokenBalance(USDC.address);
  const totalRaw = parseAmount(amount, USDC.decimals);
  const plan = totalRaw ? splitBasketUsdc(totalRaw, legs) : null;
  const problem = totalRaw ? basketAmountProblem(totalRaw, legs) : null;
  const overBalance = totalRaw !== null && balance !== undefined && totalRaw > balance;
  // The trade plan sized its basket to the person's cost limit at `defaultUsd`: more than that is
  // allowed (the swap checks still apply) but no longer what the plan checked, so say so.
  const sizedRaw = defaultUsd != null && Number.isFinite(defaultUsd) && defaultUsd > 0 ? parseAmount(String(Math.floor(defaultUsd * 100) / 100), USDC.decimals) : null;
  const overSized = totalRaw !== null && sizedRaw !== null && totalRaw > sizedRaw;
  // A rule run's cap, in raw USDC (whole cents, as SwapPanel's maxUsd).
  const maxRaw = maxUsd != null && Number.isFinite(maxUsd) && maxUsd > 0 ? BigInt(Math.round(maxUsd * 100)) * BigInt(10 ** (USDC.decimals - 2)) : null;
  const overMax = totalRaw !== null && maxRaw !== null && totalRaw > maxRaw;

  const buildLeg = async (leg: BasketLegAmount): Promise<SwapTx> => {
    const tx = await buildSwap({ symbol: leg.symbol, side: 'buy', amountIn: leg.amountIn.toString(), account: address, source, slippageBps, ...(planId ? { planId } : {}) });
    if (tx.quote.symbol !== leg.symbol || tx.quote.side !== 'buy' || tx.quote.amountIn !== leg.amountIn.toString()) throw new Error('Refused: the server built a different trade.');
    return tx;
  };

  const startReview = (legsToBuy: BasketLegAmount[]) =>
    run('review', async () => {
      const seen = lates.current;
      setProgress(null);
      const built = [];
      for (const leg of legsToBuy) built.push({ plan: leg, tx: await buildLeg(leg) });
      if (lates.current !== seen) throw new Error('An earlier request went through in your wallet, so this review was dropped. Check your balance before you review again.');
      setReview({ legs: built, at: Date.now(), account: address! });
    });

  // One signature for the whole basket, when the wallet can and this isn't a rule run.
  const oneSignature = wallet.canBatch && !onRunSent;

  const confirmBatch = () =>
    run('rebuild', async () => {
      if (!address || !review) return;
      await wallet.ensureBase();
      setRunAccount(address);
      setRest(null);
      setApprovedFor(null);
      setMaybeSent(false);
      setUnknownSymbol(null);
      // A review over a minute old: every leg rebuilt now and held to its card's "at least" figure, before
      // anything is signed. A fresher one is signed as reviewed (each swap's own minimum protects it).
      const stale = Date.now() - review.at > BATCH_FRESH_MS || review.account.toLowerCase() !== address.toLowerCase();
      const fresh: SwapTx[] = [];
      for (const [i, { plan: leg, tx: reviewed }] of review.legs.entries()) {
        if (!stale) {
          fresh.push(reviewed);
          continue;
        }
        if (i > 0) await new Promise((r) => setTimeout(r, REBUILD_GAP_MS));
        const tx = await buildLeg(leg);
        if (BigInt(tx.minAmountOut) < legFloor(BigInt(reviewed.minAmountOut))) {
          throw new Error(`${leg.symbol}'s price moved below the "at least" amount since your review, so nothing was sent. Review it again.`);
        }
        fresh.push(tx);
      }
      const total = review.legs.reduce((s, l) => s + l.plan.amountIn, BigInt(0));
      const needsApproval = (await wallet.routerAllowance(USDC.address)) < total;
      const calls = basketBatchCalls(fresh, needsApproval);

      const status: Progress[] = review.legs.map((l) => ({ symbol: l.plan.symbol, status: 'sending' }));
      setProgress([...status]);
      setBusy('batch');
      let signed = false;
      let hashes: Hex[] = [];
      try {
        hashes = await wallet.sendBatch(calls, () => {
          signed = true;
          setBusy('confirm-batch');
        }, () => {
          // Signed after Cancel: it may have bought the basket, so this one isn't offered again.
          lates.current++;
          setMaybeSent(true);
          whenIdle(() => setReview(null));
          onUnknown?.();
        });
        review.legs.forEach(({ plan: leg }, i) => {
          status[i] = { symbol: leg.symbol, status: 'done', hash: hashes[hashes.length - 1], text: `${fmt(fresh[i].quote.amountOut, decimalsOf(leg.symbol))} ${leg.symbol} for ${fmt(leg.amountIn, USDC.decimals, 2)} USDC` };
        });
        setProgress([...status]);
        for (const h of hashes) void logSwapHash(h, address);
      } catch (e) {
        // Declined, or reverted as one atomic batch: nothing was bought or approved. Anything else may have gone through.
        const msg = walletStopOf(e)?.message ?? (e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message ?? '';
        // Refused before the wallet accepted it (declined, or the wallet couldn't take the batch): nothing was
        // sent, so the review stays and Buy can be pressed again. Accepted, then an atomic failure: nothing
        // bought. Accepted, anything else: it may have gone through.
        if (!signed) {
          setProgress(null);
          if (wallet.hasLeft()) throw new LeftPageError(leftBasketText({ side: 'buy', done: [], notDone: [], open: openInWallet(e) ? 'the basket' : null, reason: stopReason(e, 'the basket') }), undefined, openInWallet(e), e);
          throw e;
        }
        setProgress(review.legs.map((l) => ({ symbol: l.plan.symbol, status: 'stopped' })));
        if (msg !== BATCH_FAILED) {
          setMaybeSent(true);
          onUnknown?.();
        }
        setReview(null);
        void refetchBalance();
        throw e;
      }
      setReview(null);
      void refetchBalance();
      // Bookkeeping only (an agent's plan link closes its basket after one buy; a rule run never batches).
      onRunDone?.({ paidUsd: Number(total) / 1e6, hashes, notBought: [] });
      notify({ kind: 'tx', tone: 'success', title: 'Basket bought', body: status.map((s) => s.text).join(' · '), stay: wallet.hasLeft() });
    });

  const confirm = () =>
    run('approve', async () => {
      if (!address || !review) return;
      await wallet.ensureBase();

      // Exactly the reviewed total, never unlimited, and only ever for the router.
      const total = review.legs.reduce((s, l) => s + l.plan.amountIn, BigInt(0));
      const allowance = await wallet.routerAllowance(USDC.address);
      setRunAccount(address);
      setRest(null);
      setApprovedFor(null);
      setMaybeSent(false);
      setUnknownSymbol(null);
      // The approval's block, so each leg's gas measurement waits for a node that has it (sendSwap).
      let approvalBlock: bigint | undefined;
      if (allowance < total) {
        // From the moment it is signed the router may spend the total, so a stop before any leg is bought still says so.
        const approvalReverted = 'The USDC approval reverted onchain. Nothing was bought; only the network fee was paid.';
        let approvalSigned = false;
        try {
          approvalBlock = await wallet.approveExact(USDC.address, total, approvalReverted, () => {
            approvalSigned = true;
            setApprovedFor(review.legs.map((l) => l.plan));
          });
        } catch (e) {
          // A mined revert means the router was never approved: don't say it may still spend the USDC.
          const reverted = (e as Error).message === approvalReverted;
          if (reverted) setApprovedFor(null);
          // The person left: the notification has to say nothing was bought, and what the router may still spend.
          if (wallet.hasLeft()) {
            throw new LeftPageError(
              leftBasketText({
                side: 'buy',
                done: [],
                notDone: review.legs.map((l) => l.plan.symbol),
                reason: reverted ? 'The USDC approval reverted onchain; only the network fee was paid' : stopReason(e, 'the approval'),
                approved: approvalSigned && !reverted ? `${fmt(total, USDC.decimals, 2)} USDC` : null,
              }),
              undefined,
              openInWallet(e),
            );
          }
          throw e;
        }
      }

      const status: Progress[] = review.legs.map((l) => ({ symbol: l.plan.symbol, status: 'waiting' }));
      setProgress([...status]);
      const legsLeft = () => review.legs.filter((_, j) => status[j].status !== 'done').map((l) => l.plan);
      // Rule-run bookkeeping only (onRunSent / onRunDone / onRunNothing): what was sent and mined.
      let firstSent: Hex | null = null;
      const minedHashes: Hex[] = [];
      let paidRaw = BigInt(0);
      for (let i = 0; i < review.legs.length; i++) {
        const { plan: leg, tx: reviewed } = review.legs[i];
        status[i] = { ...status[i], status: 'sending' };
        setProgress([...status]);
        let sentThis: Hex | null = null;
        const reverted = `${leg.symbol}'s swap reverted onchain (its price may have moved past the limit, or a step in the route failed); that USDC did not move, only the network fee was paid.`;
        try {
          // Rebuilt just before signing (prices move between legs). Sent only if it is the same trade
          // with a minimum at or above the review card's "at least" figure for this leg.
          setBusy(`leg-${i}`);
          wallet.mustBeOnScreen();
          const tx = await buildLeg(leg);
          if (BigInt(tx.minAmountOut) < legFloor(BigInt(reviewed.minAmountOut))) {
            throw new Error(`${leg.symbol}'s price moved below the "at least" amount since your review, so it was not bought.`);
          }
          const hash = await wallet.sendSwap(
            tx,
            reverted,
            (h) => {
              setBusy(`confirm-${i}`);
              sentThis = h;
              if (!firstSent) {
                firstSent = h;
                onRunSent?.(Number(total) / 1e6, h);
              }
            },
            approvalBlock,
            // Signed after Cancel: counted as bought, as any swap whose outcome isn't known.
            (h) => {
              whenIdle(() => setReview(null));
              setMaybeSent(true);
              lates.current++;
              setLate((l) => [...l, leg.symbol]);
              onUnknown?.();
              onRunDone?.({
                paidUsd: Number(paidRaw + leg.amountIn) / 1e6,
                hashes: minedHashes,
                late: { hash: h, usd: Number(leg.amountIn) / 1e6 },
                notBought: legsLeft().map((l) => l.symbol).filter((s) => s !== leg.symbol),
              });
            },
            () => onRunAsked?.(Number(leg.amountIn) / 1e6, firstSent !== null),
          );
          minedHashes.push(hash);
          paidRaw += leg.amountIn;
          status[i] = { symbol: leg.symbol, status: 'done', hash, text: `${fmt(tx.quote.amountOut, decimalsOf(leg.symbol))} ${leg.symbol} for ${fmt(leg.amountIn, USDC.decimals, 2)} USDC` };
          setProgress([...status]);
          void logSwapHash(hash, address);
          if (i < review.legs.length - 1) {
            setBusy(`pause-${i + 1}`);
            await new Promise((r) => setTimeout(r, LEG_PAUSE_MS));
          }
        } catch (e) {
          status[i] = { ...status[i], status: 'stopped' };
          setProgress([...status]);
          setRest(legsLeft());
          setReview(null);
          void refetchBalance();
          // Only a mined revert or a wallet cancel is known to have bought nothing; a receipt that couldn't
          // be read, or an unknown replacement, may still swap, so it counts as paid (and its hash is kept).
          const msg = (e as Error).message;
          const failedForSure = msg === reverted || msg === SWAP_CANCELLED;
          const maybe = sentThis && !failedForSure ? (sentThis as Hex) : null;
          if (maybe) {
            setMaybeSent(true);
            setUnknownSymbol(leg.symbol);
            onUnknown?.();
          }
          if (minedHashes.length || maybe) {
            onRunDone?.({
              paidUsd: Number(paidRaw + (maybe ? leg.amountIn : BigInt(0))) / 1e6,
              hashes: maybe ? [...minedHashes, maybe] : minedHashes,
              notBought: legsLeft().map((l) => l.symbol).filter((s) => !(maybe && s === leg.symbol)),
            });
          } else if (firstSent && failedForSure) {
            onRunNothing?.(firstSent);
          }
          // The person left: the list above is gone with the page, so the notification has to say it all.
          // So has the error after an account switch: a rule run's page closes this panel for the new account.
          const switched = msg === ACCOUNT_CHANGED;
          if (wallet.hasLeft() || switched) {
            const left = legsLeft();
            const open = left.reduce((s, l) => s + l.amountIn, BigInt(0));
            const text = leftBasketText({
              side: 'buy',
              done: status.filter((s) => s.status === 'done').map((s) => s.symbol),
              unknown: maybe ? leg.symbol : null,
              open: !maybe && openInWallet(e) ? leg.symbol : null,
              notDone: left.map((l) => l.symbol),
              reason: maybe ? null : switched ? SWITCHED : msg === SWAP_CANCELLED ? `You cancelled ${leg.symbol}’s swap in your wallet` : stopReason(e, leg.symbol),
              approved: open > BigInt(0) ? `${fmt(open, USDC.decimals, 2)} USDC${switched ? ' from the first account' : ''}` : null,
            });
            throw switched ? new Error(text) : new LeftPageError(text, undefined, !maybe && openInWallet(e), e);
          }
          throw e;
        }
      }
      onRunDone?.({ paidUsd: Number(paidRaw) / 1e6, hashes: minedHashes, notBought: [] });
      setReview(null);
      setApprovedFor(null);
      void refetchBalance();
      notify({ kind: 'tx', tone: 'success', title: 'Basket bought', body: status.map((s) => s.text).join(' · '), stay: wallet.hasLeft() });
    });

  if (!address) {
    return (
      <>
        <p className="geo-note" style={{ marginTop: 0 }}>Connect a wallet on Base to buy this basket.</p>
        <WalletConnectButton />
        <WalletStepAlone on={busy !== null} />
      </>
    );
  }

  const legCount = review?.legs.length ?? 0;
  const label = (() => {
    if (!busy) return null;
    if (busy === 'review') return 'Preparing…';
    if (busy === 'approve') return 'Approve USDC in wallet…';
    if (busy === 'rebuild') return 'Getting the latest prices…';
    if (busy === 'batch') return 'Confirm in your wallet (one signature)…';
    if (busy === 'confirm-batch') return 'Confirming onchain…';
    const [kind, idx] = busy.split('-');
    const sym = review?.legs[Number(idx)]?.plan.symbol ?? '';
    if (kind === 'pause') return `Getting ${sym} ready…`;
    return kind === 'leg' ? `Confirm ${sym} in wallet (${Number(idx) + 1} of ${legCount})…` : `Confirming ${sym} onchain…`;
  })();
  // The stopped run was another account's (the wallet switched since): its leftovers aren't this account's to use.
  const ranOnOther = runAccount !== null && !!address && runAccount.toLowerCase() !== address.toLowerCase();
  const unread = [...new Set([...late, ...(unknownSymbol ? [unknownSymbol] : [])])];
  const unreadSent = unread.length > 1 ? `${unread.join(', ')} were sent, but their outcome` : `${unread[0]} was sent, but its outcome`;
  const notBought = (rest ?? []).filter((l) => !unread.includes(l.symbol));
  const unknownNote = unread.length ? `${unreadSent} couldn’t be read: check your wallet activity before buying again. ` : '';
  const bought = progress?.filter((p) => p.status === 'done') ?? [];
  const reviewTotal = review?.legs.reduce((s, l) => s + l.plan.amountIn, BigInt(0)) ?? BigInt(0);
  const feeBps = review?.legs[0]?.tx.quote.feeBps ?? 0;

  return (
    <div className="swap-panel">
      <p className="geo-note" style={{ marginTop: 0 }}>
        Your wallet: {balance !== undefined ? `${fmt(balance, USDC.decimals)} USDC` : '…'} on Base
      </p>
      <div className="basket-row">
        <input
          inputMode="decimal"
          aria-label="USDC to spend on the basket"
          placeholder="USDC amount"
          className="basket-amount"
          value={amount}
          onChange={(e) => {
            const next = e.target.value.replace(/[^0-9.]/g, '');
            if (/^\d*\.?\d{0,6}$/.test(next)) {
              setAmount(next);
              setReview(null);
            }
          }}
          disabled={busy !== null}
        />
        {/* Base Account usually takes its network fee in USDC from this wallet: Max leaves a few cents (lib/wallet/feeReserve.ts). */}
        <button type="button" className="btn btn-secondary" onClick={() => balance !== undefined && setAmount(formatUnits(wallet.canBatch ? afterFeeReserve(balance) : balance, USDC.decimals))} disabled={busy !== null || !balance}>
          Max
        </button>
        {!review && (
          // The card can go while the wallet is asked (another account there): the way to open it or cancel must not.
          <WalletStep on={busy !== null}>
            <button type="button" className="btn" onClick={() => plan && startReview(plan)} disabled={busy !== null || !plan || !!problem || overBalance || overMax || emptySymbols.length > 0}>
              {label ?? 'Review'}
            </button>
          </WalletStep>
        )}
      </div>
      {overBalance && <p className="geo-note">That is more USDC than your wallet holds on Base.</p>}
      {wallet.canBatch && totalRaw !== null && balance !== undefined && leavesNoFeeRoom(totalRaw, balance) && <p className="geo-note">{FEE_RESERVE_NOTE}</p>}
      <GetUsdcGuide balance={balance} needed={totalRaw} refetch={refetchBalance} />
      {overMax && maxUsd != null && <p className="geo-note">{maxLabel} is at most {usd(maxUsd)}.</p>}
      {overSized && !overMax && (
        <p className="geo-note">
          That is more than the {usd(Number(sizedRaw) / 1e6)} the plan sized, so a stock may cost more to trade than your limit. The review below shows each swap’s minimum before you sign.
        </p>
      )}
      {!review && <SlippageControl disabled={busy !== null} />}
      {problem && <p className="geo-note">{problem}</p>}
      {plan && !problem && !review && (
        <p className="geo-note">Splits into {plan.map((l) => `${l.symbol} ${usd(Number(l.amountIn) / 1e6)}`).join(' · ')}, one swap each.</p>
      )}

      {review && (
        <div className="swap-review">
          <dl>
            {review.legs.map(({ plan: leg, tx }) => (
              <div key={leg.symbol} style={{ display: 'contents' }}>
                <dt>{leg.symbol}</dt>
                <dd>
                  {fmt(leg.amountIn, USDC.decimals, 2)} USDC → about {fmt(tx.quote.amountOut, decimalsOf(leg.symbol), decimalsOf(leg.symbol))} {leg.symbol}, at least{' '}
                  {fmt(legFloor(BigInt(tx.minAmountOut)), decimalsOf(leg.symbol), decimalsOf(leg.symbol))} · {venueNames(tx.quote.venues)}
                </dd>
              </div>
            ))}
            <dt>You pay</dt>
            <dd>
              {fmt(reviewTotal, USDC.decimals, 2)} USDC in {legCount} {legCount === 1 ? 'swap' : 'swaps'}
            </dd>
            <dt>Slippage limit</dt>
            <dd>{slippageBps / 100}% per swap. The &ldquo;at least&rdquo; amounts above allow another 0.5% for prices moving between swaps.</dd>
            <dt>Afterbook fee</dt>
            <dd>{feeBps > 0 ? `${(feeBps / 100).toFixed(2)}% of each swap` : 'none'}</dd>
            <dt>Contract</dt>
            <dd>
              <a href={`https://basescan.org/address/${KYBER_ROUTER}`} target="_blank" rel="noopener noreferrer" className="emph-link">
                KyberSwap router {KYBER_ROUTER.slice(0, 6)}…{KYBER_ROUTER.slice(-4)}&nbsp;<span className="ext-arrow">↗</span>
              </a>
            </dd>
          </dl>
          {oneSignature ? (
            <p className="geo-note">
              You sign once. Your wallet gets one batch: approve exactly {fmt(reviewTotal, USDC.decimals, 2)} USDC for this router (left out if it already can), then{' '}
              {legCount} {legCount === 1 ? 'swap' : 'swaps'}, one per stock. After a minute the prices are fetched again before you sign, and the batch is only sent if
              every stock still gets at least the amount above. It goes through together or not at all. {NETWORK_FEE_NOTE}
            </p>
          ) : (
            <p className="geo-note">
              Your wallet asks to approve exactly {fmt(reviewTotal, USDC.decimals, 2)} USDC for this router (skipped if it already can), then for {legCount} {legCount === 1 ? 'swap' : 'swaps'},
              one per stock. Each is rebuilt just before you sign it and is only sent if you still get at least the amount above. If one stops, you keep what
              was already bought and can buy the rest. {NETWORK_FEE_NOTE}
            </p>
          )}
          <div className="basket-row">
            <WalletStep on={busy !== null}>
            <button type="button" className="btn" onClick={oneSignature ? confirmBatch : confirm} disabled={busy !== null || reviewOff}>
              {label ?? `Buy ${legCount} ${legCount === 1 ? 'stock' : 'stocks'}`}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setReview(null)} disabled={busy !== null}>
              Cancel
            </button>
            </WalletStep>
          </div>
        </div>
      )}

      {progress && (
        <ul className="geo-note">
          {progress.map((p) => (
            <li key={p.symbol}>
              {p.symbol}:{' '}
              {p.status === 'done' ? (
                <>
                  bought {p.text}{' '}
                  <a href={`https://basescan.org/tx/${p.hash as Hex}`} target="_blank" rel="noopener noreferrer" className="emph-link">
                    View&nbsp;<span className="ext-arrow">↗</span>
                  </a>
                </>
              ) : p.status === 'sending' ? (
                'in progress'
              ) : (unread.length ? unread.includes(p.symbol) : maybeSent) ? (
                'not confirmed yet'
              ) : (
                'not bought'
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="geo-note geo-note-blocked">{error}</p>}
      {ranOnOther && !review && !busy && maybeSent && !unread.length && (
        <p className="geo-note">
          That basket was sent from your other account, {runAccount.slice(0, 6)}…{runAccount.slice(-4)}, and its outcome couldn’t be read: check that account’s activity before buying again.
        </p>
      )}
      {ranOnOther && !review && !busy && (rest?.length || approvedFor) && (
        <p className="geo-note">
          That run was on your other account, {runAccount.slice(0, 6)}…{runAccount.slice(-4)}. {bought.length > 0 ? 'It holds what was bought above. ' : ''}
          {unread.length ? `${unreadSent} couldn’t be read: check that account’s activity first. ` : ''}
          {notBought.length ? `Not bought: ${notBought.map((l) => l.symbol).join(', ')}. ` : ''}The router may still be approved to spend{' '}
          {fmt((rest?.length ? rest : approvedFor ?? []).reduce((s, l) => s + l.amountIn, BigInt(0)), USDC.decimals, 2)} USDC from it. Switch back to that account to{' '}
          {noRest || !notBought.length ? '' : 'buy the rest, or to '}revoke it on <Link href="/portfolio#approvals" className="emph-link">Portfolio</Link>.
        </p>
      )}
      {approvedFor && !ranOnOther && !rest && !review && !busy && (
        <p className="geo-note">
          The router may still be approved to spend {fmt(approvedFor.reduce((s, l) => s + l.amountIn, BigInt(0)), USDC.decimals, 2)} USDC from your wallet.
          Reviewing this basket again uses it, or you can revoke it on <Link href="/portfolio#approvals" className="emph-link">Portfolio</Link>.
        </p>
      )}
      {rest && rest.length > 0 && !ranOnOther && !review && noRest && (bought.length > 0 || maybeSent || late.length > 0) && (
        <p className="geo-note">
          {bought.length > 0 ? 'You hold what was bought above. ' : ''}{unknownNote}{notBought.length > 0 ? `Not bought this run: ${notBought.map((l) => l.symbol).join(', ')}. ` : ''}A rule run is one buy, so the rest
          isn’t bought now; the next run tops up again. The router may still be approved to spend that USDC; you can revoke it on{' '}
          <Link href="/portfolio#approvals" className="emph-link">Portfolio</Link>.
        </p>
      )}
      {noRest && error && !busy && review && !progress && (
        <p className="geo-note">
          Nothing was bought, so this run is still due: press Buy to try again, or Cancel and skip the run.
          {approvedFor && (
            <>
              {' '}The router may still be approved to spend {fmt(approvedFor.reduce((s, l) => s + l.amountIn, BigInt(0)), USDC.decimals, 2)} USDC; buying again uses it, or you can revoke it on{' '}
              <Link href="/portfolio#approvals" className="emph-link">Portfolio</Link>.
            </>
          )}
        </p>
      )}
      {rest && rest.length > 0 && !ranOnOther && !review && noRest && bought.length === 0 && !maybeSent && !late.length && (
        <p className="geo-note">
          Nothing was bought, so this run is still due: press Review above to try it again, or skip the run. The router may still be approved to
          spend that USDC; reviewing again uses it, or you can revoke it on <Link href="/portfolio#approvals" className="emph-link">Portfolio</Link>.
        </p>
      )}
      {rest && rest.length > 0 && !ranOnOther && !review && !noRest && (
        <>
          <p className="geo-note">
            {bought.length > 0 ? `You hold what was bought above. ` : ''}{unknownNote}
            {notBought.length > 0 ? `Not bought: ${notBought.map((l) => `${l.symbol} (${fmt(l.amountIn, USDC.decimals, 2)} USDC)`).join(', ')}. ` : ''}The
            router may still be approved to spend that USDC from your wallet; {notBought.length > 0 ? 'buying the rest uses it, or ' : ''}you can revoke it on{' '}
            <Link href="/portfolio#approvals" className="emph-link">Portfolio</Link>.
          </p>
          {notBought.length > 0 && (
            <div className="basket-row">
              <button type="button" className="btn" onClick={() => startReview(notBought)} disabled={busy !== null || hasEmpty(notBought)}>
                {label ?? 'Review the rest'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
