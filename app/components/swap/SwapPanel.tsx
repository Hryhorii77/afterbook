'use client';

import { useEffect, useState } from 'react';
import { formatUnits, type Hex } from 'viem';
import { type SwapQuote, type SwapSide } from '@/lib/swap/swap';
import { USDC, type CbStock } from '@/lib/stocks/tokens';
import { NO_MARKET_LABEL, noMarketText } from '@/lib/market/liquidity';
import { WalletConnectButton } from '../layout/WalletConnectButton';
import { fmt, logSwapHash, usd, venueNames } from './swapClient';
import { useNotify } from '../notifications/notify';
import { afterFeeReserve, buildSwap, FEE_RESERVE_NOTE, leavesNoFeeRoom, parseAmount, useBusySignal, useLiveQuote, useReviewedSwap, useTokenBalance } from './useSwapWallet';
import { GetUsdcGuide } from './GetUsdcGuide';
import { useShareRatio } from './useShareRatio';
import { quoteTokenUsd, shareNoteText, sharesText } from '@/lib/stocks/shareRatio';
import { SlippageControl, useSlippage } from './slippage';
import { ethAfterReserve, ethBuysEnabled, NATIVE_ETH } from '@/lib/swap/ethPay';
import { LITTLE_USDC_NOTE, NETWORK_FEE_NOTE, USDC_FEE_RESERVE_RAW } from '@/lib/wallet/feeReserve';
import { routeGasOf } from '@/lib/swap/dryRun';
import { useEthBalance, useEthReserve } from './useEthPay';
import { WalletStep, WalletStepAlone } from './WalletStep';

// Buy or sell a tracked stock token with USDC from the visitor's own wallet, routed by KyberSwap.
// The server (lib/swap/swap.ts) builds the transaction and refuses it unless every field matches the
// request; this panel shows the checked numbers and hands the wallet steps (exact-amount approval of
// the router if needed, the swap with Afterbook's Builder Code) to useSwapWallet.ts. It never holds
// funds or signs.

/** `source` labels the build for the swap metrics only (lib/swap/swapLog.ts); it changes nothing in the trade.
 *  For /rules: `buyOnly` hides the Sell side, `maxUsd` refuses a buy over that much USDC (what is left of a
 *  rule's run), and the callbacks keep the run history: `onBuySent` when the wallet has sent the swap,
 *  `onBought` once it is mined, `onBuyReverted` if it was mined and reverted. They get the exact USDC
 *  reviewed and the hash, and change nothing in the swap. */
