// Where /rules keeps its rules and runs: this browser only (owner choice, 2026-11-11).
import { getStock } from '@/lib/stocks/tokens';
import { addHeldSwap, cleanRules, cleanRuns, joinRuns, runSymbol, type Rule, type RuleRun } from './rules';

export const RULES_KEY = 'afterbook-rules';
export const RUNS_KEY = 'afterbook-rule-runs';

export const known = (s: string) => !!getStock(s);
export const liveIds = (rules: Rule[]) => new Set(rules.map((r) => r.id));

interface Store {
  rules: Rule[];
  runs: RuleRun[];
}
const listOf = (text: string | null): unknown[] => {
  const list = JSON.parse(text ?? '[]') as unknown;
  if (!Array.isArray(list)) throw new Error('not a list');
  return list;
};
const listIn = (key: string) => listOf(localStorage.getItem(key));
/** null when the browser couldn't read them or what it has is broken: that is not "no rules" or "no buys", and nothing may be saved
 *  over them then. */
export function readSaved(): Store | null {
  try {
    const rules = cleanRules(listIn(RULES_KEY), known);
    return { rules, runs: cleanRuns(listIn(RUNS_KEY), liveIds(rules)) };
  } catch {
    return null;
  }
}

/** What stops a run from being bought here: one this browser can't write down would be due again, and could be bought twice.
 *  'damaged': what is saved can be read and makes no sense, which only the person can end (startOver). */
export function storeProblem(): 'blocked' | 'damaged' | null {
  try {
    // First: also when there is no room, starting over is the way out.
    const texts = [RULES_KEY, RUNS_KEY].map((key) => localStorage.getItem(key));
    if (texts.some((text) => !readable(() => listOf(text)))) return 'damaged';
    for (const store of [localStorage, sessionStorage]) {
      store.setItem(PROBE_KEY, 'x'.repeat(4_000)); // room for a run and its note
      store.removeItem(PROBE_KEY);
      for (const key of [RULES_KEY, RUNS_KEY]) store.getItem(key);
    }
  } catch {
    return 'blocked';
  }
  if (!readSaved()) return 'damaged';
  return unsaved.length ? 'blocked' : null; // room for a little isn't room for these
}
const PROBE_KEY = 'afterbook-rules-probe';
/** Takes damaged rules or runs away, keeping a copy under another name when there is room. False when the browser refused. */
export function startOver(): boolean {
  for (const key of [RULES_KEY, RUNS_KEY]) {
    try {
      const text = localStorage.getItem(key); // one that only can't be read throws here, and stays
      if (readable(() => listOf(text))) continue;
      localStorage.removeItem(key);
      try {
        localStorage.setItem(`${key}-damaged`, text ?? '');
      } catch {
        // No room for the copy: without it, or the page would stay locked for good.
      }
    } catch {
      return false;
    }
  }
  return storeProblem() !== 'damaged';
}
function readable(read: () => unknown[]): unknown[] | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Runs the browser refused to save although it could a moment earlier, each with the saved one it was made from: laid over the saved
 *  ones until a later try works. */
let unsaved: { run: RuleRun; base?: RuleRun }[] = [];
/** The last saved rules and runs seen, for when they can't be read. */
let last: Store = { rules: [], runs: [] };
/** Ends the notes of requests that were answered while their run wasn't saved yet. */
let notesToEnd: (() => void)[] = [];
const sameRun = (a: RuleRun) => (b: RuleRun) => a.ruleId === b.ruleId && a.slot === b.slot;

/** As saved. When only one of the lists can be read, that one is still shown (and exported); nothing is saved then (readSaved). */
function savedNow(): Store {
  const all = readSaved();
  if (all) return (last = all);
  const list = readable(() => listIn(RULES_KEY));
  const rules = list ? cleanRules(list, known) : last.rules;
  const runs = readable(() => listIn(RUNS_KEY));
  return (last = { rules, runs: runs ? cleanRuns(runs, liveIds(rules)) : last.runs });
}

/** The rules and runs now: another tab may have changed the saved ones. */
export function readStore(): Store {
  const { rules, runs } = savedNow();
  if (!unsaved.length) return { rules, runs };
  const mine = unsaved.map(({ run, base }) => joinRuns(run, runs.find(sameRun(run)), base));
  return { rules, runs: cleanRuns([...mine, ...runs.filter((r) => !mine.some(sameRun(r)))], liveIds(rules)) };
}

/** Saves. When the browser refuses (false), a changed rule is not taken: it would be gone on the next visit. A changed run is kept for
 *  retrySave, as it can be a buy; not one from a file (`imported`), which the person can import again. `runs` is made from readStore. */
