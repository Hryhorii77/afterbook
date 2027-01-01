// Where /rules keeps its rules and runs: this browser only (owner choice, 2026-11-11).
import { getStock } from '@/lib/stocks/tokens';
import { addHeldSwap, cleanRules, cleanRuns, type Rule, type RuleRun } from './rules';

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

/** The buys runs asked the wallet for that may still be signed, one note per request. In this tab's own storage: it outlives a reload
 *  (iPhones reload a page left for the wallet), and another tab never takes a request still open here for a lost one. The limit of that:
 *  once the tab is closed, or in another one, the run is due again although the wallet can still sign the request. */
const ASKED_KEY = 'afterbook-rule-asked';
/** `later`: a basket's stock after its first one was sent. Until that run's end is known, its amount has this one in it already. */
type AskedRun = Pick<RuleRun, 'ruleId' | 'symbol' | 'slot' | 'at'> & { usd: number; later?: true };
type Note = AskedRun & { id: string };

function notes(): Note[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(ASKED_KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? list : [];
  } catch {
    return []; // Not ours, or blocked storage.
  }
}
function keepNotes(list: Note[]) {
  try {
    if (list.length) sessionStorage.setItem(ASKED_KEY, JSON.stringify(list.slice(-20)));
    else sessionStorage.removeItem(ASKED_KEY);
  } catch {
    // Blocked storage: as without them.
  }
}

/** Notes from this page load: their runs still go on in memory, also behind another page of the site, and say themselves how they end. */
const stillHere = new Set<string>();

/** Written right before the wallet is asked; what it returns takes away this request's own note. */
export function noteAsked(run: AskedRun): () => void {
  const id = `${run.at}-${Math.random().toString(36).slice(2)}`;
  stillHere.add(id);
  keepNotes([...notes(), { ...run, id }]);
  return () => {
    stillHere.delete(id);
    keepNotes(notes().filter((n) => n.id !== id));
  };
}

/** After a reload: a run whose request was open or cancelled is held until the person says what became of it, so it can't be bought
 *  twice. One bought on a later try too: the first request can have been signed as well, and then counts toward the cap. */
export function holdAsked() {
  const lost = notes().filter((n) => !stillHere.has(n.id));
  if (!lost.length) return;
  const { rules, runs } = readStore();
  let next = runs;
  for (const { id: _id, later, ...run } of lost) {
    const was = next.find((r) => r.ruleId === run.ruleId && r.slot === run.slot);
    if (later && was?.whole) continue;
    next = [addHeldSwap(was, { ...run, outcome: 'pending' }), ...next.filter((r) => r !== was)];
  }
  if (writeStore(rules, cleanRuns(next, liveIds(rules)))) keepNotes(notes().filter((n) => stillHere.has(n.id)));
}

/** The person skipped the run after its request had expired: nothing to hold. */
export const forgetAsked = (ruleId: string, slot: string) => keepNotes(notes().filter((n) => n.ruleId !== ruleId || n.slot !== slot));
