import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addNewSwap, ruleState, runWithout, type Rule } from '../lib/agent/rules';

let { forgetAsked, holdAsked, noteAsked, readStore, writeStore } = await import('../lib/agent/ruleStore');
/** The page loads again: storage stays, memory doesn't. */
const reload = async () => {
  vi.resetModules();
  ({ forgetAsked, holdAsked, noteAsked, readStore, writeStore } = await import('../lib/agent/ruleStore'));
};

const storage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const rule: Rule = { id: 'rule_1', symbol: 'NVDAc', usd: 25, cadence: { kind: 'weekly', weekday: 5 }, capUsd: null, maxPremiumBp: 100, maxCostBp: 50, earningsDays: 0, paused: false, startKey: '2027-01-01', createdAt: 1 };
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
  it('keeps one request’s note when another one ends, of the same run or another rule’s', async () => {
    noteAsked(asked); // expired in the wallet, so it can still be signed
    noteAsked({ ...asked, at: 6 })();
    noteAsked({ ...asked, ruleId: 'rule_2', at: 7 })();
    await reload();
    holdAsked();
    expect(readStore().runs).toMatchObject([{ ruleId: 'rule_1', outcome: 'pending', usd: 25 }]);
  });
  it('holds nothing when the person only went to another page and back: the run still says itself how it ends', () => {
    noteAsked(asked);
    holdAsked();
    expect(readStore().runs).toEqual([]);
    const sent = addNewSwap(readStore().runs[0], { ...asked, outcome: 'pending', hash: `0x${'ab'.repeat(32)}` });
    expect(sent.usd).toBe(25);
  });
});
