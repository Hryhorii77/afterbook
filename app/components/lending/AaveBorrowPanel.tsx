'use client';

import { useState } from 'react';
import { useAccount, useConfig, usePublicClient, useReadContracts, useWriteContract } from 'wagmi';
import { readContracts } from 'wagmi/actions';
import { base } from 'wagmi/chains';
import { encodeFunctionData, erc20Abi, formatUnits, getAddress, type ContractFunctionParameters } from 'viem';
import {
  AAVE_MAG7_SPOKE,
  AAVE_ORACLE_ABI,
  AAVE_PRICE_DECIMALS,
  borrowCalls,
  healthFactor,
  LIMIT_MARGIN,
  MAX_BORROW_USD,
  MAX_UINT256,
  maxBorrowRaw,
  maxWithdrawRaw,
  RISKY_HEALTH,
  SAFE_HEALTH,
  repayAllApproval,
  repayAllApprovalNow,
  showRepayFeeNote,
  SPOKE_ABI,
  withChange,
  type AavePosition,
  type AaveReserve,
} from '@/lib/lending/aaveBorrow';
import { feedHoursText } from '@/lib/market/marketClock';
import { addable, addRefused, addRefusedText, baseConfirm, feedStop, feedStopText, healthAtBase, healthDown, NO_BASE_PRICE, signRefusal, type ConfirmLevel, type LoanChange } from '@/lib/lending/shutMarket';
import { WalletConnectButton } from '../layout/WalletConnectButton';
import { LoanRescue } from './LoanRescue';
import { fmt, usd } from '../swap/swapClient';
import { useNotify } from '../notifications/notify';
import { FEE_RESERVE_NOTE, parseAmount, useBusySignal, useSwapWallet, useTxRun } from '../swap/useSwapWallet';
import { sendAaveOneSignature } from './aaveOneSignature';
import { sendAaveTwoSteps } from './aaveTwoSteps';
import { NETWORK_FEE_NOTE } from '@/lib/wallet/feeReserve';
import { useBasePrices, useFeeds } from './useShutMarket';
import { useTurns } from './oneAtATime';
import { WalletStep, WalletStepAlone } from '../swap/WalletStep';

// Borrow USDC against stock tokens on Aave V4's MAG7 spoke, from the visitor's own wallet (real
// money; lib/lending/aaveBorrow.ts has the verified contract facts). Three actions:
// - Borrow: optionally add a stock as collateral (exact approval of the spoke, then one multicall:
//   supply, setUsingAsCollateral, borrow), $25k per borrow (adding collateral and repaying have no cap).
// - Repay: exact approval (or the debt plus 1 bp for "all"), then repay.
// - Withdraw: take collateral back.
// A borrow or withdrawal leaves the loan at a health of at least 1.5, or 1.25 with "Higher risk" ticked (typed amounts
// too), checked again on a fresh read of the loan and the prices before each request to the wallet.
// While the US market is shut, a borrow or withdrawal whose health at Base's price would be under 1.25 needs one more tick
// (the limits stay on Aave's price), as does one where that price can't be read, and one that relies on a paused, stuck or unread Chainlink feed waits. Repaying and
// adding collateral never do (lib/lending/shutMarket.ts, 2027-01-01).
// The rescue planner (LoanRescue.tsx) only fills the Repay or Add field; these buttons do the rest.
// Every call is on behalf of the signer and carries the Builder Code. Before acting, each reserve's
// token and the oracle are checked against what the page expects; any mismatch stops everything.
// Spoke approvals have two call sites, both spender only AAVE_MAG7_SPOKE and the exact amount: aaveTwoSteps.ts,
// and, with a wallet that runs batches atomically on Base (Base Account), lib/lending/aaveBatch.ts, where the
// approval and the call go as one signature (2026-11-24: the second window was blocked on every borrow and
// repay), checked by aaveBatchProblem before the wallet sees it.

export interface AaveBorrowProps {
  stocks: AaveReserve[];
  usdc: AaveReserve;
  oracle: `0x${string}`;
  /** USDC the pool can still lend (liquidity within the spoke's borrow cap). */
  poolLiquidityUsd: number;
  borrowApr: number;
  /** Lets the page lock its eligibility box while a step is with the wallet (unticking it closes this panel). */
  onBusy?: (busy: boolean) => void;
  /** The page's other Aave panel is working: this one can't start meanwhile. */
  locked?: boolean;
}

const HERE = '/borrow#borrow-here';

type Tab = 'borrow' | 'repay' | 'withdraw';
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const hfText = (hf: number) => (Number.isFinite(hf) ? hf.toFixed(2) : 'no loan');

