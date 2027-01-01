// Where /rules keeps its rules and runs: this browser only (owner choice, 2026-11-11).
import { getStock } from '@/lib/stocks/tokens';
import { addHeldSwap, cleanRules, cleanRuns, runSymbol, type Rule, type RuleRun } from './rules';

export const RULES_KEY = 'afterbook-rules';
export const RUNS_KEY = 'afterbook-rule-runs';

export const known = (s: string) => !!getStock(s);
export const liveIds = (rules: Rule[]) => new Set(rules.map((r) => r.id));

const parsed = (text: string | null): unknown => {
  try {
    return JSON.parse(text ?? '[]');
  } catch {
    return []; // Not ours.
  }
};
/** null when the browser couldn't read them: that is not "no rules", and nothing may be saved over them then. */
export function readSaved(): { rules: Rule[]; runs: RuleRun[] } | null {
  let saved: (string | null)[];
  try {
    saved = [localStorage.getItem(RULES_KEY), localStorage.getItem(RUNS_KEY)];
  } catch {
    return null;
  }
  const rules = cleanRules(parsed(saved[0]), known);
  return { rules, runs: cleanRuns(parsed(saved[1]), liveIds(rules)) };
}
export const readStore = () => readSaved() ?? { rules: [], runs: [] };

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

/** Where the site before PR #365 (live until 2027-01-01) kept the requests a wallet had open: a rule's buy among them is held like any
 *  other lost one, since it can have been signed with no page left to hear it. All tabs share that list, so one young enough to be
 *  still waited for (OLD_OPEN_MS, the old site's own limit) is left to the old tab that asked, which writes its buy down itself;
 *  its run can't be bought here meanwhile (openInOldTab).
 *  Remove after March 2027. */
const OLD_KEY = 'afterbook-open-requests';
const OLD_OPEN_MS = 25 * 60_000;
interface OldRequest { at?: number; approval?: true; went?: boolean; run?: { ruleId?: string; slot?: string; usd?: number } }
function oldRequests(): OldRequest[] {
  try {
    const list = JSON.parse(localStorage.getItem(OLD_KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return []; // Not ours, or blocked storage.
  }
}
const stillWaited = (r: OldRequest) => Date.now() - (r.at ?? 0) < OLD_OPEN_MS;
const isBuy = (r: OldRequest) => !r.approval && !r.went; // an approval buys nothing, and one that went through is in the run already
/** Takes the old ones off the list before they are held, so none is ever held twice. Returns how to put them back; null when the
 *  browser refused, and then they wait for a later visit. */
function takeOld(): (() => void) | null {
  try {
    const was = localStorage.getItem(OLD_KEY);
    const young = oldRequests().filter(stillWaited);
    if (young.length) localStorage.setItem(OLD_KEY, JSON.stringify(young));
    else localStorage.removeItem(OLD_KEY);
    return () => {
      try {
        if (was !== null) localStorage.setItem(OLD_KEY, was);
      } catch {
        // Full or blocked since.
      }
    };
  } catch {
    return null;
  }
}
/** There is something left of the old list to look at again. */
export const hasOldRequests = () => oldRequests().length > 0;
const oldNotes = (rules: Rule[], runs: RuleRun[]): AskedRun[] =>
  oldRequests().flatMap((old) => {
    const { at = 0, run } = old;
    const rule = rules.find((r) => r.id === run?.ruleId);
    if (!rule || !run?.slot || !(Number(run.usd) > 0) || !isBuy(old) || stillWaited(old)) return [];
    // Skipped by the person since; or a later stock of a basket, which is in the run's planned total already. One asked before the run
    // was written down (at its first swap) is an earlier try, and not in it.
    const was = runs.find((r) => r.ruleId === rule.id && r.slot === run.slot);
    return was?.outcome === 'skipped' || (was?.whole && at >= was.at) ? [] : [{ ruleId: rule.id, symbol: runSymbol(rule), slot: run.slot, at, usd: Math.round(Number(run.usd) * 100) / 100 }];
  });

/** The runs (`ruleId|slot`) whose buy a tab from before PR #365 may still have open in the wallet, and, after holdAsked, those it
 *  couldn't hold because the browser refused to save. */
export function openInOldTab(): Set<string> {
  const saved = readSaved();
  const left = saved ? oldNotes(saved.rules, saved.runs) : [];
  // With the rules unreadable there is no telling which of them matter: all of them do.
  const waited = oldRequests().filter((r) => isBuy(r) && (!saved || stillWaited(r)));
  return new Set([...waited.map((r) => `${r.run?.ruleId}|${r.run?.slot}`), ...left.map((r) => `${r.ruleId}|${r.slot}`)]);
}

/** After a reload: a run whose request was open or cancelled is held until the person says what became of it, so it can't be bought
 *  twice. One bought on a later try too: the first request can have been signed as well, and then counts toward the cap.
 *  True when it saved something. */
export function holdAsked(): boolean {
  const saved = readSaved();
  if (!saved) return false; // nothing may be thrown away for rules that only couldn't be read
  const { rules, runs } = saved;
  const old = oldNotes(rules, runs);
  const putBack = takeOld();
  const lost: (AskedRun & { id?: string })[] = [...(putBack ? old : []), ...notes().filter((n) => !stillHere.has(n.id))];
  if (!lost.length) return false;
  let next = runs;
  for (const { id: _id, later, ...run } of lost) {
    const was = next.find((r) => r.ruleId === run.ruleId && r.slot === run.slot);
    if (later && was?.whole) continue;
    next = [addHeldSwap(was, { ...run, outcome: 'pending' }), ...next.filter((r) => r !== was)];
  }
  if (!writeStore(rules, cleanRuns(next, liveIds(rules)))) {
    putBack?.();
    return false;
  }
  keepNotes(notes().filter((n) => stillHere.has(n.id)));
  return true;
}

/** The person skipped the run after its request had expired: nothing to hold. */
export const forgetAsked = (ruleId: string, slot: string) => keepNotes(notes().filter((n) => n.ruleId !== ruleId || n.slot !== slot));
