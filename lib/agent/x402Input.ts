// Query strings of the paid agent routes (/api/v1/x402/plan, /api/v1/x402/basket) → the same inputs the
// page routes parse, through the same parsers (parsePlanInput, parseBriefInput), so the limits and the
// messages are the page's. GET like the other x402 routes. No `note`: on the page it is the person's own
// words for Claude to answer; an agent's free text would only be prompt surface, and the numbers decide.
// Unknown parameters are refused, so a typo ("budget=") is a 400 (not charged) instead of a silent default.
import { parsePlanInput, type PlanInput } from './plan';
import { PLAN_LIMITS } from './limits';
import { parseBriefInput, type BriefInput } from './brief';
import { SECTORS } from '../stocks/sectors';
import { BASKET_THEMES, unknownParam } from '../server/x402Routes';

/** "a,b" → ["a", "b"]; missing or empty → []. */
const list = (v: string | null) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
/** A present parameter as given (the parser reads numbers from strings); missing → undefined (its default). */
const opt = (params: URLSearchParams, k: string) => params.get(k) ?? undefined;

export function planFromQuery(params: URLSearchParams, known: (symbol: string) => boolean): PlanInput | string {
  const bad = unknownParam('plan', params);
  if (bad) return bad;
  const input = parsePlanInput(
    {
      symbols: list(params.get('symbols')),
      budgetUsd: opt(params, 'budgetUsd'),
      maxPremiumBp: opt(params, 'maxPremiumBp'),
      maxCostBp: opt(params, 'maxCostBp'),
      earningsDays: opt(params, 'earningsDays'),
    },
    known,
  );
  if (typeof input === 'string') return input;
  // A budget under the $10 minimum per stock can't size any buy (sizeLegs skips them all), so a paid plan would charge
  // for nothing: refused free, before the paywall (precheck) and in the handler. No symbols means the anyCount deepest.
  const stocks = input.symbols.length || PLAN_LIMITS.anyCount;
  if (input.budgetUsd < stocks * PLAN_LIMITS.minLegUsd) {
    return `the budget must be at least $${PLAN_LIMITS.minLegUsd} per stock: $${stocks * PLAN_LIMITS.minLegUsd} for ${stocks} stocks${input.symbols.length ? '' : ' (no symbols means the five deepest pools)'}`;
  }
  return input;
}

export function basketFromQuery(params: URLSearchParams): BriefInput | string {
  const bad = unknownParam('basket', params);
  if (bad) return bad;
  // The page's own words ("pick a theme from the list") assume a list on screen; an agent gets the list itself.
  const theme = params.get('theme');
  if (theme != null && !(BASKET_THEMES as readonly string[]).includes(theme)) return `unknown theme: ${theme.slice(0, 40)} (themes: ${BASKET_THEMES.join(', ')})`;
  const badSector = list(params.get('exclude')).find((s) => !(SECTORS as readonly string[]).includes(s));
  if (badSector) return `unknown sector to exclude: ${badSector.slice(0, 40)} (sectors: ${SECTORS.join(', ')})`;
  return parseBriefInput({
    theme: opt(params, 'theme'),
    exclude: list(params.get('exclude')),
    minStocks: opt(params, 'minStocks'),
    budgetUsd: opt(params, 'budgetUsd'),
    cashPct: opt(params, 'cashPct'),
    maxPremiumBp: opt(params, 'maxPremiumBp'),
    maxCostBp: opt(params, 'maxCostBp'),
    earningsDays: opt(params, 'earningsDays'),
  });
}
