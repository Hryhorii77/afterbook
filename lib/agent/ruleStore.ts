// Where /rules keeps its rules and runs: this browser only (owner choice, 2026-11-11). Also written from outside the page, for a
// run's buy signed after a reload, when the panel that asked for it is gone (recordLateRun).
import { getStock } from '@/lib/stocks/tokens';
import { addLateSwap, cleanRules, cleanRuns, isRebalance, runSymbol, type Rule, type RuleRun } from './rules';

export const RULES_KEY = 'afterbook-rules';
export const RUNS_KEY = 'afterbook-rule-runs';
/** On `window`, when recordLateRun wrote a run: the browser's own `storage` event reaches only other tabs. */
export const RUNS_CHANGED = 'afterbook-rule-runs-changed';

export const known = (s: string) => !!getStock(s);
export const liveIds = (rules: Rule[]) => new Set(rules.map((r) => r.id));

export function readStore(): { rules: Rule[]; runs: RuleRun[] } {
  try {
    const rules = cleanRules(JSON.parse(localStorage.getItem(RULES_KEY) ?? '[]'), known);
    return { rules, runs: cleanRuns(JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]'), liveIds(rules)) };
  } catch {
    return { rules: [], runs: [] };
  }
}

/** False when the browser refused to save (private window, storage blocked or full). */
export function writeStore(rules: Rule[], runs: RuleRun[]): boolean {
  try {
    localStorage.setItem(RULES_KEY, JSON.stringify(rules));
    localStorage.setItem(RUNS_KEY, JSON.stringify(runs));
    return true;
  } catch {
    return false;
  }
}

/** The run a wallet request buys for, and what that swap spends: kept with the open request (lib/wallet/openRequests.ts). */
export interface RunOf {
  ruleId: string;
  slot: string;
  usd: number;
}

/** A run's buy signed after its page was reloaded: held and counted toward the cap like any late swap (addLateSwap). */
export function recordLateRun(of: RunOf, hash: string | null, now = Date.now()): void {
  const { rules, runs } = readStore();
  const rule = rules.find((r) => r.id === of.ruleId);
  if (!rule) return;
  const mine = (r: RuleRun) => r.ruleId === of.ruleId && r.slot === of.slot;
  const was = runs.find(mine);
  if (was?.whole) return;
  const run = addLateSwap(was, { ruleId: of.ruleId, symbol: runSymbol(rule), slot: of.slot, at: now, outcome: 'pending', usd: Math.round(of.usd * 100) / 100, ...(hash ? { hash } : {}), ...(was?.note && isRebalance(rule) ? { note: 'stopped part way; one more swap was signed later' } : {}) });
  writeStore(rules, cleanRuns([run, ...runs.filter((r) => !mine(r))], liveIds(rules)));
  window.dispatchEvent(new Event(RUNS_CHANGED));
}