export function SwapPanel({
  stock,
  defaultUsd,
  source = 'stock',
  buyOnly = false,
  maxUsd,
  maxLabel = 'This run',
  onBuyAsked,
  onBuySent,
  onBought,
  onBuyReverted,
  onBuyStarted,
  onBuyFailed,
  onBusy,
  oneSignature = true,
  planId,
  noMarket = false,
}: {
  stock: CbStock;
  defaultUsd?: number;
  source?: 'stock' | 'plan' | 'rule' | 'agent' | 'telegram';
  buyOnly?: boolean;
  maxUsd?: number;
  /** Names what `maxUsd` caps in the over-cap note: a rule's run, or an agent's plan link. */
  maxLabel?: string;
  /** The wallet is being asked for the buy; what it returns runs once that request has ended. */
  onBuyAsked?: (usd: number) => () => void;
  onBuySent?: (usd: number, hash: Hex | null, late?: boolean) => void;
  onBought?: (usd: number, hash: Hex) => void;
  onBuyReverted?: (hash: Hex) => void;
  /** Hash-less bookkeeping for either flow (a plan link's "buying" lock): the wallet took the buy, and it is known
   *  that nothing was bought. */
  /** `late`: an earlier try, signed after the person stopped waiting for it: no newer one's failure undoes that. */
  onBuyStarted?: (late?: boolean) => void;
  onBuyFailed?: () => void;
  /** True from the start of a review or a confirm until it ends (or the panel goes). A page that could replace this panel
   *  on its own (a refresh, a check that got old) must not while it is true: the run stops at its next wallet step. */
  onBusy?: (busy: boolean) => void;
  /** With a wallet that can batch atomically (Base Account): the exact approval and the swap as one signature.
   *  Off whenever a caller needs the swap's hash before it is mined (`onBuySent`, /rules' pending run). */
  oneSignature?: boolean;
  /** A plan link's id (/plan/<id>): sent with the build so the fill shows on that plan's receipts. Label only. */
  planId?: string;
  /** The stock's pool is almost empty (lib/market/noMarket.ts): the buy side explains instead of taking an amount. The
   *  server refuses such a buy itself; selling is unchanged. */
  noMarket?: boolean;
}) {
  const { notify } = useNotify();
  const [side, setSide] = useState<SwapSide>('buy');
  // The exact amount (cents), not rounded up: a rule's last run can be $12.60 left on its cap.
  const [amount, setAmount] = useState(defaultUsd ? String(Math.floor(defaultUsd * 100) / 100) : '');
  const slippageBps = useSlippage();
  // Paying with ETH (lib/swap/ethPay.ts): a plain stock buy only, while the switch is on. Never a /rules run, a plan or a
  // plan link (their budgets are USDC: `maxUsd`, the callbacks, a source other than 'stock').
  const ethAllowed = ethBuysEnabled() && source === 'stock' && maxUsd == null && !onBuySent && !onBought && !onBuyStarted && !buyOnly;
  const [payWith, setPayWith] = useState<'USDC' | 'ETH'>('USDC');
  const payEth = ethAllowed && side === 'buy' && payWith === 'ETH';

  const inToken =
    side === 'buy'
      ? payEth
        ? { address: NATIVE_ETH, decimals: 18, symbol: 'ETH' }
        : { address: USDC.address, decimals: USDC.decimals, symbol: 'USDC' }
      : { address: stock.tokenAddress, decimals: stock.decimals, symbol: stock.symbol };
  const outToken = side === 'buy' ? { decimals: stock.decimals, symbol: stock.symbol } : { decimals: USDC.decimals, symbol: 'USDC' };
  // ERC-20 balance for USDC or the stock (the native placeholder is never read as a token); ETH's own balance below.
  const { balance: tokenBalance, refetchBalance: refetchToken } = useTokenBalance(payEth ? USDC.address : inToken.address);
  const { ethBalance, refetchEth } = useEthBalance(payEth);
  const balance = payEth ? ethBalance : tokenBalance;
  const refetchBalance = payEth ? refetchEth : refetchToken;
  // Shares per token when it isn't ~1 (SNDKc: 8). Display only: prices are per share, the wallet counts tokens.
  const ratio = useShareRatio(stock);
  const inShares = (raw: string | bigint) => (ratio != null ? ` (${sharesText(raw, stock.decimals, ratio, stock.cashTicker)})` : '');

  // Amount in raw units of the token being sold, or null while the field is empty / not a number.
  const amountIn = parseAmount(amount, inToken.decimals);
  const overBalance = amountIn !== null && balance !== undefined && amountIn > balance;
  // Exact cents (a rule's budget is floored to cents), no float rounding of raw units.
  const maxRaw = maxUsd != null ? BigInt(Math.round(maxUsd * 100)) * BigInt(10 ** (USDC.decimals - 2)) : null;
  const overMax = side === 'buy' && maxRaw !== null && amountIn !== null && amountIn > maxRaw;
  const amountKey = amountIn?.toString() ?? '';
  const { quote, quoteError, clearQuote } = useLiveQuote(amountKey && !(noMarket && side === 'buy') ? `/api/swap/quote?symbol=${stock.symbol}&side=${side}&amountIn=${amountKey}${payEth ? '&payWith=ETH' : ''}` : null);
  // What Max keeps back for the fee when paying with ETH, from this route's gas and today's fees.
  const ethReserve = useEthReserve(payEth, routeGasOf(quote?.routeGas));
  // Notes only, never a block: the dry run and the wallet decide. A Base Account wallet (`paysFeeInUsdc`, below) usually pays
  // its fee in USDC, so it sees the ETH notes only when it holds too little USDC for that (`feeInUsdc`): then it may pay in ETH.
  const ethShort = payEth && amountIn !== null && balance !== undefined && amountIn <= balance && amountIn + ethReserve > balance;
  const ethTooLittle = payEth && balance !== undefined && balance > BigInt(0) && ethAfterReserve(balance, ethReserve) === BigInt(0);

  const { address, busy, step, error, review, setReview, done, setDone, startReview, confirm, reset, oneSignature: batched, canBatch: paysFeeInUsdc, hasLeft } = useReviewedSwap({
    oneSignature: oneSignature && !onBuySent,
    build: async () => buildSwap({ symbol: stock.symbol, side, amountIn: amountKey, account: address, slippageBps, source, ...(planId ? { planId } : {}), ...(payEth ? { payWith: 'ETH' } : {}) }),
    sameTrade: (tx, reviewed) => tx.quote.amountIn === reviewed.quote.amountIn && tx.quote.symbol === reviewed.quote.symbol && tx.quote.side === reviewed.quote.side && tx.tokenIn === reviewed.tokenIn,
    texts: {
      declined: 'Declined in your wallet — nothing was submitted.',
      declinedTitle: 'Swap declined',
      declinedBody: 'Nothing was submitted.',
      failedTitle: 'Swap failed',
      // Not for a /rules run: its panel goes by itself once the swap is sent, and nobody left.
      ...(onBuySent ? {} : { leftTitle: 'You left during a swap' }),
      approvalReverted: `The ${inToken.symbol} approval reverted onchain. Nothing was swapped; only the network fee was paid.`,
      reverted: `The swap reverted onchain (the price may have moved past your ${slippageBps / 100}% limit, or a step in KyberSwap’s route failed). Nothing was bought or sold; only the network fee was paid.`,
    },
    onSent: (tx, hash, late) => {
      if (tx.quote.side === 'buy') onBuySent?.(Number(formatUnits(BigInt(tx.quote.amountIn), USDC.decimals)), hash, late);
    },
    onAsk: (tx) => (tx.quote.side === 'buy' ? onBuyAsked?.(Number(formatUnits(BigInt(tx.quote.amountIn), USDC.decimals))) : undefined),
    onSendFailed: (tx, hash) => {
      if (tx.quote.side === 'buy') onBuyReverted?.(hash);
    },
    onStarted: (tx, late) => {
      if (tx.quote.side === 'buy') onBuyStarted?.(late);
    },
    onStartFailed: (tx) => {
      if (tx.quote.side === 'buy') onBuyFailed?.();
    },
    onSwapped: (tx, hash) => {
      const text = side === 'buy'
        ? tx.quote.payWith === 'ETH'
          ? `Bought ${stock.symbol} with ${fmt(tx.quote.amountIn, 18, 6)} ETH.`
          : `Bought ${stock.symbol} with ${fmt(tx.quote.amountIn, USDC.decimals, 2)} USDC.`
        : `Sold ${fmt(tx.quote.amountIn, stock.decimals)} ${stock.symbol} for USDC.`;
      setDone({ hash, text });
      setAmount('');
      notify({ kind: 'tx', tone: 'success', title: side === 'buy' ? `Bought ${stock.symbol}` : `Sold ${stock.symbol}`, body: text, stay: hasLeft() });
      void refetchBalance();
      void logSwapHash(hash, address);
      // The exact USDC reviewed and paid, not KyberSwap's USD estimate.
      if (tx.quote.side === 'buy') onBought?.(Number(formatUnits(BigInt(tx.quote.amountIn), USDC.decimals)), hash);
    },
  });

  const feeInUsdc = paysFeeInUsdc && !(payEth && tokenBalance !== undefined && tokenBalance < USDC_FEE_RESERVE_RAW);
  useBusySignal(busy !== null, onBusy);

  // Reset when the stock or direction changes; a review is only valid for what it was built for.
  useEffect(() => {
    reset();
    clearQuote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stock.symbol, side, payWith]);
  // A new amount or slippage limit voids the card.
  // So does another account: a card is built to pay the account it was made for.
  useEffect(() => setReview(null), [amountKey, slippageBps, address, setReview]);

  // A card reviewed before the pool emptied can't be bought any more: it must not come back later.
  useEffect(() => {
    if (noMarket && side === 'buy' && busy === null) setReview(null);
  }, [noMarket, side, busy, setReview]);

  if (!address) {
    return (
      <>
        <p className="geo-note" style={{ marginTop: 0 }}>{noMarket ? `${noMarketText(stock.symbol)}, and buying it is off. Connect a wallet on Base to sell it.` : `Connect a wallet on Base to buy or sell ${stock.symbol} here.`}</p>
        <WalletConnectButton />
        <WalletStepAlone on={busy !== null} />
      </>
    );
  }

  // While a review is open, the value comes from its quote (what the card shows); otherwise from the live one.
  const shareNote = shareNoteText(ratio, stock.symbol, stock.cashTicker, quoteTokenUsd(review ? review.quote : quote, side, stock.decimals));
  const feeNote = (q: SwapQuote) => (q.feeBps > 0 ? `${(q.feeBps / 100).toFixed(2)}% (${usd((q.amountInUsd * q.feeBps) / 10_000)})` : 'none');
  const busyLabel: Record<string, string> = {
    review: 'Preparing…',
    approve: `Approve ${inToken.symbol} in wallet…`,
    rebuild: 'Refreshing price…',
    simulate: 'Checking the route…',
    swap: 'Confirm in wallet…',
    confirming: 'Confirming onchain…',
  };

  // Never over a trade already with the wallet; its result (error or done) shows under the note.
  const buyOff = noMarket && side === 'buy' && busy === null;

  return (
    <div className="swap-panel">
      {!buyOnly && (
      <div className="carry-direction-toggle swap-side-toggle" role="tablist" aria-label="Buy or sell">
        {(['buy', 'sell'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={side === s}
            className={side === s ? 'carry-direction-tab carry-direction-tab-active' : 'carry-direction-tab'}
            onClick={() => {
              if (s === side) return;
              // The amount is in the token being sold, so it means something else on the other side
              // (0.33 USDC became 0.33 NVDAc, ~$72): start the other side empty.
              setSide(s);
              setAmount('');
            }}
            disabled={busy !== null}
          >
            {s === 'buy' ? `Buy ${stock.symbol}` : `Sell ${stock.symbol}`}
          </button>
        ))}
      </div>
      )}
      {buyOff ? (
        <p className="geo-note">{noMarketText(stock.symbol)}. Buying it is off until the pool holds more. If you hold some, you can still sell it.</p>
      ) : (
      <>
      {ethAllowed && side === 'buy' && (
        <div className="carry-direction-toggle swap-side-toggle swap-pay-toggle" role="tablist" aria-label="Pay with">
          {(['USDC', 'ETH'] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={payWith === p}
              className={payWith === p ? 'carry-direction-tab carry-direction-tab-active' : 'carry-direction-tab'}
              onClick={() => {
                if (p === payWith) return;
                // The amount is in the token paid: start the other one empty (0.05 USDC is not 0.05 ETH).
                setPayWith(p);
                setAmount('');
              }}
              disabled={busy !== null}
            >
              Pay with {p}
            </button>
          ))}
        </div>
      )}
      <p className="geo-note" style={{ marginTop: 0 }}>
        Your wallet: {balance !== undefined ? `${fmt(balance, inToken.decimals, payEth ? 6 : 4)} ${inToken.symbol}${side === 'sell' ? inShares(balance) : ''}` : '…'} on Base
      </p>
      <div className="basket-row">
        <input
          inputMode="decimal"
          aria-label={`${inToken.symbol} amount`}
          placeholder={`${inToken.symbol} amount`}
          className="basket-amount"
          value={amount}
          onChange={(e) => {
            const next = e.target.value.replace(/[^0-9.]/g, '');
            // Refuse more decimals than the token has rather than silently rounding the amount sold.
            if (new RegExp(`^\\d*\\.?\\d{0,${inToken.decimals}}$`).test(next)) setAmount(next);
          }}
          disabled={busy !== null}
        />
        <button
          type="button"
          className="btn btn-secondary"
          // Base Account (one signature or two steps, /rules included) usually takes its network fee in USDC: a USDC buy leaves a few cents.
          onClick={() =>
            balance !== undefined &&
            setAmount(
              formatUnits(payEth ? ethAfterReserve(balance, ethReserve) : side === 'buy' && paysFeeInUsdc ? afterFeeReserve(balance) : balance, inToken.decimals),
            )
          }
          disabled={busy !== null || !balance}
        >
          Max
        </button>
        {!review && (
          // The card can go while the wallet is asked (another account there): the way to open it or cancel must not.
          <WalletStep on={busy !== null} step={step}>
            <button type="button" className="btn" onClick={startReview} disabled={busy !== null || !amountIn || overBalance || overMax || !quote}>
              {busy ? busyLabel[busy] : 'Review'}
            </button>
          </WalletStep>
        )}
      </div>
      {overBalance && <p className="geo-note">That is more {inToken.symbol} than your wallet holds on Base.</p>}
      {ethShort && !feeInUsdc && (
        <p className="geo-note">
          That leaves less than {fmt(ethReserve, 18, 6)} ETH for the network fee, so your wallet may not be able to send it. Max keeps that much back.
        </p>
      )}
      {ethTooLittle && !feeInUsdc && !ethShort && (
        <p className="geo-note">There isn&apos;t enough ETH here to buy with and still pay the network fee (about {fmt(ethReserve, 18, 6)} ETH).</p>
      )}
      {payEth && paysFeeInUsdc && !feeInUsdc && amountIn !== null && tokenBalance !== undefined && tokenBalance > BigInt(0) && <p className="geo-note">{LITTLE_USDC_NOTE}</p>}
      {side === 'buy' && !payEth && paysFeeInUsdc && amountIn !== null && balance !== undefined && leavesNoFeeRoom(amountIn, balance) && (
        <p className="geo-note">{FEE_RESERVE_NOTE}</p>
      )}
      {side === 'buy' && !payEth && <GetUsdcGuide balance={balance} needed={amountIn} refetch={refetchBalance} canPayWithEth={ethAllowed} />}
      {overMax && maxUsd != null && <p className="geo-note">{maxLabel} is at most {usd(maxUsd)}.</p>}
      {!review && <SlippageControl disabled={busy !== null} />}

      {quote && !review && (
        <p className="geo-note">
          About {fmt(quote.amountOut, outToken.decimals)} {outToken.symbol}
          {side === 'buy' ? inShares(quote.amountOut) : ''} ({usd(quote.amountOutUsd)}) · Afterbook fee {feeNote(quote)} · network fee ~
          {usd(quote.gasUsd)}
        </p>
      )}

      {shareNote && <p className="geo-note">{shareNote}</p>}

      {review && (
        <div className="swap-review">
          <dl>
            <dt>You pay</dt>
            <dd>
              {review.quote.payWith === 'ETH' && review.quote.ethUsd != null
                ? `${fmt(review.quote.amountIn, 18, 6)} ETH (≈ ${usd(review.quote.amountInUsd)} at ${usd(review.quote.ethUsd)} per ETH, Chainlink’s price)`
                : `${fmt(review.quote.amountIn, inToken.decimals)} ${inToken.symbol}${side === 'sell' ? inShares(review.quote.amountIn) : ''} (${usd(review.quote.amountInUsd)})`}
            </dd>
            <dt>You get (estimate)</dt>
            <dd>{fmt(review.quote.amountOut, outToken.decimals, outToken.decimals)} {outToken.symbol}{side === 'buy' ? inShares(review.quote.amountOut) : ''}</dd>
            <dt>Minimum you get</dt>
            <dd>{fmt(review.minAmountOut, outToken.decimals, outToken.decimals)} {outToken.symbol}{side === 'buy' ? inShares(review.minAmountOut) : ''} · reverts below this ({slippageBps / 100}% limit)</dd>
            <dt>Afterbook fee</dt>
            <dd>{feeNote(review.quote)}</dd>
            <dt>Route</dt>
            <dd>{venueNames(review.quote.venues)} via KyberSwap</dd>
            <dt>Contract</dt>
            <dd>
              <a href={`https://basescan.org/address/${review.to}`} target="_blank" rel="noopener noreferrer" className="emph-link">
                KyberSwap router {review.to.slice(0, 6)}…{review.to.slice(-4)}&nbsp;<span className="ext-arrow">↗</span>
              </a>
            </dd>
          </dl>
          <p className="geo-note">
            {review.quote.payWith === 'ETH' ? (
              <>
                No approval: the ETH goes with the swap itself, in one signature. The transaction is set to expire about five minutes after it is
                built. Before your wallet opens, a card over 30 seconds old gets a fresh price with its limits checked again, and the swap is tried on
                Base without sending it (when the network allows); one that would fail isn&apos;t sent. {NETWORK_FEE_NOTE}
              </>
            ) : batched ? (
              <>
                One signature: your wallet signs the approval of exactly {fmt(review.quote.amountIn, inToken.decimals)} {inToken.symbol} for this router (if it
                needs one) and the swap together, and they go through together or not at all.
              </>
            ) : (
              <>
                Your wallet may first ask to approve exactly {fmt(review.quote.amountIn, inToken.decimals)} {inToken.symbol} for this router, then the swap. If the
                price moves while that approval confirms, you see the new numbers before anything else is signed.
              </>
            )}
            {review.quote.payWith !== 'ETH' && (
              <>
                {' '}
                Before your wallet opens, the swap is tried on Base without sending it (when the network allows), and one that would fail isn&apos;t sent. {NETWORK_FEE_NOTE}
              </>
            )}
          </p>
          <div className="basket-row">
            <WalletStep on={busy !== null} step={step}>
            <button type="button" className="btn" onClick={confirm} disabled={busy !== null}>
              {busy ? busyLabel[busy] : side === 'buy' ? `Buy ${stock.symbol}` : `Sell ${stock.symbol}`}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setReview(null)} disabled={busy !== null}>
              Cancel
            </button>
            </WalletStep>
          </div>
        </div>
      )}

      {quoteError && !review && (
        // A size limit (the $25k cap, or a buy over 10% of a thin pool) is an answer, not an outage.
        /limited to/.test(quoteError) ? (
          <p className="geo-note geo-note-blocked">{quoteError}. Lower the amount.</p>
        ) : quoteError.startsWith(NO_MARKET_LABEL) ? (
          <p className="geo-note">{quoteError}.</p>
        ) : (
          <p className="geo-note">Price check failed: {quoteError}. Retrying every 15 s.</p>
        )
      )}
      </>
      )}
      {/* Always shown: it may be the outcome of a buy sent just before buying went off. */}
      {error && <p className="geo-note geo-note-blocked">{error}</p>}
      {done && (
        <p className="geo-note">
          {done.text}{' '}
          <a href={`https://basescan.org/tx/${done.hash as Hex}`} target="_blank" rel="noopener noreferrer" className="emph-link">
            View transaction&nbsp;<span className="ext-arrow">↗</span>
          </a>
        </p>
      )}
    </div>
  );
}
