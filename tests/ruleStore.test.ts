import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addNewSwap, finishRun, ruleState, runWith, runWithout, spentUsd, type Rule } from '../lib/agent/rules';

let { forgetAsked, holdAsked, noteAsked, openInOldTab, readStore, retrySave, saveStore, startOver, storeProblem } = await import('../lib/agent/ruleStore');
/** The page loads again: storage stays, memory doesn't. */
const reload = async () => {
  vi.resetModules();
  ({ forgetAsked, holdAsked, noteAsked, openInOldTab, readStore, retrySave, saveStore, startOver, storeProblem } = await import('../lib/agent/ruleStore'));
};

const storage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const rule: Rule = { id: 'rule_1', symbol: 'NVDAc', usd: 25, cadence: { kind: 'weekly', weekday: 5 }, capUsd: null, maxPremiumBp: 100, maxCostBp: 50, earningsDays: 0, paused: false, startKey: '2027-01-01', createdAt: 1 };
const HASH = `0x${'ab'.repeat(32)}`;
const asked = { ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-01-01', at: 5, usd: 25 };

beforeEach(async () => {
  await reload();
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  saveStore([rule], []);
});

describe('a rule’s buy the wallet had when the page was reloaded', () => {
  it('holds the run once, until the person says it didn’t go through', async () => {
    expect(readStore().rules).toHaveLength(1);
    noteAsked(asked);
    await reload();
    holdAsked();
    holdAsked();
    const { rules, runs } = readStore();
    expect(runs).toMatchObject([{ ruleId: 'rule_1', slot: '2027-01-01', outcome: 'pending', usd: 25 }]);
    expect(runs[0].hash).toBeUndefined();
    expect(ruleState(rules[0], runs, '2027-01-01').kind).not.toBe('due');
    expect(runWithout(runs[0], undefined)).toBeNull();
  });
  it.each(['ended', 'skipped'])('holds nothing when the request had %s', async (how) => {
    const over = noteAsked(asked);
    if (how === 'ended') over();
    else forgetAsked('rule_1', asked.slot);
    await reload();
    holdAsked();
    expect(readStore().runs).toEqual([]);
  });
  it('holds a buy the site before PR #365 left open, once, and nothing else from there', async () => {
    const old = (r: object) => ({ id: 1, account: '0x1', at: 5, ...r });
    const run = { ruleId: 'rule_1', slot: '2027-01-01', usd: 25 };
    const list = [old({ run }), old({ run, approval: true }), old({ run, went: true }), old({}), old({ run: { ...run, ruleId: 'gone' } }), old({ run: { ...run, slot: '2026-12-25' } })];
    saveStore([rule], [{ ruleId: 'rule_1', symbol: 'NVDAc', slot: '2026-12-25', at: 30 * 60_000, outcome: 'skipped' }]);
    localStorage.setItem('afterbook-open-requests', JSON.stringify(list));
    holdAsked();
    holdAsked();
    const { runs } = readStore();
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ slot: '2027-01-01', outcome: 'pending', usd: 25 });
    expect(runs[0].outcome).toBe('skipped');
    expect(localStorage.getItem('afterbook-open-requests')).toBeNull();
    localStorage.setItem('afterbook-open-requests', '{broken');
    expect(() => holdAsked()).not.toThrow();
  });
  it('leaves one an old tab may still be waiting for to that tab, until it is too old', () => {
    vi.useFakeTimers({ now: 100 * 60_000 });
    const run = { ruleId: 'rule_1', slot: '2027-01-01', usd: 25 };
    const young = { id: 2, account: '0x1', at: 80 * 60_000, run };
    localStorage.setItem('afterbook-open-requests', JSON.stringify([{ id: 1, account: '0x1', at: 10 * 60_000, run: { ...run, slot: '2026-12-25' } }, young]));
    holdAsked();
    expect(readStore().runs.map((r) => r.slot)).toEqual(['2026-12-25']);
    expect([...openInOldTab()]).toEqual(['rule_1|2027-01-01']);
    expect(JSON.parse(localStorage.getItem('afterbook-open-requests')!)).toEqual([young]);
    vi.setSystemTime(106 * 60_000);
    holdAsked();
    holdAsked();
    expect(readStore().runs).toHaveLength(2);
    expect(openInOldTab().size).toBe(0);
    expect(localStorage.getItem('afterbook-open-requests')).toBeNull();
    vi.useRealTimers();
  });
  it('throws nothing away, and holds nothing twice, when the browser can’t read or save', () => {
    const list = JSON.stringify([{ id: 1, account: '0x1', at: 5, run: { ruleId: 'rule_1', slot: '2027-01-01', usd: 25 } }]);
    const real = localStorage;
    real.setItem('afterbook-open-requests', list);
    const broken = (over: Partial<Storage>) => vi.stubGlobal('localStorage', { getItem: real.getItem, setItem: real.setItem, removeItem: real.removeItem, ...over });
    const fail = () => {
      throw new Error('blocked');
    };
    broken({ getItem: (k) => (k === 'afterbook-rules' ? fail() : real.getItem(k)) });
    holdAsked();
    expect(storeProblem()).not.toBeNull(); // no run is offered meanwhile
    broken({ removeItem: fail });
    holdAsked();
    broken({ setItem: (k, v) => (k === 'afterbook-rule-runs' ? fail() : real.setItem(k, v)) });
    holdAsked();
    vi.stubGlobal('localStorage', real);
    expect(readStore()).toMatchObject({ rules: [{ id: 'rule_1' }], runs: [] });
    expect(real.getItem('afterbook-open-requests')).toBe(list);
    holdAsked();
    holdAsked();
    expect(readStore().runs).toHaveLength(1);
  });
  /** The browser with one kind of call failing for the rules' keys, or for all of them. */
  const failing = (what: 'getItem' | 'setItem' | null) => {
    const fail = (k: string) => {
      if (k.startsWith('afterbook-rule')) throw new Error('blocked');
    };
    vi.stubGlobal('localStorage', { ...saved, ...(what ? { [what]: (k: string, v: string) => (fail(k), (saved[what] as (k: string, v?: string) => unknown)(k, v)) } : {}) });
  };
  let saved: ReturnType<typeof storage>;
  beforeEach(() => void (saved = localStorage as never));

  it.each(['getItem', 'setItem'] as const)('offers no run while %s fails, and keeps one sent in that moment until it is saved', async (what) => {
    const sent = { ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-01-01', at: 9, outcome: 'pending' as const, usd: 25, hash: HASH };
    expect(storeProblem()).toBeNull();
    const over = noteAsked(asked);
    readStore();
    failing(what);
    expect(storeProblem()).toBe('blocked');
    expect(saveStore([{ ...rule, paused: true }], [sent])).toBe(false);
    over();
    expect(readStore()).toMatchObject({ rules: [{ paused: false }], runs: [sent] }); // a rule's change isn't taken
    retrySave();
    expect(sessionStorage.getItem('afterbook-rule-asked')).not.toBeNull(); // a reload now would still hold the run
    failing(null);
    retrySave();
    expect(JSON.parse(saved.getItem('afterbook-rule-runs')!)).toMatchObject([sent]);
    expect(sessionStorage.getItem('afterbook-rule-asked')).toBeNull();
    await reload();
    holdAsked();
    expect(readStore().runs).toMatchObject([sent]);
    expect(readStore().runs[0].swaps).toBeUndefined(); // once
  });
  it('keeps both buys when another tab bought the run that this one could not save', () => {
    const mine = { ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-01-01', at: 9, outcome: 'pending' as const, usd: 25, hash: HASH };
    const theirs = { ...mine, at: 20, outcome: 'bought' as const, usd: 20, hash: HASH.replace('a', 'b') };
    failing('setItem');
    saveStore([rule], [mine]);
    saved.setItem('afterbook-rule-runs', JSON.stringify([theirs]));
    retrySave(); // refused again: still each once
    retrySave();
    failing(null);
    retrySave();
    expect(JSON.parse(saved.getItem('afterbook-rule-runs')!)).toMatchObject([{ outcome: 'pending', usd: 45, hash: HASH }]);
    // A newer state of the same swap is not another buy.
    failing('setItem');
    const [both] = readStore().runs;
    saveStore([rule], [finishRun(both, { ...mine, outcome: 'bought' })]);
    failing(null);
    retrySave();
    expect(readStore().runs).toMatchObject([{ outcome: 'bought', usd: 45 }]);
    // Nor does a skip cover a buy.
    failing('setItem');
    saveStore([rule], [...readStore().runs, { ...mine, slot: '2027-01-08', outcome: 'skipped' }]);
    saved.setItem('afterbook-rule-runs', JSON.stringify([{ ...theirs, slot: '2027-01-08' }]));
    failing(null);
    retrySave();
    expect(readStore().runs).toMatchObject([{ slot: '2027-01-08', outcome: 'bought', usd: 20 }]);
  });
  it('keeps another tab’s swap when this tab’s own one is mined under another hash', () => {
    const mine = { ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-01-01', at: 9, outcome: 'pending' as const, usd: 25, hash: HASH };
    const theirs = HASH.replace('a', 'b');
    failing('setItem');
    saveStore([rule], [mine]);
    saved.setItem('afterbook-rule-runs', JSON.stringify([{ ...mine, usd: 20, hash: theirs }]));
    failing(null);
    retrySave();
    const done = finishRun(readStore().runs[0], { ...mine, outcome: 'bought', hash: HASH.replace('a', 'c') });
    expect(done).toMatchObject({ outcome: 'pending', usd: 45, hash: theirs });
  });
  it('says damaged also without room, and leaves out a run of a day that does not exist', () => {
    saved.setItem('afterbook-rule-runs', JSON.stringify([{ ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-13-01', at: 9, outcome: 'bought', usd: 25, hash: HASH }]));
    expect(readStore()).toMatchObject({ rules: [{ id: 'rule_1' }], runs: [] });
    expect(storeProblem()).toBeNull();
    saved.setItem('afterbook-rule-runs', '[{"ruleId":');
    failing('setItem');
    expect(storeProblem()).toBe('damaged');
    expect(startOver()).toBe(true);
    expect(storeProblem()).toBe('blocked');
  });
  it('forgets the request of a swap that failed while it could not be saved', async () => {
    const over = noteAsked(asked);
    failing('setItem');
    saveStore([rule], [{ ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-01-01', at: 9, outcome: 'pending', usd: 25, hash: HASH }]);
    over();
    saveStore([rule], []); // it reverted
    failing(null);
    retrySave();
    await reload();
    holdAsked();
    expect(readStore().runs).toEqual([]);
  });
  it('shows the rules when only the past buys are damaged, and starts over without room for a copy', () => {
    localStorage.setItem('afterbook-rule-runs', '[{"ruleId":');
    expect(readStore()).toMatchObject({ rules: [{ id: 'rule_1' }], runs: [] });
    vi.stubGlobal('localStorage', { ...saved, setItem: (k: string, v: string) => {
      if (k.endsWith('-damaged')) throw new Error('full');
      saved.setItem(k, v);
    } });
    expect(startOver()).toBe(true);
    expect(storeProblem()).toBeNull();
    expect(readStore().rules).toHaveLength(1);
    // Rules that only can't be read are not damaged.
    failing('getItem');
    expect(startOver()).toBe(false);
    failing(null);
    expect(readStore().rules).toHaveLength(1);
  });
  it('never loses an old request that gets too old in the middle of a look', () => {
    const at = 1_000_000;
    localStorage.setItem('afterbook-open-requests', JSON.stringify([{ id: 1, account: '0x1', at, run: { ruleId: 'rule_1', slot: '2027-01-01', usd: 25 } }]));
    let now = at + 25 * 60_000 - 1;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now++);
    try {
      holdAsked();
      expect(readStore().runs.length + JSON.parse(localStorage.getItem('afterbook-open-requests') ?? '[]').length).toBe(1);
      holdAsked();
      expect(readStore().runs).toMatchObject([{ outcome: 'pending', usd: 25 }]);
    } finally {
      clock.mockRestore();
    }
  });
  it('holds an old request skipped while it could still be signed', () => {
    const MIN = 60_000;
    localStorage.setItem('afterbook-open-requests', JSON.stringify([{ id: 1, account: '0x1', at: 5, run: { ruleId: 'rule_1', slot: '2027-01-01', usd: 25 } }]));
    const skip = { ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-01-01', outcome: 'skipped' as const };
    saveStore([rule], [{ ...skip, at: 10 * MIN }]);
    holdAsked();
    expect(readStore().runs).toMatchObject([{ outcome: 'pending', usd: 25 }]);
  });
  it('saves an imported file whole or not at all, and offers no run while a sent one has no room', () => {
    const run = (ruleId: string) => ({ ruleId, symbol: 'NVDAc', slot: '2027-01-01', at: 9, outcome: 'bought' as const, usd: 25, hash: HASH });
    // Nearly full: a little still fits, the runs don't.
    vi.stubGlobal('localStorage', { ...saved, setItem: (k: string, v: string) => {
      if (k === 'afterbook-rule-runs') throw new Error('full');
      saved.setItem(k, v);
    } });
    expect(saveStore([rule, { ...rule, id: 'rule_2' }], [run('rule_2')], true)).toBe(false);
    expect(readStore()).toMatchObject({ rules: [{ id: 'rule_1' }], runs: [] });
    expect(readStore().rules).toHaveLength(1);
    expect(storeProblem()).toBeNull();
    saveStore([rule], [run('rule_1')]);
    expect(storeProblem()).toBe('blocked');
  });
  it.each(['getItem', 'setItem'] as const)('holds a run lost in a reload once %s works again', async (what) => {
    noteAsked(asked);
    await reload();
    failing(what);
    holdAsked();
    expect(storeProblem()).toBe('blocked');
    failing(null);
    holdAsked();
    expect(readStore().runs).toMatchObject([{ outcome: 'pending', usd: 25 }]);
  });
  it.each(['afterbook-rule-runs', 'afterbook-rules'])('takes broken text in %s for damaged, never for nothing bought, until the person starts over', (key) => {
    localStorage.setItem('afterbook-open-requests', JSON.stringify([{ id: 1, account: '0x1', at: 5, run: { ruleId: 'rule_1', slot: '2027-01-01', usd: 25 } }]));
    localStorage.setItem(key, '[{"ruleId":');
    holdAsked();
    expect(saveStore([rule], [])).toBe(false);
    expect(localStorage.getItem(key)).toBe('[{"ruleId":');
    expect(localStorage.getItem('afterbook-open-requests')).not.toBeNull();
    expect(storeProblem()).toBe('damaged');
    startOver();
    expect(storeProblem()).toBeNull();
    expect(localStorage.getItem(`${key}-damaged`)).toBe('[{"ruleId":');
    expect(readStore().rules).toHaveLength(key === 'afterbook-rules' ? 0 : 1);
  });
  it('holds a basket’s earlier try beside its planned total, and not its later stocks', () => {
    saveStore([rule], [{ ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-01-01', at: 50, outcome: 'pending', usd: 100, hash: HASH, hashes: [HASH], whole: true }]);
    const run = { ruleId: 'rule_1', slot: '2027-01-01', usd: 40 };
    localStorage.setItem('afterbook-open-requests', JSON.stringify([{ id: 1, account: '0x1', at: 40, run }, { id: 2, account: '0x1', at: 60, run }]));
    holdAsked();
    expect(readStore().runs).toMatchObject([{ usd: 140, outcome: 'pending' }]);
  });
  it('keeps one request’s note when another one ends, of the same run or another rule’s', async () => {
    noteAsked(asked); // expired in the wallet, so it can still be signed
    noteAsked({ ...asked, at: 6 })();
    noteAsked({ ...asked, ruleId: 'rule_2', at: 7 })();
    await reload();
    holdAsked();
    expect(readStore().runs).toMatchObject([{ ruleId: 'rule_1', outcome: 'pending', usd: 25 }]);
  });
  it('counts a cancelled request beside the buy made on a second try, and keeps the run when that one fails', async () => {
    const B = `0x${'ab'.repeat(32)}`;
    noteAsked(asked);
    saveStore([rule], [{ ...asked, outcome: 'pending', hash: B }]);
    await reload();
    holdAsked();
    const [run] = readStore().runs;
    expect(run).toMatchObject({ outcome: 'pending', usd: 50, hash: B }); // the one with a hash is followed first
    expect(spentUsd('rule_1', [run])).toBe(50);
    const failed = runWithout(run, B)!;
    expect(failed).toMatchObject({ outcome: 'pending', usd: 25 });
    expect(ruleState(rule, [failed], '2027-01-01').kind).not.toBe('due');
    const bought = runWith(run, B);
    expect(bought).toMatchObject({ outcome: 'pending', usd: 50 });
    expect(runWithout(bought, undefined)).toMatchObject({ outcome: 'bought', usd: 25, hash: B });
  });
  it('counts a basket’s later stock once: in the planned total while the run’s end is unknown, on its own after it stopped', async () => {
    const A = `0x${'ab'.repeat(32)}`;
    const whole = { ...asked, outcome: 'pending' as const, usd: 100, hash: A, hashes: [A], whole: true as const };
    noteAsked({ ...asked, usd: 50, later: true });
    saveStore([rule], [whole]);
    await reload();
    holdAsked();
    expect(readStore().runs).toEqual([whole]);
    noteAsked({ ...asked, usd: 50, later: true });
    saveStore([rule], [finishRun(whole, { ...asked, outcome: 'bought', usd: 50, hash: A, hashes: [A] })]);
    await reload();
    holdAsked();
    const [run] = readStore().runs;
    expect(run).toMatchObject({ outcome: 'pending', usd: 100 });
    expect(runWithout(run, undefined)).toMatchObject({ outcome: 'bought', usd: 50, hash: A });
  });
  it('keeps two requests without a hash apart, and each answer is about one', async () => {
    noteAsked(asked);
    noteAsked({ ...asked, at: 6 });
    await reload();
    holdAsked();
    holdAsked();
    const [run] = readStore().runs;
    expect(run).toMatchObject({ outcome: 'pending', usd: 50 });
    const one = runWith(run, undefined);
    expect(one).toMatchObject({ outcome: 'pending', usd: 50 });
    expect(runWithout(one, undefined)).toMatchObject({ outcome: 'bought', usd: 25 });
    expect(runWithout(runWithout(run, undefined)!, undefined)).toBeNull();
  });
  it('holds nothing when the person only went to another page and back: the run still says itself how it ends', () => {
    noteAsked(asked);
    holdAsked();
    expect(readStore().runs).toEqual([]);
    const sent = addNewSwap(readStore().runs[0], { ...asked, outcome: 'pending', hash: `0x${'ab'.repeat(32)}` });
    expect(sent.usd).toBe(25);
  });
});
