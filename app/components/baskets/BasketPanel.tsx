'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useAccount, usePublicClient, useReadContract, useSignMessage, useSignTypedData, useWriteContract } from 'wagmi';
import { base } from 'wagmi/chains';
import { erc20Abi, formatUnits, parseUnits, type Hex } from 'viem';
import { BUILDER_CODE_SUFFIX } from '@/lib/wallet/builderCode';
import { USDC } from '@/lib/stocks/tokens';
import { deployedAccountProblem, deployedAccountStatus, depositAccountProblem } from '@/lib/baskets/depositAccount';
import { ENROLLMENT_PAUSED, ENROLLMENT_PAUSED_MESSAGE } from '@/lib/baskets/enrollPause';
import { beginSignedStep, onSignedSteps, signedStepOf } from '@/lib/baskets/signedSteps';
import { withdrawalProblem } from '@/lib/baskets/withdrawCheck';
import { signedFailureText } from '@/lib/baskets/signedAnswer';
import { ownerActionMessage, startMessage } from '@/lib/baskets/startAuth';
import { WalletConnectButton } from '../layout/WalletConnectButton';
import { AfterSigningError } from '@/lib/swap/leftPage';
import { useNotify } from '../notifications/notify';
import { useOnScreen, useTxRun } from '../swap/useSwapWallet';
import { waitOk } from '../swap/waitOk';

interface Portfolio {
  portfolioId: string;
  smartAccounts: { accountId: string; depositAccountId?: string }[];
  schedule: { status: 'active' | 'paused'; nextDueAt?: string };
}
interface PositionAsset {
  assetId: string;
  symbol: string;
  balance: string;
  balanceRaw: string;
  valueUsd: string;
}
interface Positions {
  totalValueUsd: string;
  assets: PositionAsset[];
  warnings?: { kind: string; message: string }[];
}
interface EnrollStage1 {
  flowId: string;
  accountIndex: string;
  agentAccountId: string;
  message: { kind: 'ecdsa'; raw: Hex };
}

const BASE_PREFIX = 'eip155:8453:';

async function api<T>(path: string, init?: { method: 'POST'; body: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    headers: init ? { 'content-type': 'application/json' } : undefined,
    body: init ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error ?? `request failed (${res.status})`), { status: res.status, said: json.error });
  return json as T;
}

/** Sends something the person already signed: a failure is told as a refusal only when it certainly is one. */
async function submitSigned<T>(path: string, body: unknown, what: string): Promise<T> {
  try {
    return await api<T>(path, { method: 'POST', body });
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    throw new AfterSigningError(signedFailureText(what, status, said));
  }
}

const FAILED: Record<string, string> = { review: 'Could not prepare enrollment', enroll: 'Enrollment stopped', deposit: 'Deposit not confirmed', start: 'Automation not confirmed', withdraw: 'Withdrawal stopped' };
const LEFT = 'This page was closed, or the wallet switched, before the next step, so your wallet wasn’t asked for it and nothing was sent. What you hold in Basis Tilt hasn’t changed.';

const LEFT_PREPARED = 'This page was closed, or the wallet switched, before you signed the withdrawal, so your wallet wasn’t asked for it and it wasn’t submitted. Check your balance here before trying again.';

