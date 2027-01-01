import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addNewSwap, finishRun, ruleState, runWith, runWithout, spentUsd, type Rule } from '../lib/agent/rules';

let { forgetAsked, holdAsked, noteAsked, openInOldTab, readStore, writeStore } = await import('../lib/agent/ruleStore');
/** The page loads again: storage stays, memory doesn't. */
const reload = async () => {
  vi.resetModules();
  ({ forgetAsked, holdAsked, noteAsked, openInOldTab, readStore, writeStore } = await import('../lib/agent/ruleStore'));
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
  writeStore([rule], []);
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
    writeStore([rule], [{ ruleId: 'rule_1', symbol: 'NVDAc', slot: '2026-12-25', at: 1, outcome: 'skipped' }]);
    localStorage.setItem('afterbook-open-requests', JSON.stringify(list));
    holdAsked();
    holdAsked();
    const { runs } = readStore();
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({ slot: '2027-01-01', outcome: 'pending', usd: 25 });
    expect(runs[1].outcome).toBe('skipped');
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
    expect([...openInOldTab()]).toEqual(['rule_1|2027-01-01']);
    broken({ removeItem: fail });
    holdAsked();
    broken({ setItem: (k, v) => (k === 'afterbook-rule-runs' ? fail() : real.setItem(k, v)) });
    expect(holdAsked()).toBe(false);
    expect([...openInOldTab()]).toEqual(['rule_1|2027-01-01']); // not held, so not offered either
    vi.stubGlobal('localStorage', real);
    expect(readStore()).toMatchObject({ rules: [{ id: 'rule_1' }], runs: [] });
    expect(real.getItem('afterbook-open-requests')).toBe(list);
    expect(holdAsked()).toBe(true);
    expect(openInOldTab().size).toBe(0);
    expect(holdAsked()).toBe(false);
    expect(readStore().runs).toHaveLength(1);
  });
  it('holds a basket’s earlier try beside its planned total, and not its later stocks', () => {
    writeStore([rule], [{ ruleId: 'rule_1', symbol: 'NVDAc', slot: '2027-01-01', at: 50, outcome: 'pending', usd: 100, hash: HASH, hashes: [HASH], whole: true }]);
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
    writeStore([rule], [{ ...asked, outcome: 'pending', hash: B }]);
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
    writeStore([rule], [whole]);
    await reload();
    holdAsked();
    expect(readStore().runs).toEqual([whole]);
    noteAsked({ ...asked, usd: 50, later: true });
    writeStore([rule], [finishRun(whole, { ...asked, outcome: 'bought', usd: 50, hash: A, hashes: [A] })]);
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
