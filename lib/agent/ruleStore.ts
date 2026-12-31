// Where /rules keeps its rules and runs: this browser only (owner choice, 2026-11-11).
import { getStock } from '@/lib/stocks/tokens';
import { addLateSwap, cleanRules, cleanRuns, type Rule, type RuleRun } from './rules';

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

/** The buy a run is asking the wallet for right now. In this tab's own storage: it outlives a reload (iPhones reload a page left for
 *  the wallet), and another tab never takes a request still open here for a lost one. */
const ASKED_KEY = 'afterbook-rule-asked';
type AskedRun = Pick<RuleRun, 'ruleId' | 'symbol' | 'slot' | 'at'> & { usd: number };

/** The note is from this page load: its run is still going in memory, also behind another page of the site, and says itself how it ends. */
let stillHere = false;

export function noteAsked(run: AskedRun | null) {
  stillHere = run !== null;
  try {
    if (run) sessionStorage.setItem(ASKED_KEY, JSON.stringify(run));
    else sessionStorage.removeItem(ASKED_KEY);
  } catch {
    // Blocked storage: as without it.
  }
}

/** After a reload: a run whose request was open is held until the person says what became of it, so it can't be bought twice. */
export function holdAsked() {
  if (stillHere) return;
  try {
    const asked = JSON.parse(sessionStorage.getItem(ASKED_KEY) ?? 'null') as AskedRun | null;
    if (!asked) return;
    const { rules, runs } = readStore();
    const mine = (r: RuleRun) => r.ruleId === asked.ruleId && r.slot === asked.slot;
    const held = addLateSwap(runs.find(mine), { ...asked, outcome: 'pending' });
    const next = cleanRuns([held, ...runs.filter((r) => !mine(r))], liveIds(rules));
    if (writeStore(rules, next)) noteAsked(null);
  } catch {
    // Not ours, or blocked storage.
  }
}

/** The person skipped the run after its request had expired: nothing to hold. */
export function forgetAsked(ruleId: string, slot: string) {
  try {
    const asked = JSON.parse(sessionStorage.getItem(ASKED_KEY) ?? 'null') as AskedRun | null;
    if (asked?.ruleId === ruleId && asked.slot === slot) noteAsked(null);
  } catch {
    // Not ours, or blocked storage.
  }
}
