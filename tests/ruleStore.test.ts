import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readStore, recordLateRun, writeStore } from '../lib/agent/ruleStore';
import type { Rule, RuleRun } from '../lib/agent/rules';

const H = (c: string) => `0x${c.repeat(64)}`;
const slot = '2026-12-30';
const rule: Rule = { id: 'rule_1', symbol: 'NVDAc', usd: 100, cadence: { kind: 'weekly', weekday: 3 }, capUsd: null, maxPremiumBp: 100, maxCostBp: 100, earningsDays: 0, paused: false, startKey: '2026-12-01', createdAt: 1 };
const basket: Rule = { ...rule, id: 'rule_2', symbol: 'basket', kind: 'rebalance', targets: [{ symbol: 'NVDAc', weightPct: 50 }, { symbol: 'METAc', weightPct: 50 }] };
const run: RuleRun = { ruleId: 'rule_1', symbol: 'NVDAc', slot, at: 1, outcome: 'pending', usd: 100, hash: H('a') };

describe('a rule\u2019s buy signed after the page was reloaded', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
    vi.stubGlobal('window', new EventTarget());
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is held for its run and counted once', () => {
    writeStore([rule], []);
    recordLateRun({ ruleId: 'rule_1', slot, usd: 100 }, null, 2);
    recordLateRun({ ruleId: 'rule_1', slot, usd: 100 }, H('b'), 3);
    expect(readStore().runs).toMatchObject([{ outcome: 'pending', usd: 100, hash: H('b') }]);
    recordLateRun({ ruleId: 'rule_1', slot, usd: 100 }, H('b'), 4);
    expect(readStore().runs).toHaveLength(1);
    expect(readStore().runs[0].usd).toBe(100);
  });
  it('joins another buy of the same run', () => {
    writeStore([rule], [run]);
    recordLateRun({ ruleId: 'rule_1', slot, usd: 100 }, H('b'), 2);
    expect(readStore().runs).toMatchObject([{ outcome: 'pending', usd: 200 }]);
  });
  it('is in a basket run\u2019s amount already', () => {
    writeStore([basket], [{ ...run, ruleId: 'rule_2', hashes: [H('a')], whole: true }]);
    recordLateRun({ ruleId: 'rule_2', slot, usd: 50 }, H('b'), 2);
    expect(readStore().runs).toMatchObject([{ usd: 100, hash: H('a') }]);
  });
  it('is added to a basket run that had stopped part way, whose amount is what it really paid', () => {
    writeStore([basket], [{ ...run, ruleId: 'rule_2', outcome: 'bought', usd: 50, hashes: [H('a')], note: 'Stopped part way: META not bought this run.' }]);
    recordLateRun({ ruleId: 'rule_2', slot, usd: 50 }, H('b'), 2);
    expect(readStore().runs).toMatchObject([{ outcome: 'pending', usd: 100, hash: H('b'), note: 'stopped part way; one more swap was signed later' }]);
  });
  it('changes nothing for a rule that is gone', () => {
    writeStore([], []);
    recordLateRun({ ruleId: 'rule_1', slot, usd: 100 }, H('b'), 2);
    expect(readStore().runs).toEqual([]);
  });
});