export function AaveBorrowPanel({ stocks, usdc, oracle, poolLiquidityUsd, borrowApr, onBusy, locked = false }: AaveBorrowProps) {
  const { address } = useAccount();
  const { notify } = useNotify();
  const wallet = useSwapWallet();
  const config = useConfig();
  const publicClient = usePublicClient({ chainId: base.id });
  const { writeContractAsync } = useWriteContract();
  const { busy, setBusy, error, run: txRun, settled } = useTxRun({
    declined: 'Declined in your wallet. That step was not submitted.',
    declinedTitle: 'Declined',
    declinedBody: 'That step was not submitted.',
    failedTitle: 'Loan action stopped',
    leftTitle: 'You left during a loan action',
  });
  const run = useTurns('borrow', txRun);
  useBusySignal(busy !== null, onBusy);

  const [tab, setTab] = useState<Tab>('borrow');
  const [symbol, setSymbol] = useState<string | null>(null);
  const [addText, setAddText] = useState('');
  const [borrowText, setBorrowText] = useState('');
  const [repayText, setRepayText] = useState('');
  const [repayAll, setRepayAll] = useState(false);
  const [withdrawText, setWithdrawText] = useState('');
  /** "Higher risk" is ticked for one wallet and one tab, and only until that action went through. */
  const [riskyFor, setRiskyFor] = useState<string | null>(null);
  const [done, setDone] = useState<{ hash: string; text: string } | null>(null);
  /** The extra tick for a low health at Base's price: for one wallet, one exact action and one level of it. */
  const [okAtBase, setOkAtBase] = useState<string | null>(null);
  const { feeds, asked: feedsAsked, offsetMs, readNow: readFeedsNow } = useFeeds(stocks, oracle, !!address);
  const { base: basePrices, readNow: readBasePrices } = useBasePrices(!!address, offsetMs);
  /** Base's time, not the device's. */
  const clock = Date.now() + offsetMs;

  const ids = [...stocks.map((s) => BigInt(s.reserveId)), BigInt(usdc.reserveId)];
  const acct = address ?? '0x0000000000000000000000000000000000000000';
  const spoke = { address: AAVE_MAG7_SPOKE, abi: SPOKE_ABI, chainId: base.id } as const;
  const contracts = [
    { ...spoke, functionName: 'ORACLE' },
    { address: oracle, abi: AAVE_ORACLE_ABI, functionName: 'getReservesPrices', args: [ids], chainId: base.id },
    { ...spoke, functionName: 'getReserve', args: [BigInt(usdc.reserveId)] },
    { ...spoke, functionName: 'getUserTotalDebt', args: [BigInt(usdc.reserveId), acct] },
    { ...spoke, functionName: 'getUserAccountData', args: [acct] },
    { address: usdc.token, abi: erc20Abi, functionName: 'balanceOf', args: [acct], chainId: base.id },
    { address: usdc.token, abi: erc20Abi, functionName: 'allowance', args: [acct, AAVE_MAG7_SPOKE], chainId: base.id },
    ...stocks.flatMap((s) => [
      { ...spoke, functionName: 'getReserve', args: [BigInt(s.reserveId)] },
      { ...spoke, functionName: 'getUserReserveStatus', args: [BigInt(s.reserveId), acct] },
      { ...spoke, functionName: 'getUserSuppliedAssets', args: [BigInt(s.reserveId), acct] },
      { address: s.token, abi: erc20Abi, functionName: 'balanceOf', args: [acct], chainId: base.id },
      { address: s.token, abi: erc20Abi, functionName: 'allowance', args: [acct, AAVE_MAG7_SPOKE], chainId: base.id },
    ]),
    // Mixed ABIs: results are decoded and checked by position below.
  ] as unknown as readonly ContractFunctionParameters[];
  const { data, refetch, isLoading } = useReadContracts({
    contracts,
    // Read again every few seconds while something couldn't be read: the form is hidden until it can.
    query: { enabled: !!address, refetchInterval: (q) => ((q.state.data as { status: string }[] | undefined)?.some((d) => d.status !== 'success') ? 5000 : false) },
  });

  // Decode the reads; any failure or mismatch leaves `state` null and every action disabled.
  const decode = (read: typeof data) => {
    if (!read || read.some((d) => d.status !== 'success')) return null;
    const r = read.map((d) => d.result as unknown);
    if (getAddress(r[0] as string) !== getAddress(oracle)) return { mismatch: 'the spoke now uses a different price oracle' } as const;
    const prices = r[1] as readonly bigint[];
    const usdcReserve = r[2] as { underlying: string; decimals: number };
    if (getAddress(usdcReserve.underlying) !== getAddress(usdc.token) || usdcReserve.decimals !== 6) return { mismatch: 'the USDC reserve changed' } as const;
    const priceOf = (i: number) => Number(prices[i]) / 10 ** AAVE_PRICE_DECIMALS;
    if (Math.abs(priceOf(stocks.length) - 1) > 0.05) return { mismatch: 'the USDC price reads wrong' } as const;
    const perStock = stocks.map((s, i) => {
      const o = 7 + i * 5;
      const res = r[o] as { underlying: string; decimals: number };
      const [enabled] = r[o + 1] as readonly [boolean, boolean];
      return { s, ok: getAddress(res.underlying) === getAddress(s.token) && res.decimals === s.decimals, enabled, supplied: r[o + 2] as bigint, balance: r[o + 3] as bigint, allowance: r[o + 4] as bigint, priceUsd: priceOf(i) };
    });
    if (perStock.some((x) => !x.ok)) return { mismatch: 'a stock reserve changed' } as const;
    const account = r[4] as { healthFactor: bigint; borrowCount: bigint };
    // Debt in anything but USDC (opened in Aave's own app) is not modelled here: the limits would be wrong.
    const usdcBorrowing = (r[3] as bigint) > BigInt(0);
    if (account.borrowCount > (usdcBorrowing ? BigInt(1) : BigInt(0))) return { mismatch: 'this wallet also has a loan in another asset on this Aave spoke, which this panel does not handle' } as const;
    const position: AavePosition = {
      collateral: perStock.map((x) => ({ reserve: x.s, suppliedRaw: x.supplied, enabled: x.enabled, priceUsd: x.priceUsd })),
      debtRaw: r[3] as bigint,
      usdcPriceUsd: priceOf(stocks.length),
    };
    const chainHf = account.healthFactor >= MAX_UINT256 / BigInt(2) ? Infinity : Number(account.healthFactor) / 1e18;
    return { mismatch: null, perStock, position, chainHf, usdcBalance: r[5] as bigint, usdcAllowance: r[6] as bigint };
  };
  const state = decode(data);

  if (!address) {
    return (
      <>
        <p className="geo-note" style={{ marginTop: 0 }}>Connect a wallet on Base to borrow against your stock tokens here.</p>
        <WalletConnectButton />
        <WalletStepAlone on={busy !== null} />
      </>
    );
  }
  if (isLoading || !state || state.mismatch) {
    return (
      <>
        {isLoading || !state ? (
          <p className="geo-note">{isLoading ? 'Reading your Aave position…' : 'Could not read your Aave position right now. Try again in a moment.'}</p>
        ) : (
          <p className="geo-note geo-note-blocked">Borrowing here is paused: {state.mismatch}. Nothing was sent. Use Aave&apos;s own app meanwhile.</p>
        )}
        <WalletStepAlone on={busy !== null} />
      </>
    );
  }

  const { perStock, position, chainHf, usdcBalance, usdcAllowance } = state;
  const held = perStock.filter((x) => x.supplied > BigInt(0));
  // The dropdown lists every stock to borrow against, but only posted ones to withdraw: the selection
  // always comes from the list on screen, so what is shown is what is acted on.
  const choices = tab === 'withdraw' && held.length > 0 ? held : perStock;
  // Until one is picked, start on a stock the wallet has posted or holds.
  const sel = choices.find((x) => x.s.symbol === symbol) ?? choices.find((x) => x.supplied > BigInt(0) || x.balance > BigInt(0)) ?? choices[0];
  const owes = position.debtRaw > BigInt(0);

  // ---- the change being typed, and the position it leads to
  const addRaw = tab === 'borrow' ? parseAmount(addText, sel.s.decimals) ?? BigInt(0) : BigInt(0);
  const borrowRaw = tab === 'borrow' ? parseAmount(borrowText, 6) ?? BigInt(0) : BigInt(0);
  const repayRaw = tab === 'repay' ? (repayAll ? position.debtRaw : parseAmount(repayText, 6) ?? BigInt(0)) : BigInt(0);
  const withdrawRaw = tab === 'withdraw' ? parseAmount(withdrawText, sel.s.decimals) ?? BigInt(0) : BigInt(0);
  const change: LoanChange = { reserveId: sel.s.reserveId, addRaw, borrowRaw, repayRaw, withdrawRaw };
  const next = withChange(position, change);
  // The most this action can take from `pos` with its health still at least `minHealth`.
  const mostAt = (pos: AavePosition, minHealth: number) =>
    tab === 'withdraw' ? maxWithdrawRaw(pos, sel.s.reserveId, minHealth) : maxBorrowRaw(withChange(pos, { reserveId: sel.s.reserveId, addRaw }), poolLiquidityUsd, minHealth);
  const riskKey = `${address}:${tab}`;
  const risky = riskyFor === riskKey;
  const minHealth = risky ? RISKY_HEALTH : SAFE_HEALTH;
  /** What "Max" fills in. */
  const most = mostAt(position, minHealth * (1 + LIMIT_MARGIN));
  /** "Higher risk" would allow more than this (not when the pool, the $25k cap or an empty loan decides). */
  const riskHelps = tab !== 'repay' && mostAt(position, RISKY_HEALTH) > mostAt(position, SAFE_HEALTH);
  const overHealth = (amount: string) => `${amount} with your loan’s health at ${minHealth} or more.${riskHelps && !risky ? ' “Higher risk” below allows more.' : ''}`;

  const problem = (() => {
    if (tab === 'borrow') {
      if (addRaw === BigInt(0) && borrowRaw === BigInt(0)) return null;
      if (addRaw > sel.balance) return `That is more ${sel.s.symbol} than your wallet holds.`;
      if (borrowRaw > BigInt(MAX_BORROW_USD) * BigInt(1e6)) return `Up to $${MAX_BORROW_USD.toLocaleString('en-US')} per borrow here.`;
      if (Number(borrowRaw) / 1e6 > poolLiquidityUsd) return `Aave’s pool has only ${fmt(BigInt(Math.floor(poolLiquidityUsd * 1e6)), 6, 2)} USDC left to lend right now.`;
      if (borrowRaw > mostAt(position, minHealth)) return overHealth(`At most ${fmt(most, 6, 2)} USDC can be borrowed`);
    }
    if (tab === 'repay') {
      if (repayRaw === BigInt(0)) return null;
      if (repayRaw > position.debtRaw && !repayAll) return 'That is more than you owe; use All.';
      if (repayRaw > usdcBalance) return 'Your wallet does not hold enough USDC on Base for that.';
    }
    if (tab === 'withdraw') {
      if (withdrawRaw === BigInt(0)) return null;
      if (withdrawRaw > sel.supplied) return `That is more ${sel.s.symbol} than you posted.`;
      if (withdrawRaw > mostAt(position, minHealth)) return overHealth(`At most ${fmt(most, sel.s.decimals)} ${sel.s.symbol} can come out`);
    }
    return null;
  })();
  const changed = addRaw > BigInt(0) || borrowRaw > BigInt(0) || repayRaw > BigInt(0) || withdrawRaw > BigInt(0);
  // Aave keeps the collateral factors a loan was opened with until the next borrow or withdrawal, which applies today's. So
  // after repaying or adding, the health is still Aave's own scaled; after a borrow or withdrawal it is today's (and so is the
  // confirmation's). The two differ only after Aave changed a factor.
  const keepsFactors = borrowRaw === BigInt(0) && withdrawRaw === BigInt(0) && Number.isFinite(chainHf) && healthFactor(position) > 0;
  const ratio = keepsFactors ? chainHf / healthFactor(position) : 1;
  const scale = addRaw > BigInt(0) ? Math.min(1, ratio) : ratio; // a stock added now gets today's factor: never shown too high
  const nextHf = healthFactor(next) * scale;
  const nextFall = Number.isFinite(nextHf) ? Math.max(0, 1 - 1 / nextHf) : null;
  const nowFall = Number.isFinite(chainHf) ? Math.max(0, 1 - 1 / chainHf) : null;
  // The loan as it is: Aave's own health scaled by the collateral's value at Base's price over its value at the oracle (as
  // the alerts' healthAtAero does), so the line starts from the chain's figure, not the panel's model of it.
  const modelNow = healthFactor(position);
  const nowAtBase = healthAtBase(position, basePrices, clock);
  const atBase = nowAtBase.kind === 'known' && Number.isFinite(chainHf) && modelNow > 0 ? chainHf * (nowAtBase.health / modelNow) : null;
  // And as the change being typed would leave it, a first loan included.
  const nextAtBase = healthAtBase(next, basePrices, clock);

  // A paused, stuck or unread feed, said as soon as the tab is open; it only stops a borrow or a withdrawal. Adding a stock
  // Aave itself has paused or frozen is stopped apart: Aave would refuse it after the approval.
  const refused = addRaw > BigInt(0) && addRefused(sel.s.reserveId, feeds);
  const waits = (() => {
    const one = BigInt(1);
    const stop = tab === 'repay' ? null : feedStop(position, { ...change, ...(tab === 'borrow' ? { borrowRaw: borrowRaw || one } : { withdrawRaw: withdrawRaw || one }) }, feeds, clock);
    return stop && (stop.why !== 'unread' || feedsAsked) ? stop : null;
  })();
  const blocked = waits != null && (borrowRaw > BigInt(0) || withdrawRaw > BigInt(0));

  const confirm = problem || blocked || refused ? null : baseConfirm(position, change, basePrices, clock);
  const confirmKey = (level: ConfirmLevel) => [address, tab, sel.s.symbol, addRaw, borrowRaw, withdrawRaw, level].join(':');
  const confirmed = confirm != null && okAtBase === confirmKey(confirm.level);
  /** What the tick on screen covers, for the check just before signing. */
  const ticked = (['low', 'sold', 'unknown'] as const).find((l) => okAtBase === confirmKey(l)) ?? null;
  // A tick is for the warning it was given under: once that is gone or another, it is asked for again.
  if (okAtBase != null && !confirmed && busy === null) setOkAtBase(null);

  // ---- wallet steps
  const finish = async (hash: `0x${string}`, text: string, title: string) => {
    setDone({ hash, text });
    notify({ kind: 'tx', tone: 'success', title, body: text, stay: wallet.hasLeft() });
    settled();
    setAddText('');
    setBorrowText('');
    setRepayText('');
    setRepayAll(false);
    setWithdrawText('');
    setRiskyFor(null);
    setOkAtBase(null);
    await refetch();
  };

  // One signature (Base Account): see aaveOneSignature.ts.
  const reserveTokens = [...stocks, usdc].map((r) => ({ reserveId: r.reserveId, token: r.token }));
  const sendOneSignature = (spokeData: `0x${string}`, approval: { token: `0x${string}`; amount: bigint } | null, reverted: string, wouldRevert: string, nothing: string, standing: string | null, repayAllCap?: bigint) =>
    sendAaveOneSignature({ wallet, reserves: reserveTokens, spokeData, approval, reverted, wouldRevert, nothing, standing, href: HERE, repayAllCap, setBusy });
  // Every other wallet: the approval, then the call (aaveTwoSteps.ts).
  type TwoSteps = Parameters<typeof sendAaveTwoSteps>[0];
  const sendTwoSteps = (call: TwoSteps['call'], approval: TwoSteps['approval'], reverted: string, nothing: string, standing: string | null, recheck?: () => Promise<void>) =>
    sendAaveTwoSteps({ recheck, wallet, client: publicClient, address, write: writeContractAsync as TwoSteps['write'], approval, call, reverted, nothing, standing, href: HERE, setBusy });

  // The page can have been open for hours: the loan and Aave's prices are read again before the wallet is asked, and the
  // call is built from what was read. (The stocks' collateral factors are still the page's.)
  // Its own read, not the page's: one that fails must not take the form away in the middle of an action.
  const readNow = async (waitMs: number, nothing = 'Nothing was sent.') => {
    const late = new Promise<null>((r) => setTimeout(() => r(null), waitMs));
    const read = await Promise.race([readContracts(config, { contracts }).catch(() => null), late]);
    const now = read && decode(read as typeof data);
    if (now && now.mismatch !== null) throw new Error(`Borrowing here is paused: ${now.mismatch}. ${nothing}`);
    const stock = now?.perStock.find((x) => x.s.reserveId === sel.s.reserveId);
    return now && stock ? { position: now.position, stock } : null;
  };
  const checkHealthNow = async (raw: bigint, nothing = 'Nothing was sent.') => {
    const [now, { feeds: feedsNow, now: chainNow }, baseNow] = await Promise.all([readNow(15_000, nothing), readFeedsNow(), owes || borrowRaw > BigInt(0) ? readBasePrices() : null]);
    if (!now) throw new Error(`Could not check your loan right now. ${nothing} Try again in a moment.`);
    if (raw > mostAt(now.position, minHealth)) void refetch(); // so Max shows the amount now
    if (tab === 'withdraw' && raw > now.stock.supplied) throw new Error(`That is more ${sel.s.symbol} than you have posted now. ${nothing}`);
    if (raw > mostAt(now.position, minHealth)) throw new Error(`Aave’s prices or your loan changed: that amount would now leave its health under ${minHealth}. ${nothing} Tap Max for the amount now.`);
    // The limits are on Aave's price; this is the feeds, and the tick for Base's price, on what was just read.
    const refusal = signRefusal(now.position, change, { feeds: feedsNow, base: baseNow }, ticked, chainNow);
    if (refusal) {
      void refetch(); // so the note and its box are drawn from the loan now
      throw new Error(`${refusal} ${nothing}`);
    }
    return now;
  };

  const doBorrow = () =>
    run('start', async () => {
      setDone(null);
      await wallet.ensureBase();
      // Only adding collateral (it can be saving a loan) never waits long for this read, or stops when it fails.
      const [now, feedsNow] = borrowRaw > BigInt(0) ? [await checkHealthNow(borrowRaw), null] : await Promise.all([readNow(3000), readFeedsNow(3000)]);
      if (feedsNow && addRefused(sel.s.reserveId, feedsNow.feeds)) throw new Error(`${addRefusedText(sel.s.symbol)} Nothing was sent.`);
      const calls = borrowCalls(address, { stock: sel.s, addRaw, enableCollateral: !(now?.stock ?? sel).enabled, usdc, borrowRaw });
      const reverted = 'The transaction reverted onchain (the price or the limit may have moved). Nothing changed except the network fee.';
      const needsApproval = addRaw > BigInt(0) && (now?.stock ?? sel).allowance < addRaw;
      const nothing = addRaw === BigInt(0) ? 'Nothing was borrowed.' : borrowRaw === BigInt(0) ? 'No collateral was added.' : 'No collateral was added and nothing was borrowed.';
      const standing = addRaw > BigInt(0) ? sel.s.symbol : null;
      let hash: `0x${string}`;
      if (wallet.canBatch) {
        hash = await sendOneSignature(encodeFunctionData({ abi: SPOKE_ABI, functionName: 'multicall', args: [calls] }), needsApproval ? { token: sel.s.token, amount: addRaw } : null, reverted, 'This would revert right now (the price or the limit may have moved).', nothing, standing);
      } else {
        const approval = needsApproval ? { token: sel.s.token, amount: addRaw, symbol: sel.s.symbol, text: `${fmt(addRaw, sel.s.decimals)} ${sel.s.symbol}` } : null;
        const stopped = `${nothing} Your approval of ${approval?.text} for Aave stays until it is used or revoked.`;
        const recheck = async () => {
          if (borrowRaw === BigInt(0)) {
            // Adding only: nothing but Aave's own pause stops it, and the read is waited for 3 seconds at most.
            if (addRefused(sel.s.reserveId, (await readFeedsNow(3000)).feeds)) throw new Error(`${addRefusedText(sel.s.symbol)} ${stopped}`);
            return;
          }
          const again = await checkHealthNow(borrowRaw, stopped);
          // Switched off as collateral meanwhile: the call built above wouldn't turn it on again.
          if (now?.stock.enabled && !again.stock.enabled) throw new Error(`${sel.s.symbol} stopped counting as collateral meanwhile. ${stopped}`);
        };
        hash = await sendTwoSteps({ functionName: 'multicall', args: [calls] }, approval, reverted, nothing, standing, recheck);
      }
      const parts = [addRaw > BigInt(0) ? `added ${fmt(addRaw, sel.s.decimals)} ${sel.s.symbol} as collateral` : '', borrowRaw > BigInt(0) ? `borrowed ${fmt(borrowRaw, 6, 2)} USDC` : ''].filter(Boolean);
      await finish(hash, `You ${parts.join(' and ')}.`, borrowRaw > BigInt(0) ? 'Borrowed' : 'Collateral added');
    });

  const doRepay = () =>
    run('start', async () => {
      setDone(null);
      await wallet.ensureBase();
      // "All": the debt plus a hair for interest, but never more than the wallet holds (only the debt is taken).
      // The debt is read again now, not taken from the page's last read: a tab left open for a day or more would
      // otherwise approve less than the interest has grown to (2026-11-24 review).
      const freshDebt = repayAll && publicClient
        ? ((await publicClient.readContract({ ...spoke, functionName: 'getUserTotalDebt', args: [BigInt(usdc.reserveId), address] }).catch(() => null)) as bigint | null)
        : null;
      const { approval: allApprovalNow, cap: allApproval } = repayAllApprovalNow(position.debtRaw, freshDebt, usdcBalance);
      const approval = repayAll ? allApprovalNow : repayRaw;
      const amountArg = repayAll ? MAX_UINT256 : repayRaw;
      const reverted = 'The repay reverted onchain. Nothing changed except the network fee.';
      let hash: `0x${string}`;
      if (wallet.canBatch) {
        const data = encodeFunctionData({ abi: SPOKE_ABI, functionName: 'repay', args: [BigInt(usdc.reserveId), amountArg, address] });
        hash = await sendOneSignature(data, usdcAllowance < approval ? { token: usdc.token, amount: approval } : null, reverted, 'This repay would revert right now.', 'Nothing was repaid.', 'USDC', repayAll ? allApproval : undefined);
      } else {
        const step = usdcAllowance < approval ? { token: usdc.token, amount: approval, symbol: 'USDC', text: `${fmt(approval, 6, 2)} USDC` } : null;
        hash = await sendTwoSteps({ functionName: 'repay', args: [BigInt(usdc.reserveId), amountArg, address] }, step, reverted, 'Nothing was repaid.', 'USDC');
      }
      await finish(hash, repayAll ? 'You repaid your whole USDC loan.' : `You repaid ${fmt(repayRaw, 6, 2)} USDC.`, 'Repaid');
    });

  const doWithdraw = () =>
    run('start', async () => {
      setDone(null);
      await wallet.ensureBase();
      const now = await checkHealthNow(withdrawRaw);
      const all = withdrawRaw === now.stock.supplied && now.position.debtRaw === BigInt(0);
      const amountArg = all ? MAX_UINT256 : withdrawRaw;
      const reverted = 'The withdrawal reverted onchain (it may have put the loan over the limit). Nothing changed except the network fee.';
      let hash: `0x${string}`;
      if (wallet.canBatch) {
        hash = await sendOneSignature(encodeFunctionData({ abi: SPOKE_ABI, functionName: 'withdraw', args: [BigInt(sel.s.reserveId), amountArg, address] }), null, reverted, 'This withdrawal would revert right now (it may put the loan over the limit).', 'Nothing was withdrawn.', null);
      } else {
        hash = await sendTwoSteps({ functionName: 'withdraw', args: [BigInt(sel.s.reserveId), amountArg, address] }, null, reverted, 'Nothing was withdrawn.', null);
      }
      await finish(hash, `You withdrew ${fmt(withdrawRaw, sel.s.decimals)} ${sel.s.symbol}.`, 'Collateral withdrawn');
    });

  const busyLabel = busy?.startsWith('approve-')
    ? `Approve ${busy.slice(8)} in wallet…`
    : busy === 'simulate'
      ? 'Checking on Base…'
      : busy === 'sign'
      ? 'Confirm in wallet…'
      : busy === 'confirming'
        ? 'Confirming onchain…'
        : busy
          ? 'Preparing…'
          : null;

  const actionLabel =
    tab === 'borrow'
      ? addRaw > BigInt(0) && borrowRaw > BigInt(0)
        ? `Add ${sel.s.symbol} and borrow`
        : addRaw > BigInt(0)
          ? `Add ${sel.s.symbol} as collateral`
          : 'Borrow USDC'
      : tab === 'repay'
        ? repayAll
          ? 'Repay all'
          : 'Repay'
        : `Withdraw ${sel.s.symbol}`;
  const amountInput = (value: string, set: (v: string) => void, decimals: number, label: string) => (
    <input
      inputMode="decimal"
      aria-label={label}
      placeholder={label}
      className="basket-amount"
      value={value}
      onChange={(e) => {
        const v = e.target.value.replace(/[^0-9.]/g, '');
        if (new RegExp(`^\\d*\\.?\\d{0,${decimals}}$`).test(v)) set(v);
      }}
      disabled={busy !== null}
    />
  );

  return (
    <div className="swap-panel">
      {/* The position as the chain sees it */}
      <div className="swap-review" style={{ marginTop: 0 }}>
        <dl>
          <dt>Collateral</dt>
          <dd>
            {held.length === 0
              ? 'none yet'
              : held.map((x) => `${fmt(x.supplied, x.s.decimals)} ${x.s.symbol} (${usd((Number(x.supplied) / 10 ** x.s.decimals) * x.priceUsd)})${x.enabled ? '' : ', not counted as collateral'}`).join(' · ')}
          </dd>
          <dt>You owe</dt>
          <dd>{owes ? `${fmt(position.debtRaw, 6, 2)} USDC` : 'nothing'} · borrow rate about {pct(borrowApr)} a year, variable</dd>
          <dt>Health</dt>
          <dd className={Number.isFinite(chainHf) && chainHf < 1.2 ? 'basis-neg' : undefined}>
            {hfText(chainHf)}
            {nowFall != null && ` · liquidated if your collateral falls ${pct(nowFall)} together`}
          </dd>
          {owes && nowAtBase.kind !== 'hidden' && (
            <>
              <dt>At Base&apos;s price</dt>
              <dd className={atBase != null && atBase < 1.2 ? 'basis-neg' : undefined}>
                {atBase != null ? `health ${hfText(atBase)} · ${feedHoursText('Aave’s stock prices', new Date(clock))}; Base keeps trading` : NO_BASE_PRICE}
              </dd>
            </>
          )}
        </dl>
      </div>

      {owes && (
        <LoanRescue
          position={position}
          chainHealth={chainHf}
          balances={addable(new Map(perStock.map((x) => [x.s.reserveId, x.balance])), feeds)}
          balancesKnown={feedsAsked}
          usdcBalance={usdcBalance}
          disabled={busy !== null}
          onRepay={(raw, all) => {
            setDone(null);
            setTab('repay');
            setRepayAll(all);
            setRepayText(all ? '' : formatUnits(raw, 6));
            document.getElementById('aave-loan-action')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }}
          onAdd={(reserve, raw) => {
            setDone(null);
            setTab('borrow');
            setSymbol(reserve.symbol);
            setAddText(formatUnits(raw, reserve.decimals));
            setBorrowText('');
            document.getElementById('aave-loan-action')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }}
        />
      )}

      <div className="carry-direction-toggle swap-side-toggle" role="tablist" aria-label="Loan action" id="aave-loan-action">
        {(['borrow', 'repay', 'withdraw'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={tab === t ? 'carry-direction-tab carry-direction-tab-active' : 'carry-direction-tab'}
            onClick={() => setTab(t)}
            disabled={busy !== null || (t === 'repay' && !owes) || (t === 'withdraw' && held.length === 0)}
          >
            {t === 'borrow' ? 'Borrow' : t === 'repay' ? 'Repay' : 'Withdraw'}
          </button>
        ))}
      </div>

      {(tab === 'borrow' || tab === 'withdraw') && (
        <div className="action-field">
          <label htmlFor="aave-stock">Stock</label>
          <select id="aave-stock" value={sel.s.symbol} onChange={(e) => setSymbol(e.target.value)} disabled={busy !== null}>
            {choices.map((x) => (
              <option key={x.s.symbol} value={x.s.symbol}>
                {x.s.symbol} · {Math.round(x.s.collateralFactor * 100)}% limit
              </option>
            ))}
          </select>
        </div>
      )}

      {tab === 'borrow' && (
        <>
          <p className="geo-note">
            Add as collateral (optional) · wallet {fmt(sel.balance, sel.s.decimals)} {sel.s.symbol}, oracle {usd(sel.priceUsd)}
          </p>
          <div className="basket-row">
            {amountInput(addText, setAddText, sel.s.decimals, `${sel.s.symbol} to add`)}
            <button type="button" className="btn btn-secondary" onClick={() => setAddText(formatUnits(sel.balance, sel.s.decimals))} disabled={busy !== null || sel.balance === BigInt(0)}>
              Max
            </button>
          </div>
          <p className="geo-note">Borrow USDC · up to {fmt(most, 6, 2)} with this collateral</p>
          <div className="basket-row">
            {amountInput(borrowText, setBorrowText, 6, 'USDC to borrow')}
            <button type="button" className="btn btn-secondary" onClick={() => setBorrowText(formatUnits(most, 6))} disabled={busy !== null || most === BigInt(0)}>
              Max
            </button>
          </div>
        </>
      )}

      {tab === 'repay' && (
        <>
          <p className="geo-note">Wallet {fmt(usdcBalance, 6, 2)} USDC · you owe {fmt(position.debtRaw, 6, 2)} USDC</p>
          <div className="basket-row">
            {amountInput(repayAll ? formatUnits(position.debtRaw, 6) : repayText, (v) => (setRepayAll(false), setRepayText(v)), 6, 'USDC to repay')}
            <button type="button" className="btn btn-secondary" onClick={() => setRepayAll(true)} disabled={busy !== null}>
              All
            </button>
          </div>
          {wallet.canBatch && showRepayFeeNote(repayAll, repayRaw, usdcBalance) && <p className="geo-note">{FEE_RESERVE_NOTE}</p>}
        </>
      )}

      {tab === 'withdraw' && (
        <>
          <p className="geo-note">
            Posted {fmt(sel.supplied, sel.s.decimals)} {sel.s.symbol} · up to {fmt(most, sel.s.decimals)} can come out now
          </p>
          <div className="basket-row">
            {amountInput(withdrawText, setWithdrawText, sel.s.decimals, `${sel.s.symbol} to withdraw`)}
            <button type="button" className="btn btn-secondary" onClick={() => setWithdrawText(formatUnits(most, sel.s.decimals))} disabled={busy !== null || most === BigInt(0)}>
              Max
            </button>
          </div>
        </>
      )}

      {(riskHelps || risky) && (
        <label className="eligibility loan-risk">
          <input type="checkbox" checked={risky} onChange={(e) => setRiskyFor(e.target.checked ? riskKey : null)} disabled={busy !== null} />
          <span>
            Higher risk: let my loan&apos;s health go down to {RISKY_HEALTH}. A fall of about 20% in my collateral could then get part of it sold,
            instead of about 33% at {SAFE_HEALTH}.
          </span>
        </label>
      )}

      {problem && <p className="geo-note geo-note-blocked">{problem}</p>}
      {changed && !problem && (
        <p className={Number.isFinite(nextHf) && nextHf < 1.25 ? 'geo-note geo-note-blocked' : 'geo-note'}>
          After this: health {hfText(nextHf)}
          {nextFall != null ? `, liquidated if your collateral falls ${pct(nextFall)} together.` : '.'}
          {Number.isFinite(nextHf) && nextHf < 1.25 && ' That is close to the limit: a normal day’s move could liquidate part of it.'}
          {nextAtBase.kind === 'known' && ` At Base’s price: health ${hfText(nextAtBase.health * scale)}.`}
          {nextAtBase.kind === 'unknown' && ` ${NO_BASE_PRICE}.`}
        </p>
      )}
      {(refused || waits) && <p className="geo-note geo-note-blocked">{refused && (!waits || borrowRaw === BigInt(0)) ? addRefusedText(sel.s.symbol) : waits && feedStopText(waits)}</p>}
      {confirm && (
        <>
          <p className="geo-note geo-note-blocked">
            {confirm.level === 'unknown' ? (
              <>
                {NO_BASE_PRICE}, so we can&apos;t tell what your loan&apos;s health would be there. {feedHoursText('Aave’s stock prices', new Date(clock))}. If stocks
                trade lower on Base, your loan can be closer to being sold than Aave&apos;s price shows.
              </>
            ) : (
              <>
                Your collateral trades lower on Base than at Aave&apos;s price. {feedHoursText('Aave’s stock prices', new Date(clock))}. If they move to Base&apos;s
                price,{' '}
                {confirm.level === 'sold'
                  ? `your loan’s health would be ${healthDown(confirm.health)}, under 1, and part of your collateral could be sold straight away.`
                  : `your loan’s health would be ${healthDown(confirm.health)}, and a further fall of about ${pct(1 - 1 / confirm.health)} could get part of your collateral sold.`}
              </>
            )}
          </p>
          <label className="eligibility loan-risk">
            <input type="checkbox" checked={confirmed} onChange={(e) => setOkAtBase(e.target.checked ? confirmKey(confirm.level) : null)} disabled={busy !== null} />
            <span>I understand, and want to {tab === 'withdraw' ? 'withdraw' : 'borrow'} anyway.</span>
          </label>
        </>
      )}
      <div className="basket-row">
        <WalletStep on={busy !== null}>
        <button
          type="button"
          className="btn"
          onClick={tab === 'borrow' ? doBorrow : tab === 'repay' ? doRepay : doWithdraw}
          disabled={busy !== null || locked || !changed || !!problem || blocked || refused || (confirm != null && !confirmed)}
        >
          {busyLabel ?? actionLabel}
        </button>
        </WalletStep>
      </div>
      <p className="geo-note">
        {tab === 'borrow'
          ? wallet.canBatch
            ? 'One signature: the approval of exactly the stock you add (if needed) and the transaction that posts it and borrows, together or not at all. '
            : 'Your wallet asks to approve exactly the stock you add (skipped if already approved), then one transaction that posts it and borrows. '
          : tab === 'repay'
            ? wallet.canBatch
              ? `One signature: the USDC approval${repayAll ? ' (what you owe plus 0.01% for interest until it is mined; only what is owed is taken)' : ''} (if needed) and the repay, together or not at all. `
              : `Your wallet asks to approve the USDC${repayAll ? ' (what you owe plus 0.01% for interest until it is mined; only what is owed is taken)' : ''}, then the repay. `
            : 'One transaction; it reverts if it would put your loan over Aave’s limit. '}
        Aave&apos;s stock prices come from Chainlink and stand still over weekends and holidays, until 20:00 New York time the evening before the next trading day; interest keeps running. {NETWORK_FEE_NOTE}
      </p>
      {error && <p className="geo-note geo-note-blocked">{error}</p>}
      {done && (
        <p className="geo-note">
          {done.text}{' '}
          <a href={`https://basescan.org/tx/${done.hash}`} target="_blank" rel="noopener noreferrer" className="emph-link">
            View transaction&nbsp;<span className="ext-arrow">↗</span>
          </a>
        </p>
      )}
    </div>
  );
}