export function saveStore(rules: Rule[], runs: RuleRun[], imported = false): boolean {
  const ok = readSaved() !== null && writeStore(rules, runs);
  if (ok) {
    unsaved = [];
    last = { rules, runs };
  } else if (!imported) {
    const saved = savedNow().runs;
    unsaved = runs.map((run) => ({ run, base: saved.find(sameRun(run)) })).filter(({ run, base }) => JSON.stringify(run) !== JSON.stringify(base));
  }
  endNotes();
  return ok;
}
/** Tries again what couldn't be saved. */
export function retrySave() {
  if (unsaved.length) {
    const { rules, runs } = readStore();
    saveStore(rules, runs);
  } else if (notesToEnd.length && !storeProblem()) endNotes();
}
/** Once every run is saved, or dropped since. */
function endNotes() {
  if (unsaved.length) return;
  for (const end of notesToEnd) end();
  // One that could not be taken away just now is tried again.
  if (!storeProblem()) notesToEnd = [];
}

/** Both or neither. False when the browser refused to save (private window, storage blocked or full). */
function writeStore(rules: Rule[], runs: RuleRun[]): boolean {
  let was: string | null = null;
  try {
    was = localStorage.getItem(RULES_KEY);
    localStorage.setItem(RULES_KEY, JSON.stringify(rules));
    localStorage.setItem(RUNS_KEY, JSON.stringify(runs));
    return true;
  } catch {
    try {
      if (was === null) localStorage.removeItem(RULES_KEY);
      else localStorage.setItem(RULES_KEY, was);
    } catch {
      // Refused as well: nothing was written.
    }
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
  const end = () => {
    stillHere.delete(id);
    keepNotes(notes().filter((n) => n.id !== id));
  };
  // Its run is only in memory as yet: after a reload the note is all there is.
  return () => void (unsaved.length ? notesToEnd.push(end) : end());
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
const stillWaited = (r: OldRequest, now: number) => now - (r.at ?? 0) < OLD_OPEN_MS;
const isBuy = (r: OldRequest) => !r.approval && !r.went; // an approval buys nothing, and one that went through is in the run already
/** Takes the old ones off the list before they are held, so none is ever held twice. Returns how to put them back; null when the
 *  browser refused, and then they wait for a later visit. */
function takeOld(now: number): (() => void) | null {
  try {
    const was = localStorage.getItem(OLD_KEY);
    const young = oldRequests().filter((r) => stillWaited(r, now));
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
const oldNotes = (rules: Rule[], runs: RuleRun[], now: number): AskedRun[] =>
  oldRequests().flatMap((old) => {
    const { at = 0, run } = old;
    const rule = rules.find((r) => r.id === run?.ruleId);
    if (!rule || !run?.slot || !(Number(run.usd) > 0) || !isBuy(old) || stillWaited(old, now)) return [];
    // Skipped by the person once it had expired; or a later stock of a basket, which is in the run's planned total already. One asked before the run
    // was written down (at its first swap) is an earlier try, and not in it.
    const was = runs.find((r) => r.ruleId === rule.id && r.slot === run.slot);
    return (was?.outcome === 'skipped' && was.at - at >= OLD_OPEN_MS) || (was?.whole && at >= was.at) ? [] : [{ ruleId: rule.id, symbol: runSymbol(rule), slot: run.slot, at, usd: Math.round(Number(run.usd) * 100) / 100 }];
  });

/** The runs (`ruleId|slot`) whose buy a tab from before PR #365 may still have open in the wallet. */
export const openInOldTab = (): Set<string> => new Set(oldRequests().filter((r) => isBuy(r) && stillWaited(r, Date.now())).map((r) => `${r.run?.ruleId}|${r.run?.slot}`));

/** After a reload: a run whose request was open or cancelled is held until the person says what became of it, so it can't be bought
 *  twice. One bought on a later try too: the first request can have been signed as well, and then counts toward the cap. */
export function holdAsked() {
  const saved = readSaved();
  // Nothing may be thrown away for rules that only couldn't be read, and what this page has yet to save comes first.
  if (!saved || unsaved.length) return;
  const { rules, runs } = saved;
  const now = Date.now(); // one time for both: a request that got old in between would be taken off the list and not held
  const old = oldNotes(rules, runs, now);
  const putBack = takeOld(now);
  const lost: (AskedRun & { id?: string })[] = [...(putBack ? old : []), ...notes().filter((n) => !stillHere.has(n.id))];
  if (!lost.length) return;
  let next = runs;
  for (const { id: _id, later, ...run } of lost) {
    const was = next.find((r) => r.ruleId === run.ruleId && r.slot === run.slot);
    if (later && was?.whole) continue;
    next = [addHeldSwap(was, { ...run, outcome: 'pending' }), ...next.filter((r) => r !== was)];
  }
  if (!writeStore(rules, cleanRuns(next, liveIds(rules)))) {
    putBack?.(); // and no run is offered while the browser can't save (storeProblem)
    return;
  }
  keepNotes(notes().filter((n) => stillHere.has(n.id)));
}

/** The person skipped the run after its request had expired: nothing to hold. */
export const forgetAsked = (ruleId: string, slot: string) => keepNotes(notes().filter((n) => n.ruleId !== ruleId || n.slot !== slot));
