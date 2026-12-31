// Where /rules keeps its rules and runs: this browser only (owner choice, 2026-11-11).
import { getStock } from '@/lib/stocks/tokens';
import { cleanRules, cleanRuns, type Rule, type RuleRun } from './rules';

export const RULES_KEY = 'afterbook-rules';
export const RUNS_KEY = 'afterbook-rule-runs';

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
