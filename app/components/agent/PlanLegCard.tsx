// One stock of a trade plan: its verdict, figures and reasons, as the code wrote them. Shared by /plan and
// an agent's saved plan (/plan/<id>); the action under it (a "Review" button) is the page's own.
import type { ReactNode } from 'react';
import type { PlanLeg } from '@/lib/agent/plan';
import { SPLIT_RATIO } from '@/lib/market/realPrice';
import { getStock } from '@/lib/stocks/tokens';
import { bpPct, costFigure, gapFigure, usd, usdExact } from '@/lib/format';
import { SymbolTile } from '../ui/SymbolTile';

export const VERDICT_LABEL: Record<PlanLeg['verdict'], string> = { buy: 'Passes your limits', wait: 'Wait', skip: 'Skip' };

/** The plan's gap and what it is measured from, and at night how far the token is from the night price, so it doesn't look like
 *  a mistake next to Home, which shows that one. */
export function GapFigure({ leg }: { leg: Pick<PlanLeg, 'gapBp' | 'gapAgainst' | 'night'> }) {
  // Not a gap a split's size: the buy still waits, but the figure may not be per the same share (as nightReference has it).
  const ratio = leg.night ? 1 + leg.night.gapBp / 10_000 : null;
  const shown = ratio != null && ratio < SPLIT_RATIO && ratio > 1 / SPLIT_RATIO;
  return (
    <div>
      <dt>{leg.gapAgainst === 'close' ? 'Gap from the last close' : `Gap vs cash ${leg.gapAgainst}`}</dt>
      <dd>{gapFigure(leg.gapBp)}</dd>
      {leg.night && shown && <dd className="plan-night">About {bpPct(leg.night.gapBp)} from {leg.night.overnight ? 'the night price' : 'Chainlink’s last price'}</dd>}
    </div>
  );
}

export function PlanLegCard({ leg, children }: { leg: PlanLeg; children?: ReactNode }) {
  const stock = getStock(leg.symbol);
  return (
    <li className={`plan-leg plan-leg-${leg.verdict}`}>
      <div className="plan-leg-head">
        <SymbolTile cashTicker={stock?.cashTicker ?? leg.symbol} />
        <div className="plan-leg-name">
          <strong>{leg.symbol}</strong>
          <span>{leg.name}</span>
        </div>
        <span className="plan-verdict">{VERDICT_LABEL[leg.verdict]}</span>
      </div>
      <dl className="plan-figures">
        <GapFigure leg={leg} />
        <div>
          <dt>Onchain price</dt>
          <dd>{usd(leg.priceUsd)}</dd>
        </div>
        {leg.verdict === 'buy' && (
          <>
            <div>
              <dt>Buy</dt>
              <dd>{usdExact(leg.usd ?? 0)}</dd>
            </div>
            <div>
              <dt>Cost to trade</dt>
              <dd>{costFigure(leg.costBp ?? 0)}</dd>
            </div>
          </>
        )}
      </dl>
      <ul className="plan-reasons">
        {leg.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      {children}
    </li>
  );
}