const usd = (s: string) => `$${Number(s).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One panel per wallet: switching wallets closes the old one like leaving the page does (nothing new is asked of the wallet,
 *  what was signed is followed to its end and told in a notification that stays), and the new wallet starts clean: no note,
 *  error, balance or busy state from the other (2026-12-25). */
export function BasketPanel() {
  const { address } = useAccount();
  return <WalletBasketPanel key={address ?? 'none'} />;
}

function WalletBasketPanel() {
  const { address } = useAccount();
  const { notify } = useNotify();
  const { signMessageAsync } = useSignMessage();
  const { signTypedDataAsync } = useSignTypedData();

  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [positions, setPositions] = useState<Positions | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [review, setReview] = useState<EnrollStage1 | null>(null);
  // The run wrapper and the "still on screen" check every in-app swap uses: no signature or transfer is asked for once
  // this page is gone, and what a person signs after leaving is still submitted and told: a withdrawal and a USDC
  // transfer to their end (2026-12-24; the transfer's receipt since 2026-12-25).
  const { hasLeft, mustBeOnScreen } = useOnScreen(LEFT, '/baskets');
  const { busy, error, setError, run: txRun, settled } = useTxRun({
    declined: 'Signature declined in your wallet — nothing was submitted.',
    declinedTitle: 'Signature declined',
    declinedBody: 'Nothing was submitted.',
    failedTitle: (label) => FAILED[label] ?? 'Something went wrong',
    leftTitle: 'Basis Tilt step still open',
  });
  // A deposit or withdrawal this wallet signed earlier, still being followed by a panel that is gone (another page or wallet
  // since): this one stays locked until it ends, then reads the balances again.
  const signedStep = useSyncExternalStore(onSignedSteps, () => signedStepOf(address), () => null);
  const earlier = busy === null ? signedStep : null;
  const locked = busy !== null || signedStep !== null;
  const [notice, setNotice] = useState<ReactNode>(null);
  const [amount, setAmount] = useState('');
  const [ack, setAck] = useState(false);
  // The deposit was signed and is confirming.
  const [depositSent, setDepositSent] = useState(false);
  const { writeContractAsync } = useWriteContract();

  const { data: usdcBalance, refetch: refetchUsdc } = useReadContract({
    address: USDC.address,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: base.id,
    query: { enabled: !!address },
  });

  // The USDC sitting in the user's Basis Tilt account, read straight from the chain (every 15s), so a
  // deposit is visible as soon as it confirms, before Glider has counted it.
  // The address comes from Glider through our server, so the browser checks it is the connected wallet's own
  // Kernel account (lib/baskets/depositAccount.ts) before showing it or sending to it: the CREATE2 maths, then,
  // if it is deployed, its implementation, root validator and signer read from the chain.
  const publicClient = usePublicClient({ chainId: base.id });
  const deposit = portfolio?.smartAccounts.find((a) => typeof a.accountId === 'string' && a.accountId.startsWith(BASE_PREFIX));
  const mathsProblem = useMemo(() => (portfolio ? depositAccountProblem(address, deposit) : null), [portfolio, address, deposit]);
  const candidate = portfolio && mathsProblem === null ? (deposit?.accountId.split(':')[2] as Hex | undefined) : undefined;
  const [chainCheck, setChainCheck] = useState<{ addr: string; problem: string | null; mismatch: boolean } | null>(null);
  useEffect(() => {
    if (!candidate || !address || !publicClient) return;
    let live = true;
    void deployedAccountStatus(publicClient, address, candidate).then(
      (s) => live && setChainCheck({ addr: candidate, problem: s.state === 'ok' ? null : s.problem, mismatch: s.state === 'mismatch' }),
    );
    return () => {
      live = false;
    };
  }, [candidate, address, publicClient, portfolio]);
  const chainProblem = candidate && chainCheck?.addr === candidate ? chainCheck.problem : null;
  const accountTampered = !!(candidate && chainCheck?.addr === candidate && chainCheck.mismatch);
  const depositProblem = mathsProblem ?? chainProblem;
  const depositAddr = candidate && chainCheck?.addr === candidate && chainCheck.problem === null ? candidate : undefined;
  const { data: accountUsdc, refetch: refetchAccountUsdc } = useReadContract({
    address: USDC.address,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: depositAddr ? [depositAddr as Hex] : undefined,
    chainId: base.id,
    query: { enabled: !!depositAddr, refetchInterval: 15_000 },
  });

  const refresh = useCallback(async () => {
    if (!address) return;
    void refetchUsdc();
    void refetchAccountUsdc();
    try {
      const data = await api<{ portfolio: Portfolio | null; positions: Positions | null }>(`/api/baskets/portfolio?owner=${address}`);
      setPortfolio(data.portfolio);
      setPositions(data.positions);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, [address, refetchUsdc, refetchAccountUsdc, setError]);

  useEffect(() => {
    setPortfolio(null);
    setPositions(null);
    setReview(null);
    setLoaded(false);
    setError(null);
    setNotice(null);
    void refresh();
  }, [refresh, setError]);

  const hadEarlier = useRef(false);
  useEffect(() => {
    if (hadEarlier.current && !signedStep) void refresh();
    hadEarlier.current = signedStep !== null && busy === null;
  }, [signedStep, busy, refresh]);

  // Amount in USDC base units, or null while the field is empty / not a number.
  const amountUnits = (() => {
    if (!/^\d*\.?\d+$/.test(amount)) return null;
    try {
      return parseUnits(amount, USDC.decimals);
    } catch {
      return null;
    }
  })();
  const overBalance = amountUnits !== null && usdcBalance !== undefined && amountUnits > usdcBalance;
  const canSend = amountUnits !== null && amountUnits > BigInt(0) && !overBalance;

  const run = (label: string, fn: () => Promise<void>) => {
    setNotice(null);
    return txRun(label, fn);
  };
  /** An ending the panel only shows as a note: a person who left gets it as a notification. */
  const endNote = (title: string, body: string) => {
    setNotice(body);
    if (hasLeft()) notify({ kind: 'tx', tone: 'info', title, body, stay: true, href: '/baskets' });
  };

  // Stage 1: fetch what would be signed and show it BEFORE asking the wallet.
  const startEnroll = () =>
    run('review', async () => {
      if (ENROLLMENT_PAUSED) throw new Error(ENROLLMENT_PAUSED_MESSAGE);
      setReview(await api<EnrollStage1>('/api/baskets/enroll/signature', { method: 'POST', body: { owner: address } }));
    });

  // Stage 2: sign the unchanged message, submit with the round-trip fields untouched.
  const confirmEnroll = () =>
    run('enroll', async () => {
      if (!review) return;
      if (ENROLLMENT_PAUSED) throw new Error(ENROLLMENT_PAUSED_MESSAGE);
      mustBeOnScreen();
      const signature = await signMessageAsync({ message: { raw: review.message.raw } });
      await submitSigned(
        '/api/baskets/enroll',
        {
          owner: address,
          flowId: review.flowId,
          accountIndex: review.accountIndex,
          agentAccountId: review.agentAccountId,
          signature,
          portfolioName: 'Afterbook Basis Tilt',
        },
        'enrollment',
      );
      setReview(null);
      setNotice('Enrolled. Automation is on — send funds to the deposit address below and the first rebalance will allocate them.');
      notify({ kind: 'tx', tone: 'success', title: 'Enrolled in Basis Tilt', body: 'Send USDC to your deposit address to get started.', stay: hasLeft() });
      settled();
      await refresh();
    });

  const startAutomation = () =>
    run('start', async () => {
      // Only after a finished, clean check of the account (the same one deposits need): not while it is still running,
      // not when the chain couldn't be read, not when it shows the account tampered with. Start moves no funds, so a
      // flaky RPC only delays it; press Refresh.
      if (!depositAddr) {
        throw new Error(accountTampered
          ? 'Refused: this account is no longer set up the way it was created, so automation stays off.'
          : 'Your Basis Tilt account hasn\u2019t been confirmed yet, so automation can\u2019t start. Wait a moment or press Refresh.');
      }
      // The owner signs a short, dated text first (no funds move): the route refuses a start without it, so
      // nobody else can restart this portfolio's automation (lib/baskets/startAuth.ts).
      if (!address) throw new Error('Connect a wallet first.');
      const issuedAt = Date.now();
      mustBeOnScreen();
      const signature = await signMessageAsync({ message: startMessage(address, issuedAt) });
      await submitSigned('/api/baskets/start', { owner: address, issuedAt, signature }, 'request to start automation');
      endNote('Basis Tilt', 'Automation started.');
      settled();
      await refresh();
    });

  // A plain ERC-20 transfer from the user's own wallet to their own Glider
  // smart account — the wallet shows the exact recipient and amount, and this
  // app never holds the funds. Recipient is re-derived from Glider's portfolio
  // response, not from anything the user typed.
  const sendUsdc = (to: string) =>
    run('deposit', async () => {
      setDepositSent(false);
      const value = parseUnits(amount, USDC.decimals);
      if (value <= BigInt(0)) throw new Error('Enter an amount above zero.');
      if (usdcBalance !== undefined && value > usdcBalance) throw new Error('That is more USDC than your wallet holds on Base.');
      const problem =
        depositAccountProblem(address, deposit) ??
        (deposit?.accountId.split(':')[2]?.toLowerCase() !== to.toLowerCase() ? 'the address changed.' : null) ??
        (address && publicClient ? await deployedAccountProblem(publicClient, address, to as Hex) : 'Connect a wallet first.');
      if (problem || !publicClient) throw new Error(`Refused: ${problem ?? 'Base is not reachable right now.'} Nothing was sent.`);
      mustBeOnScreen();
      const hash = await writeContractAsync({ address: USDC.address, abi: erc20Abi, functionName: 'transfer', args: [to as Hex, value], chainId: base.id, dataSuffix: BUILDER_CODE_SUFFIX });
      const ended = beginSignedStep(address!, 'deposit');
      setDepositSent(true);
      setAmount('');
      const sent = formatUnits(value, USDC.decimals);
      const link = (h: string) => `https://basescan.org/tx/${h}`;
      const note = (h: string, text: string) =>
        setNotice(
          <>
            {sent} USDC sent.{' '}
            <a href={link(h)} target="_blank" rel="noopener noreferrer" className="emph-link">View transaction&nbsp;<span className="ext-arrow">↗</span></a>.{text}
          </>,
        );
      note(hash, ' Waiting for it to confirm on Base.');
      notify({ kind: 'tx', tone: 'info', title: 'USDC sent', body: 'Waiting for it to confirm on Base.', href: link(hash) });
      try {
        const mined = await waitOk(publicClient, address, hash, 'The transfer didn\u2019t go through (it reverted or was cancelled), so your USDC didn\u2019t move; only the network fee was paid.');
        note(mined, ' It shows below as USDC in your account, and in your Balance once Glider has counted it.');
        notify({ kind: 'tx', tone: 'success', title: 'USDC deposited', body: 'It is in your Basis Tilt account. Your balance there updates once Glider has counted it.', stay: hasLeft(), href: link(mined) });
        settled();
      } catch (e) {
        // The error line says how it ended; the note keeps only the transaction.
        setNotice(
          <a href={link(hash)} target="_blank" rel="noopener noreferrer" className="emph-link">View the transaction&nbsp;<span className="ext-arrow">↗</span></a>,
        );
        throw new AfterSigningError((e as Error).message, link(hash));
      } finally {
        ended();
        void refetchUsdc();
        void refetchAccountUsdc();
        setTimeout(() => void refresh(), 10000);
      }
    });

  const withdrawAll = (liquidate: boolean) =>
    run('withdraw', async () => {
      const assets = (positions?.assets ?? []).filter((a) => a.balanceRaw !== '0' && a.assetId.startsWith('eip155:8453/'));
      if (assets.length === 0) throw new Error('Nothing to withdraw yet.');
      // The account must pass #194's address maths (an undeployed account passes on the maths alone). What the chain
      // shows doesn't block an exit: a failed read or an account no longer set up as created (warned about above the
      // buttons) still lets the person withdraw, because withdrawalProblem pins the recipient to this wallet.
      const accountProblem = depositAccountProblem(address, deposit);
      if (accountProblem) throw new Error(`Refused: ${accountProblem} Nothing was signed.`);
      const asked = assets.map((a) => ({ assetId: a.assetId, amountRaw: a.balanceRaw }));
      // Selling to USDC: the owner signs a short dated text first, so nobody else can ask Glider to prepare a sale
      // of this portfolio (until Glider confirms that step does nothing; lib/baskets/startAuth.ts).
      let auth = {};
      if (liquidate) {
        if (!address) throw new Error('Connect a wallet first.');
        const issuedAt = Date.now();
        mustBeOnScreen();
        auth = { issuedAt, signature: await signMessageAsync({ message: ownerActionMessage('withdraw-sell', address, issuedAt) }) };
      }
      // Left after that first signature: don't even ask for the sale to be prepared.
      mustBeOnScreen();
      const sig = await api<{ typedData: { domain: object; types: Record<string, unknown>; primaryType: string; message: unknown } }>(
        '/api/baskets/withdraw/signature',
        { method: 'POST', body: { owner: address, liquidate, assets: asked, ...auth } },
      );
      // The typed data comes from Glider through our server: sign it only if it is exactly this withdrawal, to this
      // wallet, from this portfolio's account (lib/baskets/withdrawCheck.ts).
      const problem =
        address && portfolio && deposit
          ? withdrawalProblem(sig.typedData, {
              owner: address,
              accountId: deposit.accountId,
              portfolioId: portfolio.portfolioId,
              assets: asked,
              liquidate,
              nowSec: Math.floor(Date.now() / 1000),
            })
          : 'your Basis Tilt account is not loaded.';
      if (problem) throw new Error(`Refused: the withdrawal to sign is not the one you asked for: ${problem} Nothing was signed.`);
      const { domain, types, primaryType, message } = sig.typedData;
      mustBeOnScreen(LEFT_PREPARED);
      const signature = await signTypedDataAsync({ domain, types, primaryType, message } as Parameters<typeof signTypedDataAsync>[0]);
      const ended = beginSignedStep(address!, 'withdrawal');
      try {
        const { operationId } = await submitSigned<{ operationId: string }>('/api/baskets/withdraw', { owner: address, message, signature }, 'withdrawal');
        setNotice('Withdrawal submitted — waiting for it to settle…');
        notify({ kind: 'tx', tone: 'info', title: 'Withdrawal submitted', body: 'Waiting for it to settle.' });
        // Poll Glider's operation until it reaches a terminal state (every 3s,
        // up to ~2 min), then re-read balances instead of guessing with a timer.
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          let op: { state: string; error: string | null };
          try {
            op = await api(`/api/baskets/operation?owner=${address}&operationId=${encodeURIComponent(operationId)}`);
          } catch {
            // The withdrawal itself was already accepted; only the status check
            // failed. Say that instead of showing an error that reads like a failed withdrawal.
            endNote('Withdrawal submitted', 'Withdrawal submitted, but its status could not be read. Press Refresh to see your balance.');
            settled();
            await refresh();
            return;
          }
          if (op.state === 'completed') {
            setNotice('Withdrawal complete — the funds are in your wallet.');
            notify({ kind: 'tx', tone: 'success', title: 'Withdrawal complete', body: 'The funds are in your wallet.', stay: hasLeft() });
            settled();
            await refresh();
            return;
          }
          if (op.state === 'failed' || op.state === 'cancelled') {
            throw new AfterSigningError(`Withdrawal ${op.state}${op.error ? `: ${op.error}` : ''}. Your funds stay in your Basis Tilt account.`);
          }
        }
        endNote('Withdrawal still processing', 'Still processing — press Refresh in a minute to check.');
        settled();
        await refresh();
      } finally {
        ended();
      }
    });

  if (!address) {
    return (
      <>
        <p className="geo-note" style={{ marginTop: 0 }}>{ENROLLMENT_PAUSED ? 'Connect a wallet to see your Basis Tilt account.' : 'Connect a wallet to enroll in Basis Tilt.'}</p>
        <WalletConnectButton />
      </>
    );
  }
  if (!loaded) return <p className="geo-note" style={{ marginTop: 0 }}>Checking your portfolio…</p>;

  const withdrawable = (positions?.assets ?? []).some((a) => a.balanceRaw !== '0');

  return (
    <>
      {!portfolio && ENROLLMENT_PAUSED && (
        <p className="geo-note" style={{ marginTop: 0 }}>
          {ENROLLMENT_PAUSED_MESSAGE}
        </p>
      )}

      {!portfolio && !review && !ENROLLMENT_PAUSED && (
        <>
          <p className="geo-note" style={{ marginTop: 0 }}>
            Enrolling creates a smart account on Base owned by your wallet. Glider&apos;s automation key can also move its funds, change its settings and sign as the account: only Glider&apos;s own system limits what it does, not a contract rule. Afterbook never holds funds.
          </p>
          <label className="geo-note" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 12 }}>
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} disabled={locked} style={{ marginTop: 3 }} />
            <span>
              I have read the{' '}
              <a href="/baskets/risks" target="_blank" rel="noopener noreferrer" className="emph-link">
                risks and terms
              </a>
              , including that I can lose money, and that this is not available to people in the US.
            </span>
          </label>
          <button type="button" className="btn" onClick={startEnroll} disabled={locked || !ack}>
            {busy === 'review' ? 'Preparing…' : 'Enroll in Basis Tilt'}
          </button>
        </>
      )}

      {!portfolio && review && !ENROLLMENT_PAUSED && (
        <>
          <p className="geo-note" style={{ marginTop: 0 }}>
            You are about to sign a message that creates a Base smart account owned by <code>{address}</code> and gives
            Glider&apos;s automation key unrestricted permission on it: that key can move the account&apos;s funds, change its
            settings and sign as the account, and only Glider&apos;s own system limits it to rebalancing toward Basis Tilt. Signing does not move any
            funds.
          </p>
          <p className="geo-note">
            Agent: <code>{review.agentAccountId}</code>
            <br />
            Message hash: <code>{review.message.raw}</code>
          </p>
          <div className="basket-row">
            <button type="button" className="btn" onClick={confirmEnroll} disabled={locked}>
              {busy === 'enroll' ? 'Waiting for signature…' : 'Sign and enroll'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setReview(null)} disabled={locked}>
              Cancel
            </button>
          </div>
        </>
      )}

      {portfolio && (
        <>
          <p className="geo-note" style={{ marginTop: 0 }}>
            Deposit address on Base: <code>{depositAddr ?? (candidate && !depositProblem ? 'checking…' : 'unavailable')}</code>
            <br />
            {depositProblem ? (
              <span className="geo-note-blocked">{depositProblem}</span>
            ) : (
              <>
                Only send assets on <strong>Base</strong> to this address. Funds sent on another network, or to the wrong
                address, may not be recoverable.
              </>
            )}
          </p>
          {depositAddr && (
            <div className="basket-deposit">
              <p className="geo-note" style={{ marginTop: 0 }}>
                Your wallet: {usdcBalance !== undefined ? `${formatUnits(usdcBalance, USDC.decimals)} USDC` : '…'} on Base
              </p>
              <div className="basket-row">
                <input
                  inputMode="decimal"
                  aria-label="USDC amount"
                  placeholder="USDC amount"
                  className="basket-amount"
                  value={amount}
                  onChange={(e) => {
                    const next = e.target.value.replace(/[^0-9.]/g, '');
                    // USDC has 6 decimals; refuse more rather than silently rounding the amount sent.
                    if (/^\d*\.?\d{0,6}$/.test(next)) setAmount(next);
                  }}
                  disabled={locked}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => usdcBalance !== undefined && setAmount(formatUnits(usdcBalance, USDC.decimals))}
                  disabled={locked || !usdcBalance}
                >
                  Max
                </button>
                <button type="button" className="btn" onClick={() => sendUsdc(depositAddr)} disabled={locked || !canSend}>
                  {busy === 'deposit' ? (depositSent ? 'Confirming onchain…' : 'Confirm in wallet…') : 'Send USDC'}
                </button>
              </div>
              {overBalance && (
                <p className="geo-note geo-note-blocked" style={{ marginTop: 0 }}>
                  That is more than the {formatUnits(usdcBalance ?? BigInt(0), USDC.decimals)} USDC in your wallet on Base.
                </p>
              )}
              <p className="geo-note" style={{ marginTop: 0 }}>
                Sends USDC from your wallet to your own Basis Tilt account on Base, then Glider spreads it across the
                basket. Each position needs at least $1 to trade, so tiny deposits may leave some names unfilled.
                Glider&apos;s automation key can move funds out of this account and sign as the account; only Glider&apos;s own system limits that,
                not a contract rule.
              </p>
            </div>
          )}
          {positions && (
            <p className="geo-note">
              Balance {usd(positions.totalValueUsd)} · automation {portfolio.schedule.status}
              {positions.assets.filter((a) => a.balanceRaw !== '0').map((a) => (
                <span key={a.assetId} style={{ display: 'block' }}>
                  {a.symbol} {a.balance} ({usd(a.valueUsd)})
                </span>
              ))}
              {positions.warnings?.map((w) => (
                <span key={w.kind + w.message} style={{ display: 'block' }}>
                  Note: {w.message}
                </span>
              ))}
            </p>
          )}
          {accountUsdc !== undefined && accountUsdc >= BigInt(10_000) && (
            <p className="geo-note">
              USDC in your account on Base: {formatUnits(accountUsdc, USDC.decimals)}
              {positions && Number(positions.totalValueUsd) < 0.01 && (
                <span style={{ display: 'block' }}>
                  It is in your account. Glider has not counted it yet, so Balance shows $0.00 and Withdraw stays
                  off until it does. That can take a while after the deposit confirms: press Refresh later.
                </span>
              )}
            </p>
          )}
          {accountTampered && (
            <p className="geo-note geo-note-blocked">
              Warning: your Basis Tilt account on Base is no longer set up the way it was created (another implementation,
              root validator or signer), so someone other than your wallet may now control it. Deposits and automation are
              off. You can still ask for a withdrawal: it can only pay this wallet, so requesting it now is the safest step,
              though whether it goes through depends on who now controls the account.
            </p>
          )}
          <div className="basket-row">
            {portfolio.schedule.status === 'paused' && (
              <button type="button" className="btn" onClick={startAutomation} disabled={locked || !withdrawable || !depositAddr}>
                {busy === 'start' ? 'Starting…' : 'Start automation'}
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => withdrawAll(true)} disabled={locked || !withdrawable}>
              {busy === 'withdraw' ? 'Withdrawing…' : 'Withdraw as USDC'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => withdrawAll(false)} disabled={locked || !withdrawable}>
              Withdraw as tokens
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => void refresh()} disabled={locked}>
              Refresh
            </button>
          </div>
        </>
      )}

      {earlier && (
        <p className="geo-note" role="status">
          A {earlier} you signed with this wallet is still being confirmed. These buttons unlock once it ends.
        </p>
      )}
      {notice && <p className="geo-note">{notice}</p>}
      {error && <p className="geo-note geo-note-blocked">{error}</p>}
    </>
  );
}
