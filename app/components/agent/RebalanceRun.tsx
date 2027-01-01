'use client';

// One due run of a rebalance rule on /rules (lib/agent/rebalance.ts, owner 2026-11-14): where the wallet's
// basket stands against its targets (read onchain when the run was checked), what this run would buy
// (toward each stock's target share of the basket after this run, in proportion to how far below it is), and the normal basket buy to review and sign it,
// behind the same region and eligibility checks. Buy-only: nothing is sold. The drift view also links to
// /build for anyone who wants to rebalance by hand.
import { caveatIn } from '@/lib/agent/earningsCaveat';
import Link from 'next/link';
import type { Hex } from 'viem';
import type { GeoInfo } from '@/lib/server/geo';
import type { Rule } from '@/lib/agent/rules';
import type { RebalancePlan } from '@/lib/agent/rebalancePlan';
import { formatSpec } from '@/lib/build/customBasket';
import { dustUsd } from '@/lib/agent/rebalance';
import { getStock } from '@/lib/stocks/tokens';
import { costFigure, formatNextOpen, usd } from '@/lib/format';
import { BasketBuyPanel } from '../baskets/BasketBuyPanel';
import { EligibilityText } from '../ui/EligibilityText';

export interface RebalanceCheck {
  ruleId: string;
  slot: string;
  plan: RebalancePlan;
  session: { state: string; label: string; nextOpenIso: string };
  checkedAt: number;
  /** When the holdings were read, at which Base block, and for which wallet. */
  readAtMs: number;
  blockNumber: string;
  address: string;
  /** What the run may spend (the rule's amount, cut to what's left of its cap). */
  budgetUsd: number;
}

const ticker = (s: string) => s.replace(/c$/, '');
const pct = (v: number) => `${v.toFixed(1)}%`;
const pts = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)} pts`;

export function RebalanceRun({
  check,
  rule,
  geo,
  eligible,
  setEligible,
  mode,
  heldText,
  onRunAsked,
  onRunSent,
  onRunDone,
  onRunNothing,
  onBusy,
  locked,
}: {
  check: RebalanceCheck;
  rule: Rule;
  geo: GeoInfo;
  eligible: boolean;
  setEligible: (v: boolean) => void;
  /** 'buy': due and fresh; 'pending': its buy was sent; 'gone': no longer due; 'stale': check again. */
  mode: 'buy' | 'pending' | 'gone' | 'stale' | 'held';
  /** Why a 'held' run isn't offered. */
  heldText: string | null;
  onRunAsked: (usd: number, later: boolean) => () => void;
  onRunSent: (totalUsd: number, hash: Hex) => void;
  onRunDone: (r: { paidUsd: number; hashes: Hex[]; notBought: string[]; late?: { hash: Hex | null; usd: number } }) => void;
  onRunNothing: (firstSwap: Hex) => void;
  /** The basket buy is preparing, asking the wallet or sending: the page locks everything that could unmount it. */
  onBusy: (busy: boolean) => void;
  /** A run is in progress: the eligibility box can't be unticked (that would unmount the buy mid-run). */
  locked: boolean;
}) {
  const { plan } = check;
  const held = plan.drift.reduce((s, d) => s + d.valueUsd, 0);
  // Holdings under $1 or 1% of the run count as nothing held: no percentages for them (lib/agent/rebalance.ts).
  const fresh = plan.drift.every((d) => d.currentPct == null);
  const targets = rule.targets ?? [];
  // Each stock's share once this run is bought, so the view shows what the split aims at, not only where it starts.
  const after = (sym: string, valueUsd: number) => {
    const total = held + (plan.picks ? plan.investedUsd : 0);
    const bought = plan.picks?.find((p) => p.symbol === sym)?.usd ?? 0;
    return total > 0 ? ((valueUsd + bought) / total) * 100 : null;
  };
  const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  return (
    <div className="plan-swap rebalance-run">
      <h3>Where your basket stands</h3>
      <ul className="plan-reasons rebalance-drift">
        {plan.drift.map((d) => (
          <li key={d.symbol}>
            <strong>{ticker(d.symbol)}</strong> {usd(d.valueUsd, 2)}
            {d.currentPct != null ? ` · ${pct(d.currentPct)} now vs ${d.targetPct}% target (${pts(d.driftPts!)})` : ` · ${d.targetPct}% target`}
            {plan.picks && after(d.symbol, d.valueUsd) != null ? ` · ${pct(after(d.symbol, d.valueUsd)!)} after this run` : ''}
          </li>
        ))}
      </ul>
      <p className="plan-hint">
        Holdings read onchain at {time(check.readAtMs)} (Base block {Number(check.blockNumber).toLocaleString('en-US')}) for {check.address.slice(0, 6)}…{check.address.slice(-4)}, valued at
        the pool prices. {!fresh ? '' : held > 0 ? `You hold only a small amount of these, under ${usd(dustUsd(check.budgetUsd), 2)} here (the larger of $1 and 1% of the run), which counts as nothing held, so this run buys at the target weights. ` : 'You hold none of these yet, so this run buys at the target weights. '}
        {check.session.label}
        {check.session.state.startsWith('closed') && ` · cash reopens ${formatNextOpen(check.session.nextOpenIso)}`}
      </p>
      <p className="plan-hint">
        A rule run only buys. It aims at each stock’s target share of the basket after this run, so a stock a little over its target now can
        still get a small part. To sell what is over target, rebalance by hand on{' '}
        <Link href={`/build/${formatSpec(targets)}`} className="emph-link">
          this basket’s page
        </Link>
        .
      </p>

      {plan.picks ? (
        <>
          <h3>This run: {usd(plan.investedUsd, 2)}</h3>
          {plan.firstRunNote && <p className="plan-hint">{plan.firstRunNote}</p>}
          <ul className="plan-reasons">
            {plan.picks.map((p) => (
              <li key={p.symbol}>
                {ticker(p.symbol)} {usd(p.usd, 2)} ({p.weightPct}% of this run), cost to trade about {costFigure(p.costBp)}
                {p.sizedDownBy ? `, cut by ${p.sizedDownBy === 'cost limit' ? 'your cost limit' : 'the swap caps'}` : ''}
                {caveatIn(plan.legs.find((l) => l.symbol === p.symbol)) && <span className="plan-hint"> {caveatIn(plan.legs.find((l) => l.symbol === p.symbol))}</span>}
              </li>
            ))}
          </ul>
          {plan.cashUsd >= 0.01 && (
            <p className="plan-hint">
              {usd(plan.cashUsd, 2)} of this run’s {usd(check.budgetUsd, 2)} stays in your wallet
              {plan.cashWhy ? `${plan.cashWhy.startsWith(':') ? '' : ' '}${plan.cashWhy}.` : '.'}
            </p>
          )}
        </>
      ) : (
        <p className="geo-note">{plan.shortfall}</p>
      )}
      {plan.picks && plan.notBought.length > 0 && (
        <ul className="plan-reasons">
          {plan.notBought.map((n) => (
            <li key={n.symbol}>
              {ticker(n.symbol)} isn’t bought this run: {n.why}
            </li>
          ))}
        </ul>
      )}

      {mode === 'pending' ? (
        <p className="geo-note">Your wallet sent this run’s first swap; the run counts toward the rule’s cap and waits for it to confirm.</p>
      ) : mode === 'held' ? (
        <p className="geo-note">{heldText}</p>
      ) : mode === 'gone' ? (
        <p className="geo-note">This run is no longer due (bought, skipped or paused).</p>
      ) : mode === 'stale' ? (
        <p className="geo-note">
          This check is from {new Date(check.checkedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
          {rule.paused ? ' and the rule is paused' : ''}. Prices and holdings move, so check the run again before buying.
        </p>
      ) : plan.picks && plan.basket ? (
        geo.nonUs === true ? (
          <>
            <p className="geo-note">
              The basket buy below asks your wallet to approve exactly the total you review for KyberSwap’s router, then one swap per stock, each rebuilt and
              checked before you sign. It takes at most {usd(check.budgetUsd, 2)}; one buy per run, counted toward the rule’s cap.
            </p>
            <label className="eligibility">
              <input type="checkbox" checked={eligible} disabled={locked} onChange={(e) => setEligible(e.target.checked)} />
              <EligibilityText />
            </label>
            {eligible ? (
              <BasketBuyPanel
                key={`${check.ruleId}-${check.slot}-${check.checkedAt}`}
                legs={plan.basket}
                stocks={plan.basket.map((b) => ({ symbol: b.symbol, decimals: getStock(b.symbol)?.decimals ?? 8 }))}
                defaultUsd={plan.investedUsd}
                maxUsd={check.budgetUsd}
                onRunAsked={onRunAsked}
                onRunSent={onRunSent}
                onRunDone={onRunDone}
                onRunNothing={onRunNothing}
                onBusy={onBusy}
                noRest
              />
            ) : (
              <p className="geo-note">Tick the box above to review the buy.</p>
            )}
          </>
        ) : (
          <p className="geo-note geo-note-blocked">
            {geo.us
              ? "Trading is off in the United States: Coinbase's stock tokens aren't offered there. The rules and checks still work."
              : "Trading is off because we couldn't tell which country you're in (a VPN or privacy setting can hide it). The rules and checks still work."}
          </p>
        )
      ) : (
        <p className="geo-note">Nothing passes your limits for this run right now. Check again later today, or skip it; the next run is still on schedule.</p>
      )}
    </div>
  );
}
