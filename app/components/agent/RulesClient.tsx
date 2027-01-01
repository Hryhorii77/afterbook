'use client';

// Personal stock rules (/rules, owner 2026-11-11). A rule is "buy $X of a stock on a schedule, within my
// limits". When a run is due, the person checks it: /api/agent/rule-check runs the trade plan's own code
// for that one stock (lib/agent/plan.ts), and a run that passes opens the normal swap panel with its amount,
// behind the same region and eligibility checks as everywhere else. Nothing buys on its own and nothing
// is sent without the person's signature. Rules and history live in this browser only (owner choice),
// with an export/import file for moving or backing them up.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { TransactionNotFoundError, TransactionReceiptNotFoundError, erc20Abi, type Hex } from 'viem';
import { useAccount, usePublicClient } from 'wagmi';
import { userOpOutcome } from '@/lib/wallet/userOps';
import { base } from 'wagmi/chains';
import type { TapeResult } from '@/lib/market/tape';
import type { GeoInfo } from '@/lib/server/geo';
import type { PlanLeg } from '@/lib/agent/plan';
import { GapFigure } from './PlanLegCard';
import {
  RULE_LIMITS,
  WEEKDAYS,
  cadenceText,
  addLateSwap,
  addNewSwap,
  cleanRuns,
  finishRun,
  MARKED_NOTE,
  runWith,
  runWithout,
  unknownBuys,
  waitsFor,
  dayText,
  isRebalance,
  ruleLabel,
  runSymbol,
  REBALANCE_SYMBOL,
  exportFile,
  importFile,
  localDayKey,
  ruleState,
  runBudget,
  spentUsd,
  type Cadence,
  type Rule,
  type RuleRun,
} from '@/lib/agent/rules';
import { forgetAsked, holdAsked, noteAsked, known, openInOldTab, liveIds, readStore, retrySave, RULES_KEY, RUNS_KEY, saveStore, startOver, storeProblem } from '@/lib/agent/ruleStore';
import { getStock } from '@/lib/stocks/tokens';
import { TAPE_MAIN_DEPTH_USD } from '@/lib/market/liquidity';
import { costFigure, formatNextOpen, usd } from '@/lib/format';
import { cleanAmountInput, cleanPercentInput } from '@/lib/agent/formFields';
import { REBALANCE_LIMITS, isTargets, type Target } from '@/lib/agent/rebalance';
import type { RebalancePlan } from '@/lib/agent/rebalancePlan';
import { WalletConnectButton } from '../layout/WalletConnectButton';
import { RebalanceRun, type RebalanceCheck } from './RebalanceRun';
import { SwapPanel } from '../swap/SwapPanel';
import { AUTO_PICK_HOLD } from '@/lib/agent/limits';
import { SymbolTile } from '../ui/SymbolTile';
import { EligibilityText } from '../ui/EligibilityText';

// A pending smart-account buy whose receipt holds no operation for the connected wallet: it can only be
// settled with the wallet that made it connected (it still counts toward the cap meanwhile).
const UNSETTLED_NOTE = 'connect the wallet that made this buy to settle it';


/** A pending buy whose transaction isn't found this long after it was sent can be marked as not gone
 *  through by hand (a dropped transaction); before that, or once found, only the receipt decides. */
const PENDING_GIVE_UP_MS = 30 * 60_000;

const OLD_TAB_TEXT = 'Your wallet may still have this run’s buy open from another tab, so it isn’t asked again here. If you just approved USDC for it, that approval stays until it is used or revoked in Portfolio.';
const CANT_SAVE_TEXT = 'This browser can’t save this run right now, so it can’t be bought here: it would be due again and could be bought twice. If you just approved USDC for it, that approval stays until it is used or revoked in Portfolio.';

const newId = () => `r${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

const EARNINGS_OPTIONS = [
  { days: 0, label: 'Ignore earnings' },
  { days: 2, label: 'Pause within 2 days' },
  { days: 7, label: 'Pause within 7 days' },
];

const VERDICT_LABEL: Record<PlanLeg['verdict'], string> = { buy: 'Passes your limits', wait: 'Wait', skip: 'Skip' };

interface Check {
  ruleId: string;
  slot: string;
  leg: PlanLeg;
  session: { state: string; label: string; nextOpenIso: string };
  checkedAt: number;
  /** What the run may spend (the run's amount, cut to what's left of the cap): the swap refuses more. */
  budgetUsd: number;
}

/** A passed check opens the swap for this long; after it, or on a new day, or once the rule is paused,
 *  the page asks for a fresh check (the gap can move past the limit in the meantime). */
const CHECK_FRESH_MS = 15 * 60_000;

export function RulesClient({ initialTape, geo }: { initialTape: TapeResult; geo: GeoInfo }) {
  const rows = useMemo(
    () => [...initialTape.rows].filter((r) => (r.depthUsd ?? 0) >= TAPE_MAIN_DEPTH_USD).sort((a, b) => (b.depthUsd ?? 0) - (a.depthUsd ?? 0)),
    [initialTape.rows],
  );

  const [loaded, setLoaded] = useState(false);
  const [rules, setRules] = useState<Rule[]>([]);
  const [runs, setRuns] = useState<RuleRun[]>([]);
  const [today, setToday] = useState('');
  const [now, setNow] = useState(0);
  /** Runs a tab from before PR #365 may still be buying: not offered here until that is over. */
  const [oldTab, setOldTab] = useState<ReadonlySet<string>>(new Set());
  /** The browser can't keep what this page writes: no run is offered then. */
  const [problem, setProblem] = useState<ReturnType<typeof storeProblem>>(null);
  const rereadRef = useRef(() => {});
  const [startFailed, setStartFailed] = useState(false);

  // The form
  // Defaults skip new listings held out of automatic picks (AUTO_PICK_HOLD); the dropdowns still list every stock.
  const pickable = useMemo(() => {
    const p = rows.filter((r) => !AUTO_PICK_HOLD[r.symbol]);
    return p.length ? p : rows;
  }, [rows]);
  const [symbol, setSymbol] = useState(pickable[0]?.symbol ?? '');
  const [amount, setAmount] = useState('50');
  const [kind, setKind] = useState<Cadence['kind']>('weekly');
  const [weekday, setWeekday] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [cap, setCap] = useState('');
  const [premiumPct, setPremiumPct] = useState('0.5');
  const [costPct, setCostPct] = useState('0.3');
  const [earningsDays, setEarningsDays] = useState(2);
  const [formError, setFormErrorText] = useState<string | null>(null);
  // Bumped on each failed save, so the alert is a new element and a screen reader reads a repeated error.
  const [errorSeq, setErrorSeq] = useState(0);
  /** A message for the form, with focus moved to the field it is about (`rules-<field>` names). */
  const setFormError = (msg: string | null, field?: string) => {
    setFormErrorText(msg);
    if (!msg) return;
    setErrorSeq((n) => n + 1);
    if (field) (document.querySelector(`[name="rules-${field}"]`) as HTMLInputElement | null)?.focus();
  };
  // A rebalance rule: 2-4 stocks with whole-percent targets (lib/agent/rebalance.ts).
  const [ruleKind, setRuleKind] = useState<'one' | 'rebalance'>('one');
  const [targetRows, setTargetRows] = useState<{ symbol: string; pct: string }[]>(() => [
    { symbol: pickable[0]?.symbol ?? '', pct: '50' },
    { symbol: pickable[1]?.symbol ?? '', pct: '50' },
  ]);

  // A due run being checked or bought
  const [checking, setChecking] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [rbCheck, setRbCheck] = useState<RebalanceCheck | null>(null);
  const { address: account } = useAccount();
  const [checkError, setCheckError] = useState<string | null>(null);
  const [eligible, setEligible] = useState(false);
  const [justBought, setJustBought] = useState<{ symbol: string; usd: number; hash: Hex; note?: string } | null>(null);
  /** `ruleId|slot` of the rebalance run this tab is buying right now: its basket buy stays on screen until
   *  the run ends, although the run is pending from the first swap (unmounting it would stop the rest). */
  const [rbActive, setRbActive] = useState<string | null>(null);
  // The same, for the chain-settling effect below: a run this tab is buying is settled by its own basket
  // buy when it ends (every hash, what was paid), not from its first swap's receipt mid-run.
  const rbActiveRef = useRef<string | null>(null);
  useEffect(() => {
    rbActiveRef.current = rbActive;
  }, [rbActive]);
  /** A single-stock run's swap panel is preparing, approving or sending: nothing on the page may replace it until it ends. */
  const [swapBusy, setSwapBusy] = useState(false);
  const runBusy = rbActive !== null || swapBusy;
  const [revertNote, setRevertNote] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const checkRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // What is saved now (another tab may have bought a run this tab shows), after anything still to be saved or held.
    const reread = () => {
      retrySave();
      holdAsked();
      const next = readStore();
      setRules(next.rules);
      setRuns(next.runs);
      setOldTab(openInOldTab());
      setProblem(storeProblem());
    };
    rereadRef.current = reread;
    reread();
    setToday(localDayKey());
    setNow(Date.now());
    setLoaded(true);
    const onStorage = (e: StorageEvent) => {
      if (e.key === RULES_KEY || e.key === RUNS_KEY || e.key === null) reread();
    };
    window.addEventListener('storage', onStorage);
    // Keep "today" right across midnight, and a check's age, while the page stays open.
    const id = setInterval(() => {
      setToday(localDayKey());
      setNow(Date.now());
      reread();
    }, 30_000);
    return () => {
      clearInterval(id);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const save = useCallback((nextRules: Rule[], nextRuns: RuleRun[], imported = false) => {
    const ok = saveStore(nextRules, nextRuns, imported);
    const next = readStore();
    setRules(next.rules);
    setRuns(next.runs);
    setProblem(ok ? null : (storeProblem() ?? 'blocked'));
    return ok;
  }, []);

  const addRun = useCallback(
    (run: RuleRun, join?: (was: RuleRun | undefined, next: RuleRun) => RuleRun) => {
      // Read back first: another tab may have changed the store since this one loaded it.
      const s = readStore();
      if (join) run = join(s.runs.find((r) => r.ruleId === run.ruleId && r.slot === run.slot), run);
      const others = s.runs.filter((r) => !(r.ruleId === run.ruleId && r.slot === run.slot));
      return save(s.rules, cleanRuns([run, ...others], liveIds(s.rules)));
    },
    [save],
  );

  const states = useMemo(() => new Map(rules.map((r) => [r.id, today ? ruleState(r, runs, today) : null])), [rules, runs, today]);
  // Not while the past buys can't be read: one bought already would be listed.
  const due = problem === 'damaged' ? [] : rules.filter((r) => states.get(r.id)?.kind === 'due');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const s = readStore();
    if (s.rules.length >= RULE_LIMITS.maxRules) return setFormError(`You can keep up to ${RULE_LIMITS.maxRules} rules. Delete one first.`);
    const runUsd = Number(amount);
    if (amount.trim() === '' || !Number.isFinite(runUsd) || runUsd < RULE_LIMITS.minRunUsd || runUsd > RULE_LIMITS.maxRunUsd) {
      return setFormError(`Each run must be between ${usd(RULE_LIMITS.minRunUsd, 0)} and ${usd(RULE_LIMITS.maxRunUsd, 0)}.`, 'amount');
    }
    const capUsd = cap.trim() === '' ? null : Number(cap);
    if (capUsd !== null && (!Number.isFinite(capUsd) || capUsd < runUsd || capUsd > RULE_LIMITS.maxCapUsd)) {
      return setFormError(`The total cap must be at least one run (${usd(runUsd, 0)}) and at most ${usd(RULE_LIMITS.maxCapUsd, 0)}, or empty for no cap.`, 'cap');
    }
    const maxPremiumBp = Math.round(Number(premiumPct) * 100);
    if (!Number.isFinite(maxPremiumBp) || premiumPct.trim() === '' || maxPremiumBp < 0 || maxPremiumBp > RULE_LIMITS.maxPremiumBp) {
      return setFormError(`The most over the real stock must be between 0% and ${RULE_LIMITS.maxPremiumBp / 100}%.`, 'premium');
    }
    const maxCostBp = Math.round(Number(costPct) * 100);
    if (!Number.isFinite(maxCostBp) || maxCostBp < 1 || maxCostBp > RULE_LIMITS.maxCostBp) {
      return setFormError(`The most to trade must be between 0.01% and ${RULE_LIMITS.maxCostBp / 100}%.`, 'cost');
    }
    let targets: Target[] | undefined;
    if (ruleKind === 'rebalance') {
      const seen = new Set<string>();
      for (let i = 0; i < targetRows.length; i++) {
        const t = targetRows[i];
        if (!known(t.symbol)) return setFormError(`Pick stock ${i + 1}.`, `stock-${i}`);
        if (seen.has(t.symbol)) return setFormError(`${t.symbol} is in the basket twice; pick a different stock.`, `stock-${i}`);
        seen.add(t.symbol);
        const w = Number(t.pct);
        if (!/^\d+$/.test(t.pct.trim()) || !Number.isInteger(w) || w < 1 || w > 99) {
          return setFormError(`Each target is a whole percent from 1 to 99 (stock ${i + 1}).`, `weight-${i}`);
        }
      }
      targets = targetRows.map((t) => ({ symbol: t.symbol, weightPct: Number(t.pct) }));
      const sum = targets.reduce((a, t) => a + t.weightPct, 0);
      if (sum !== 100) return setFormError(`The targets add up to ${sum}%; make them add up to 100%.`, 'weight-0');
      if (!isTargets(targets, known)) return setFormError('Check the basket’s stocks and targets.', 'stock-0');
    } else if (!known(symbol)) {
      return setFormError('Pick a stock.', 'stock');
    }
    const cadence: Cadence = kind === 'monthly' ? { kind, day: monthDay } : { kind, weekday };
    const rule: Rule = {
      id: newId(),
      symbol: targets ? REBALANCE_SYMBOL : symbol,
      ...(targets ? { kind: 'rebalance' as const, targets } : {}),
      usd: Math.floor(runUsd * 100) / 100,
      cadence,
      capUsd,
      maxPremiumBp,
      maxCostBp,
      earningsDays,
      paused: false,
      startKey: localDayKey(),
      createdAt: Date.now(),
    };
    if (!save([...s.rules, rule], s.runs)) setFormError('This browser didn’t save the rule, so it wasn’t added.');
  };

  const runCheck = async (rule: Rule) => {
    if (isRebalance(rule)) return runRebalanceCheck(rule);
    const state = ruleState(rule, runs, today);
    if (state.kind !== 'due' || openInOldTab().has(`${rule.id}|${state.slot}`)) return setOldTab(openInOldTab());
    setChecking(rule.id);
    setCheck(null);
    setRbCheck(null);
    setJustBought(null);
    setRevertNote(null);
    setCheckError(null);
    try {
      const res = await fetch('/api/agent/rule-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ symbol: rule.symbol, usd: state.usd, maxPremiumBp: rule.maxPremiumBp, maxCostBp: rule.maxCostBp, earningsDays: rule.earningsDays }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.leg) {
        setCheckError(body?.error ? `Couldn’t check the run: ${body.error}.` : 'Couldn’t check the run just now. Try again in a moment.');
        return;
      }
      const checkedAt = Date.now();
      setNow(checkedAt);
      setCheck({ ruleId: rule.id, slot: state.slot, leg: body.leg, session: body.session, checkedAt, budgetUsd: state.usd });
      requestAnimationFrame(() => checkRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch {
      setCheckError('Couldn’t check the run just now. Try again in a moment.');
    } finally {
      setChecking(null);
    }
  };

  // A rebalance run: read what the connected wallet holds of the rule's stocks, all at one Base block, then
  // let the server price them and run the plan's checks. Only the balances go to the server, never the
  // address or the rule.
  const runRebalanceCheck = async (rule: Rule) => {
    const state = ruleState(rule, runs, today);
    if (state.kind !== 'due' || !rule.targets || openInOldTab().has(`${rule.id}|${state.slot}`)) return setOldTab(openInOldTab());
    setCheck(null);
    setRbCheck(null);
    setJustBought(null);
    setRevertNote(null);
    setCheckError(null);
    if (!account) return setCheckError('Connect your wallet first: the run reads what it holds of these stocks.');
    if (!publicClient) return setCheckError('Base isn’t reachable right now. Try again in a moment.');
    setChecking(rule.id);
    try {
      const blockNumber = await publicClient.getBlockNumber();
      const held = await publicClient.multicall({
        contracts: rule.targets.map((t) => ({ address: getStock(t.symbol)!.tokenAddress, abi: erc20Abi, functionName: 'balanceOf' as const, args: [account] as const })),
        blockNumber,
        allowFailure: false,
      });
      const readAtMs = Date.now();
      const balances = Object.fromEntries(rule.targets.map((t, i) => [t.symbol, (held[i] as bigint).toString()]));
      const res = await fetch('/api/agent/rebalance-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targets: rule.targets, usd: state.usd, maxPremiumBp: rule.maxPremiumBp, maxCostBp: rule.maxCostBp, earningsDays: rule.earningsDays, balances }),
      });
      const body = (await res.json().catch(() => null)) as { plan?: RebalancePlan; session?: Check['session']; checkedAt?: number; error?: string } | null;
      if (!res.ok || !body?.plan || !body.session) {
        setCheckError(body?.error ? `Couldn’t check the run: ${body.error}.` : 'Couldn’t check the run just now. Try again in a moment.');
        return;
      }
      const checkedAt = Date.now();
      setNow(checkedAt);
      setRbCheck({ ruleId: rule.id, slot: state.slot, plan: body.plan, session: body.session, checkedAt, readAtMs, blockNumber: blockNumber.toString(), address: account, budgetUsd: state.usd });
      requestAnimationFrame(() => checkRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch {
      setCheckError('Couldn’t read your holdings or check the run just now. Try again in a moment.');
    } finally {
      setChecking(null);
    }
  };

  const shownRb = useRef(rbCheck);
  shownRb.current = rbCheck;
  // A rebalance run's bookkeeping (the basket buy's callbacks): pending at the first signed swap, then
  // bought with what was paid, or due again if that first swap reverted or was cancelled.
  const rbSent = (rule: Rule, slot: string) => (totalUsd: number, hash: Hex) => {
    rbActiveRef.current = `${rule.id}|${slot}`; // before the pending run is saved, so the settling effect skips it
    setRbActive(`${rule.id}|${slot}`);
    addRun({ ruleId: rule.id, symbol: runSymbol(rule), slot, at: Date.now(), outcome: 'pending', usd: Math.round(totalUsd * 100) / 100, hash, hashes: [hash], whole: true }, addNewSwap);
  };
  const rbDone = (rule: Rule, slot: string) => (r: { paidUsd: number; hashes: Hex[]; notBought: string[]; late?: { hash: Hex | null; usd: number } }) => {
    const paid = Math.round(r.paidUsd * 100) / 100;
    addRun({
      ruleId: rule.id,
      symbol: runSymbol(rule),
      slot,
      at: Date.now(),
      // Signed late: held until the chain, or with no transaction known the person, says what became of it.
      outcome: r.late ? 'pending' : 'bought',
      usd: r.late ? r.late.usd : paid,
      ...(r.late ? (r.late.hash ? { hash: r.late.hash } : {}) : { hash: r.hashes[0], hashes: r.hashes }),
      ...(r.notBought.length ? { note: `Stopped part way: ${r.notBought.map((x) => x.replace(/c$/, '')).join(', ')} not bought this run.` } : {}),
    }, r.late ? addLateSwap : finishRun);
    // A late signature can end a run while another one, or a single stock's swap, is on screen: that one stays.
    const key = `${rule.id}|${slot}`;
    const shown = shownRb.current;
    if (!shown || `${shown.ruleId}|${shown.slot}` !== key || (rbActiveRef.current && rbActiveRef.current !== key)) return;
    // A newer try of this very run is still buying: it goes on, and its own end joins what was just saved.
    if (r.late && rbActiveRef.current === key) return;
    // The run is over: the basket buy leaves the screen, so it can't be reviewed a second time.
    rbActiveRef.current = null;
    setRbActive(null);
    setRbCheck(null);
    setEligible(false);
    if (!r.late) setJustBought({
      symbol: runSymbol(rule),
      usd: paid,
      hash: r.hashes[0],
      ...(r.notBought.length ? { note: `${r.notBought.map((x) => x.replace(/c$/, '')).join(', ')} wasn’t bought; the next run tops up again.` } : {}),
    });
  };
  // The run is active from the moment its basket buy is busy (preparing the review, the approval, the
  // first wallet prompt), not only from the first signed swap: until it ends nothing on the page may
  // unmount the panel (untick, skip, pause, delete, another check), which would leave its run going
  // with no screen and let a fresh panel offer a second buy (real-money review, 2026-11-14).
  const rbBusy = (rule: Rule, slot: string) => (busy: boolean) => {
    const key = `${rule.id}|${slot}`;
    if (busy && rbActiveRef.current !== key) {
      rbActiveRef.current = key;
      setRbActive(key);
    } else if (!busy && rbActiveRef.current === key) {
      rbActiveRef.current = null;
      setRbActive(null);
    }
  };

  const rbNothing = (rule: Rule, slot: string) => (hash: Hex) => {
    rbActiveRef.current = null;
    setRbActive(null);
    const now = notSentIn(rule.id, slot, hash);
    setRbCheck(null);
    setEligible(false);
    setRevertNote(`The first swap of the ${runSymbol(rule)} run reverted onchain or was cancelled in your wallet. ${now}`);
  };

  const skip = (rule: Rule, slot: string) => {
    // Its buy can still be signed: a skip now would leave that buy out of the history and the cap.
    const open = openInOldTab();
    if (open.has(`${rule.id}|${slot}`)) return setOldTab(open);
    const decided = check?.ruleId === rule.id && check.leg.verdict !== 'buy' ? (check.leg.decidedBy ?? check.leg.reasons[0]) : undefined;
    const rbDecided = rbCheck?.ruleId === rule.id && !rbCheck.plan.picks ? rbCheck.plan.shortfall : null;
    const why = decided ?? rbDecided;
    forgetAsked(rule.id, slot);
    addRun({ ruleId: rule.id, symbol: runSymbol(rule), slot, at: Date.now(), outcome: 'skipped', reason: why ? `Skipped: ${why}`.slice(0, 400) : 'You skipped it.' });
    if (check?.ruleId === rule.id) setCheck(null);
    if (rbCheck?.ruleId === rule.id) setRbCheck(null);
  };

  // Closes the check on screen only if it is still this run's: another run may be being bought by the time this one is mined.
  const shownCheck = useRef(check);
  shownCheck.current = check;
  const closeCheck = (rule: Rule, slot: string) => {
    if (shownCheck.current?.ruleId !== rule.id || shownCheck.current.slot !== slot) return;
    setCheck(null);
    setEligible(false);
  };

  // One buy per run. The run is saved as pending the moment the wallet sends the swap (a closed tab then
  // can't make it look due again), becomes bought once mined, and the check closes so it can't be bought
  // twice; a mined revert puts the run back to due.
  // Right before the wallet is asked: the run must be able to be written down, and a tab from before PR #365 may have
  // asked for this very run since the check.
  const asked = (rule: Rule, slot: string) => (paid: number, later = false) => {
    const stop = later ? null : storeProblem() ? CANT_SAVE_TEXT : openInOldTab().has(`${rule.id}|${slot}`) ? OLD_TAB_TEXT : null;
    if (stop) throw new Error(`No swap was sent. ${stop}`);
    return noteAsked({ ruleId: rule.id, symbol: runSymbol(rule), slot, at: Date.now(), usd: Math.round(paid * 100) / 100, ...(later ? { later: true as const } : {}) });
  };
  const sent = (rule: Rule, slot: string) => (paid: number, hash: Hex | null, late?: boolean) => {
    addRun({ ruleId: rule.id, symbol: rule.symbol, slot, at: Date.now(), outcome: 'pending', usd: Math.round(paid * 100) / 100, ...(hash ? { hash } : {}) }, late ? addLateSwap : addNewSwap);
  };
  const bought = (rule: Rule, slot: string) => (paid: number, hash: Hex) => {
    addRun({ ruleId: rule.id, symbol: rule.symbol, slot, at: Date.now(), outcome: 'bought', usd: Math.round(paid * 100) / 100, hash }, finishRun);
    closeCheck(rule, slot);
    setJustBought({ symbol: rule.symbol, usd: Math.round(paid * 100) / 100, hash });
  };
  const dropRun = useCallback(
    (ruleId: string, slot: string) => {
      const s = readStore();
      save(s.rules, s.runs.filter((r) => !(r.ruleId === ruleId && r.slot === slot)));
    },
    [save],
  );
  /** One of the run's swaps is known not to have gone through. */
  const notSent = useCallback(
    (run: RuleRun, hash: string | undefined) => {
      const kept = runWithout(run, hash);
      if (kept) addRun(kept);
      else dropRun(run.ruleId, run.slot);
    },
    [addRun, dropRun],
  );
  /** The person's answer about one buy. The buttons then stay in place for the next one, so a double tap must not answer for both. */
  const answeredAt = useRef(0);
  const answer = (fn: () => void) => {
    if (Date.now() - answeredAt.current < 1_000) return;
    answeredAt.current = Date.now();
    fn();
  };
  /** Only while the run still waits for that very swap; says what became of the run. */
  const notSentIn = (ruleId: string, slot: string, hash: Hex) => {
    const mine = () => readStore().runs.find((r) => r.ruleId === ruleId && r.slot === slot);
    const run = mine();
    if (run && waitsFor(run, hash)) notSent(run, hash);
    // The browser refused to save that: tried again with the next look at the chain.
    if (waitsFor(mine(), hash)) return 'This browser couldn’t save that, so the run still shows as waiting for now.';
    return mine() ? 'An earlier swap you signed late counts as this run’s buy.' : 'Nothing was bought. The run is due again; check it again to retry.';
  };
  const reverted = (rule: Rule, slot: string) => (hash: Hex) => {
    const now = notSentIn(rule.id, slot, hash);
    closeCheck(rule, slot);
    setRevertNote(`The ${rule.symbol} buy reverted onchain or was cancelled in your wallet. ${now}`);
  };

  // Settle pending buys from the chain:
  // - a receipt: mined → bought; mined and reverted → the run is due again;
  // - no receipt, but the node knows the transaction: remember its sender and nonce;
  // - otherwise it stays pending, counted toward the cap, and any RPC error leaves it so. A hash the node
  //   doesn't know, or whose nonce another transaction used (a replacement: a sped-up buy lands under a
  //   new hash), can be marked as not gone through by hand 30 minutes on, after checking the wallet.
  const publicClient = usePublicClient({ chainId: base.id });
  const [unknownToNode, setUnknownToNode] = useState<Set<string>>(new Set());
  const pendingKey = runs.filter((r) => r.outcome === 'pending').map((r) => r.hash).join(',');
  useEffect(() => {
    if (!publicClient || !pendingKey) return;
    let alive = true;
    void (async () => {
      const unknown = new Set<string>();
      // Write only if the stored run is still this pending hash: the tab's own `bought` (or another tab)
      // may have settled it while these reads were in flight. The stored copy is the one written on: a swap signed late may have
      // joined it meanwhile.
      const stillPending = (run: RuleRun) =>
        readStore().runs.find((r) => r.ruleId === run.ruleId && r.slot === run.slot && r.outcome === 'pending' && r.hash === run.hash);
      for (let run of readStore().runs.filter((r) => r.outcome === 'pending' && r.hash)) {
        if (rbActiveRef.current === `${run.ruleId}|${run.slot}`) continue;
        const hash = run.hash as Hex;
        try {
          const receipt = await publicClient.getTransactionReceipt({ hash });
          if (!alive) return;
          const stored = stillPending(run);
          if (!stored) continue;
          run = stored;
          // A basket run settled here (the page closed or reloaded mid-buy) is known only by its first swap:
          // the run's whole total is counted (the safe side for the cap), but say what's confirmed.
          // A Base Account buy is a user operation in a bundler's transaction: that can succeed while the
          // buy reverted, so the account's own operation decides; if it can't be told, leave it pending.
          const outcome = userOpOutcome(receipt, account);
          if (outcome === 'unknown') {
            if (run.note !== UNSETTLED_NOTE) addRun({ ...run, note: UNSETTLED_NOTE });
            continue;
          }
          if (outcome === 'success') {
            // The "connect the wallet" note was only for while it couldn't be settled.
            const note = run.note === UNSETTLED_NOTE ? undefined : run.note;
            const now = runWith(run, hash);
            const late = run.swaps?.find((s) => s.hashes.includes(hash))?.late;
            addRun({ ...now, note, ...(!late && readStore().rules.some((r) => r.id === run.ruleId && isRebalance(r)) && !note ? { note: 'settled from its first swap after the page closed; check your wallet for what else was bought' } : {}) });
          }
          else notSent(run, hash);
          continue;
        } catch (e) {
          if (!(e instanceof TransactionReceiptNotFoundError)) continue; // an RPC error proves nothing
        }
        let seen = run.from && run.nonce != null ? { from: run.from, nonce: run.nonce } : null;
        try {
          const tx = await publicClient.getTransaction({ hash });
          seen = { from: tx.from, nonce: tx.nonce };
          const stored = stillPending(run);
          if (alive && stored && (stored.from !== tx.from || stored.nonce !== tx.nonce)) addRun({ ...stored, from: tx.from, nonce: tx.nonce });
        } catch (e) {
          if (!(e instanceof TransactionNotFoundError)) continue;
          if (!seen) unknown.add(hash);
        }
        if (!seen) continue;
        try {
          const used = await publicClient.getTransactionCount({ address: seen.from as Hex, blockTag: 'latest' });
          // The nonce is used and this hash has no receipt: it was replaced. A wallet's "Speed up" mines the
          // same buy under another hash, so this is never dropped automatically; the person checks their
          // wallet and can then mark it by hand.
          if (used > seen.nonce) unknown.add(hash);
        } catch {
          // stays pending
        }
      }
      if (alive) setUnknownToNode(unknown);
    })();
    return () => {
      alive = false;
    };
    // re-read every 30 s while something is pending (`now` ticks)
  }, [publicClient, pendingKey, addRun, notSent, now, account]);

  const setPaused = (id: string, paused: boolean) => {
    const s = readStore();
    save(s.rules.map((r) => (r.id === id ? { ...r, paused } : r)), s.runs);
  };

  const remove = (id: string) => {
    const s = readStore();
    save(s.rules.filter((r) => r.id !== id), s.runs);
    setConfirmDelete(null);
    if (check?.ruleId === id) setCheck(null);
    if (rbCheck?.ruleId === id) setRbCheck(null);
  };

  const doExport = () => {
    const s = readStore();
    const blob = new Blob([JSON.stringify(exportFile(s.rules, s.runs, Date.now()), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `afterbook-rules-${localDayKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setBackupNote(`Saved ${s.rules.length} ${s.rules.length === 1 ? 'rule' : 'rules'} and ${s.runs.length} past ${s.runs.length === 1 ? 'run' : 'runs'} to a file.${problem === 'damaged' ? ' The damaged part isn’t in it.' : ''}`);
  };

  const doImport = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 512_000) return setBackupNote('That file is too big to be a rules export.');
    const result = importFile(await file.text(), readStore(), known);
    if (fileRef.current) fileRef.current.value = '';
    if (typeof result === 'string') return setBackupNote(result);
    if (!save(result.rules, result.runs, true)) return setBackupNote('This browser didn’t save the file’s rules, so nothing was imported.');
    setBackupNote(
      `Imported ${result.added} ${result.added === 1 ? 'rule' : 'rules'}` +
        (result.skipped ? `; ${result.skipped} couldn’t be read (an unknown stock or a bad value) and were left out.` : '.'),
    );
  };

  const checkedRule = check ? rules.find((r) => r.id === check.ruleId) : undefined;
  const checkedStock = check ? getStock(check.leg.symbol) : undefined;
  const checkPending = !!check && runs.some((r) => r.ruleId === check.ruleId && r.slot === check.slot && r.outcome === 'pending');
  const checkedState = check ? states.get(check.ruleId) : null;
  // The swap is shown only while the checked run is still due: once it is pending or bought (by this tab,
  // another tab, or the chain check), a second buy for it is impossible.
  const checkDue = !!check && checkedState?.kind === 'due' && checkedState.slot === check.slot;
  // A buy going on here keeps its panel however old the check gets (or the day turns), unless the run was recorded, e.g.
  // bought in another tab: then the panel goes, and the buy stops before its next wallet request.
  const checkTaken = !!check && runs.some((r) => r.ruleId === check.ruleId && r.slot === check.slot);
  const held = (key: string) => (problem ? CANT_SAVE_TEXT : oldTab.has(key) ? OLD_TAB_TEXT : null);
  const checkHeld = check && !checkTaken ? held(`${check.ruleId}|${check.slot}`) : null;
  const checkGone = (!checkDue || checkHeld) && !(swapBusy && !checkTaken);
  const checkStale =
    !!check && !checkPending && !swapBusy && (!checkedRule || checkedRule.paused || now - check.checkedAt > CHECK_FRESH_MS || (today !== '' && localDayKey(new Date(check.checkedAt)) !== today));

  // The rebalance run on screen: buy while due and fresh (and for the same wallet), or while this tab is
  // in the middle of buying it; otherwise say why not.
  const rbRule = rbCheck ? rules.find((r) => r.id === rbCheck.ruleId) : undefined;
  const rbKey = rbCheck ? `${rbCheck.ruleId}|${rbCheck.slot}` : '';
  const rbPending = !!rbCheck && runs.some((r) => r.ruleId === rbCheck.ruleId && r.slot === rbCheck.slot && r.outcome === 'pending');
  const rbState = rbCheck ? states.get(rbCheck.ruleId) : null;
  const rbDue = !!rbCheck && rbState?.kind === 'due' && rbState.slot === rbCheck.slot;
  const rbStale =
    !!rbCheck &&
    (!rbRule ||
      rbRule.paused ||
      now - rbCheck.checkedAt > CHECK_FRESH_MS ||
      (today !== '' && localDayKey(new Date(rbCheck.checkedAt)) !== today) ||
      account?.toLowerCase() !== rbCheck.address.toLowerCase());
  const rbMode: 'buy' | 'pending' | 'gone' | 'stale' | 'held' = rbActive === rbKey ? 'buy' : rbPending ? 'pending' : !rbDue ? 'gone' : held(rbKey) ? 'held' : rbStale ? 'stale' : 'buy';

  return (
    <main className="plan-page">
      <header className="top">
        <h1>Stock rules</h1>
      </header>
      <p className="plan-intro">
        Set a rule once, for example $50 of NVDA every Monday, at most 0.5% over the real stock, or a basket with target weights that each run tops up
        toward its targets. When a run is due, Afterbook checks it with the trade plan’s checks (gap, earnings, pool depth and cost). A run that passes
        opens the normal swap or basket buy for you to review and sign. Nothing buys on its own.
        This is a tool for your own decisions, not financial advice.
      </p>
      <p className="geo-note">
        Your rules are kept in this browser only, never on our server. Clearing site data deletes them, and they don’t sync to your other devices. Use
        Export below to keep a copy. A run waits for you to open this page; it isn’t bought while you’re away.
      </p>
      {problem === 'blocked' && (
        <p className="geo-note geo-note-blocked">
          This browser isn’t letting the page save (a private window, or full or blocked storage). Rules can’t be changed and runs can’t be bought until it does.
        </p>
      )}
      {problem === 'damaged' && (
        <>
          <p className="geo-note geo-note-blocked">
            The rules or past buys saved in this browser are damaged and can’t be read, so no run can be bought. Export below saves the part
            that can still be read. You can start over without the damaged part.
            A run you already bought may then show as due again: check your wallet first.
          </p>
          <div className="basket-row">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={runBusy}
              onClick={() => {
                setStartFailed(!startOver());
                rereadRef.current();
              }}
            >
              Start over
            </button>
          </div>
          {startFailed && <p className="geo-note">This browser refused that. Clear the site’s data in the browser’s settings to start over.</p>}
        </>
      )}

      {loaded && (due.length > 0 || (check && checkedRule) || (rbCheck && rbRule) || justBought || revertNote) && (
        <section className="panel rules-due" aria-live="polite">
          <h2>Due now</h2>
          {justBought && (
            <p className="geo-note">
              Bought {usd(justBought.usd, 2)} of {justBought.symbol} for this run{justBought.note ? ` (${justBought.note})` : ''} ·{' '}
              <a href={`https://basescan.org/tx/${justBought.hash}`} target="_blank" rel="noopener noreferrer" className="emph-link">
                transaction&nbsp;<span className="ext-arrow">↗</span>
              </a>
            </p>
          )}
          {revertNote && <p className="geo-note geo-note-blocked">{revertNote}</p>}
          {due.length === 0 && <p className="plan-hint">Nothing else is due today.</p>}
          <ul className="plan-legs">
            {due.map((rule) => {
              const st = states.get(rule.id);
              if (st?.kind !== 'due') return null;
              const stock = getStock(rule.symbol);
              const open = oldTab.has(`${rule.id}|${st.slot}`);
              return (
                <li key={rule.id} className="plan-leg">
                  <div className="plan-leg-head">
                    <SymbolTile cashTicker={isRebalance(rule) ? (rule.targets?.[0] ? getStock(rule.targets[0].symbol)?.cashTicker ?? 'B' : 'B') : (stock?.cashTicker ?? rule.symbol)} />
                    <div className="plan-leg-name">
                      <strong>{isRebalance(rule) ? `${usd(st.usd, 0)} top-up of ${ruleLabel(rule)}` : `${usd(st.usd, 0)} of ${rule.symbol}`}</strong>
                      <span>
                        {cadenceText(rule.cadence)} · run for {dayText(st.slot)}
                        {isRebalance(rule) ? ' · tops up toward the targets' : ''}
                      </span>
                    </div>
                  </div>
                  {open && (
                    <p className="geo-note">
                      Your wallet may still have this run&apos;s buy open from another tab or from before this page was reloaded. Sign or decline it there. This run
                      waits up to 25 minutes for it, so it isn&apos;t bought twice. Only then can it be skipped. If that page is gone, you&apos;ll be asked here afterwards what happened.
                    </p>
                  )}
                  <div className="basket-row">
                    {isRebalance(rule) && !account ? (
                      <WalletConnectButton />
                    ) : (
                      <button type="button" className="btn" disabled={checking !== null || runBusy || open || problem !== null} onClick={() => runCheck(rule)}>
                        {checking === rule.id ? 'Checking…' : check?.ruleId === rule.id || rbCheck?.ruleId === rule.id ? 'Check again' : 'Check this run'}
                      </button>
                    )}
                    <button type="button" className="btn btn-secondary" disabled={runBusy || open} onClick={() => skip(rule, st.slot)}>
                      Skip this run
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {checkError && <p className="geo-note geo-note-blocked">{checkError}</p>}
          {due.some((r) => isRebalance(r)) && !account && (
            <p className="plan-hint">A basket top-up reads what your wallet holds of its stocks, so connect the wallet you buy with first.</p>
          )}

          {rbCheck && rbRule && (
            <div ref={checkRef}>
              <RebalanceRun
                check={rbCheck}
                rule={rbRule}
                geo={geo}
                eligible={eligible}
                setEligible={setEligible}
                mode={rbMode}
                heldText={held(rbKey)}
                onRunAsked={asked(rbRule, rbCheck.slot)}
                onRunSent={rbSent(rbRule, rbCheck.slot)}
                onRunDone={rbDone(rbRule, rbCheck.slot)}
                onRunNothing={rbNothing(rbRule, rbCheck.slot)}
                onBusy={rbBusy(rbRule, rbCheck.slot)}
                locked={rbActive !== null}
              />
            </div>
          )}

          {check && checkedRule && (
            <div className="plan-swap" ref={checkRef}>
              <div className={`plan-leg plan-leg-${check.leg.verdict}`}>
                <div className="plan-leg-head">
                  <SymbolTile cashTicker={checkedStock?.cashTicker ?? check.leg.symbol} />
                  <div className="plan-leg-name">
                    <strong>{check.leg.symbol}</strong>
                    <span>{check.leg.name}</span>
                  </div>
                  <span className="plan-verdict">{VERDICT_LABEL[check.leg.verdict]}</span>
                </div>
                <dl className="plan-figures">
                  <GapFigure leg={check.leg} />
                  <div>
                    <dt>Onchain price</dt>
                    <dd>{usd(check.leg.priceUsd)}</dd>
                  </div>
                  {check.leg.verdict === 'buy' && (
                    <>
                      <div>
                        <dt>Buy</dt>
                        <dd>{usd(check.leg.usd ?? 0, 0)}</dd>
                      </div>
                      <div>
                        <dt>Cost to trade</dt>
                        <dd>{costFigure(check.leg.costBp ?? 0)}</dd>
                      </div>
                    </>
                  )}
                </dl>
                <ul className="plan-reasons">
                  {check.leg.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
                <p className="plan-hint">
                  {check.session.label}
                  {check.session.state.startsWith('closed') && ` · cash reopens ${formatNextOpen(check.session.nextOpenIso)}`}
                </p>
              </div>

              {checkPending || checkGone ? (
                <p className="geo-note">
                  {checkPending ? 'Your wallet sent this run’s buy; it’s waiting to confirm and counts toward the rule’s cap.' : checkHeld ? checkHeld : 'This run is no longer due (bought, skipped or paused).'}{' '}
                  {(() => {
                    const h = runs.find((r) => r.ruleId === check.ruleId && r.slot === check.slot)?.hash;
                    return h ? (
                      <a href={`https://basescan.org/tx/${h}`} target="_blank" rel="noopener noreferrer" className="emph-link">
                        Transaction&nbsp;<span className="ext-arrow">↗</span>
                      </a>
                    ) : null;
                  })()}
                </p>
              ) : checkStale ? (
                <p className="geo-note">
                  This check is from {new Date(check.checkedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                  {checkedRule?.paused ? ' and the rule is paused' : ''}. Prices move, so check the run again before buying.
                </p>
              ) : check.leg.verdict === 'buy' && checkedStock ? (
                <>
                  <h3>
                    {check.leg.symbol} · this run: {usd(check.leg.usd ?? 0, 0)}
                  </h3>
                  <p className="geo-note">
                    The swap below gets a fresh quote and runs the usual checks. It starts at this run’s amount and takes at most {usd(check.budgetUsd, 2)};
                    one buy per run, counted toward the rule’s cap. If needed, your wallet asks you to approve exactly the amount you review, then the swap.
                  </p>
                  {geo.nonUs === true ? (
                    <>
                      <label className="eligibility">
                        <input type="checkbox" checked={eligible} onChange={(e) => setEligible(e.target.checked)} disabled={swapBusy} />
                        <EligibilityText />
                      </label>
                      {eligible ? (
                        <SwapPanel
                          key={`${check.ruleId}-${check.slot}`}
                          stock={checkedStock}
                          defaultUsd={check.leg.usd}
                          source="rule"
                          buyOnly
                          maxUsd={check.budgetUsd}
                          onBusy={setSwapBusy}
                          onBuyAsked={asked(checkedRule, check.slot)}
                          onBuySent={sent(checkedRule, check.slot)}
                          onBought={bought(checkedRule, check.slot)}
                          onBuyReverted={reverted(checkedRule, check.slot)}
                          // A run is saved as pending under its swap's hash before it is mined; a batch has none yet.
                          oneSignature={false}
                        />
                      ) : (
                        <p className="geo-note">Tick the box above to review the buy.</p>
                      )}
                    </>
                  ) : (
                    <p className="geo-note geo-note-blocked">
                      {geo.us
                        ? "Trading is off in the United States: Coinbase's stock tokens aren't offered there. The rules and checks still work."
                        : "Trading is off because we couldn't tell which country you're in (a VPN or privacy setting can hide it). The rules and checks still work."}
                    </p>
                  )}
                </>
              ) : (
                <p className="geo-note">
                  This run doesn’t pass your limits right now. Check again later today, or skip it; the next run is still on schedule.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {loaded && rules.length > 0 && (
        <section className="panel">
          <h2>Your rules</h2>
          <ul className="rules-list">
            {rules.map((rule) => {
              const st = states.get(rule.id);
              const stock = getStock(rule.symbol);
              const spent = spentUsd(rule.id, runs);
              const pendingRun = runs.find((r) => r.ruleId === rule.id && r.outcome === 'pending');
              const status =
                !st ? '' :
                st.kind === 'due' ? `Due now (${dayText(st.slot)})` :
                st.kind === 'done-today' && st.outcome === 'pending' ? `Sent for ${dayText(st.slot)}, waiting for it to confirm` :
                st.kind === 'done-today' ? `${st.outcome === 'bought' ? 'Bought' : 'Skipped'} for ${dayText(st.slot)} · next ${dayText(st.next)}` :
                st.kind === 'waiting' ? `Next run ${dayText(st.next)}` :
                st.kind === 'paused' ? 'Paused' :
                'Finished: the total cap is reached';
              return (
                <li key={rule.id} className="rules-item">
                  <div className="plan-leg-head">
                    <SymbolTile cashTicker={isRebalance(rule) ? (rule.targets?.[0] ? getStock(rule.targets[0].symbol)?.cashTicker ?? 'B' : 'B') : (stock?.cashTicker ?? rule.symbol)} />
                    <div className="plan-leg-name">
                      <strong>
                        {isRebalance(rule) ? `${usd(rule.usd, 0)} top-up of ${ruleLabel(rule)}` : `${usd(rule.usd, 0)} of ${rule.symbol}`} · {cadenceText(rule.cadence)}
                      </strong>
                      <span>
                        At most {(rule.maxPremiumBp / 100).toFixed(2)}% over the real stock and {(rule.maxCostBp / 100).toFixed(2)}% to trade
                        {rule.earningsDays > 0 ? ` · pause within ${rule.earningsDays} days of earnings` : ''}
                        {isRebalance(rule) ? ' · tops up toward the targets, never sells' : ''}
                      </span>
                    </div>
                    <span className={st?.kind === 'due' ? 'plan-verdict rules-due-pill' : 'plan-verdict'}>{status}</span>
                  </div>
                  <p className="plan-hint">
                    Spent so far: {usd(spent, 2)}
                    {rule.capUsd != null && ` of a ${usd(rule.capUsd, 0)} cap`}
                    {rule.capUsd != null && runBudget(rule, runs) > 0 && runBudget(rule, runs) < rule.usd && ` · the last run is ${usd(runBudget(rule, runs), 2)}`}
                  </p>
                  {pendingRun && !pendingRun.hash && (
                    <p className="plan-hint">
                      This page lost track of this run’s buy while your wallet had it, so the run is held and counts toward the cap. Check your
                      wallet’s activity, then say what happened.
                      {unknownBuys(pendingRun).length > 1 &&
                        ` Your wallet had ${unknownBuys(pendingRun).length} requests for it, and each could have been signed. Answer for one at a time; this one is ${usd(unknownBuys(pendingRun)[0].usd, 2)}.`}
                    </p>
                  )}
                  {pendingRun?.hash && (
                    <p className="plan-hint">
                      Your wallet sent this run’s buy; it counts toward the cap until it confirms.
                      {unknownToNode.has(pendingRun.hash ?? '') && now - pendingRun.at > PENDING_GIVE_UP_MS
                        ? ' This transaction hasn’t been found. If you sped it up or cancelled it in your wallet, it may have gone through under another hash: check your wallet’s activity before marking it.'
                        : ''}{' '}
                      <a href={`https://basescan.org/tx/${pendingRun.hash}`} target="_blank" rel="noopener noreferrer" className="emph-link">
                        Transaction&nbsp;<span className="ext-arrow">↗</span>
                      </a>
                    </p>
                  )}
                  <div className="basket-row">
                    {pendingRun && !pendingRun.hash && (
                      <button type="button" className="btn btn-secondary" onClick={() => answer(() => addRun({ ...runWith(pendingRun, undefined), note: MARKED_NOTE }))}>
                        It was bought
                      </button>
                    )}
                    {pendingRun && (!pendingRun.hash || (unknownToNode.has(pendingRun.hash) && now - pendingRun.at > PENDING_GIVE_UP_MS)) && (
                      <button type="button" className="btn btn-secondary" onClick={() => answer(() => notSent(pendingRun, pendingRun.hash))}>
                        It didn’t go through
                      </button>
                    )}
                    {st?.kind !== 'finished' && (
                      <button type="button" className="btn btn-secondary" disabled={runBusy} onClick={() => setPaused(rule.id, !rule.paused)}>
                        {rule.paused ? 'Resume' : 'Pause'}
                      </button>
                    )}
                    {confirmDelete === rule.id ? (
                      <>
                        <button type="button" className="btn" disabled={runBusy} onClick={() => remove(rule.id)}>
                          Delete the rule
                        </button>
                        <button type="button" className="btn btn-secondary" onClick={() => setConfirmDelete(null)}>
                          Keep it
                        </button>
                      </>
                    ) : (
                      <button type="button" className="btn btn-secondary" disabled={runBusy} onClick={() => setConfirmDelete(rule.id)}>
                        Delete
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <form className="panel plan-form" onSubmit={submit}>
        <h2>{rules.length ? 'Add a rule' : 'Your first rule'}</h2>
        <div className="carry-direction-toggle swap-side-toggle plan-mode" role="tablist" aria-label="What the rule buys">
          {(
            [
              ['one', 'One stock'],
              ['rebalance', 'Top up a basket'],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={ruleKind === m}
              className={ruleKind === m ? 'carry-direction-tab carry-direction-tab-active' : 'carry-direction-tab'}
              onClick={() => setRuleKind(m)}
            >
              {label}
            </button>
          ))}
        </div>
        {ruleKind === 'rebalance' && (
          <>
            <p className="plan-hint">
              Set target weights for {REBALANCE_LIMITS.minTargets} to {REBALANCE_LIMITS.maxTargets} stocks. Each run reads what your wallet holds of them and puts
              the run’s USDC into the ones under their target share of the basket after this run, in proportion to how far under each is (with nothing held
              yet, at the target weights). Once you hold some, if the ones under target can’t be bought that run, the rest stays in your wallet. It only buys, never sells, and
              each run is one basket buy you sign.
            </p>
            <div className="rules-targets">
              {targetRows.map((t, i) => (
                <div className="plan-grid" key={i}>
                  <label className="plan-field">
                    <span>Stock {i + 1}</span>
                    <select
                      name={`rules-stock-${i}`}
                      value={t.symbol}
                      onChange={(e) => setTargetRows((rs) => rs.map((r, j) => (j === i ? { ...r, symbol: e.target.value } : r)))}
                    >
                      {rows.map((r) => (
                        <option key={r.symbol} value={r.symbol}>
                          {r.cashTicker} · {r.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="plan-field">
                    <span>Target (%)</span>
                    <input
                      inputMode="numeric"
                      name={`rules-weight-${i}`}
                      value={t.pct}
                      onChange={(e) => setTargetRows((rs) => rs.map((r, j) => (j === i ? { ...r, pct: e.target.value.replace(/[^0-9]/g, '') } : r)))}
                    />
                  </label>
                </div>
              ))}
            </div>
            <p className="plan-hint">
              Targets add up to {targetRows.reduce((a, t) => a + (Number(t.pct) || 0), 0)}% (they must make 100%).
            </p>
            <div className="basket-row">
              {targetRows.length < REBALANCE_LIMITS.maxTargets && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setTargetRows((rs) => [...rs, { symbol: pickable.find((r) => !rs.some((x) => x.symbol === r.symbol))?.symbol ?? pickable[0]?.symbol ?? '', pct: '' }])}
                >
                  Add a stock
                </button>
              )}
              {targetRows.length > REBALANCE_LIMITS.minTargets && (
                <button type="button" className="btn btn-secondary" onClick={() => setTargetRows((rs) => rs.slice(0, -1))}>
                  Remove the last stock
                </button>
              )}
            </div>
          </>
        )}
        <div className="plan-grid">
          {ruleKind === 'one' && (
            <label className="plan-field">
              <span>Stock</span>
              <select name="rules-stock" value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                {rows.map((r) => (
                  <option key={r.symbol} value={r.symbol}>
                    {r.cashTicker} · {r.name}
                  </option>
                ))}
              </select>
              <small>Pools of at least {usd(TAPE_MAIN_DEPTH_USD, 0)}.</small>
            </label>
          )}
          <label className="plan-field">
            <span>Each run (USDC)</span>
            <input inputMode="decimal" name="rules-amount" value={amount} onChange={(e) => setAmount(cleanAmountInput(e.target.value))} />
            <small>
              {usd(RULE_LIMITS.minRunUsd, 0)} to {usd(RULE_LIMITS.maxRunUsd, 0)}; also at most 10% of {ruleKind === 'rebalance' ? 'each stock’s' : 'the'} pool.
            </small>
          </label>
          <label className="plan-field">
            <span>How often</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as Cadence['kind'])}>
              <option value="weekly">Every week</option>
              <option value="biweekly">Every other week</option>
              <option value="monthly">Every month</option>
            </select>
            <small>A missed run waits until the next one; runs never pile up.</small>
          </label>
          {kind === 'monthly' ? (
            <label className="plan-field">
              <span>Day of the month</span>
              <select value={monthDay} onChange={(e) => setMonthDay(Number(e.target.value))}>
                {Array.from({ length: RULE_LIMITS.maxMonthDay }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <small>Up to the 28th, so every month has it.</small>
            </label>
          ) : (
            <label className="plan-field">
              <span>On</span>
              <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
              <small>Tokens trade on weekends too.</small>
            </label>
          )}
        </div>
        <div className="plan-grid">
          <label className="plan-field">
            <span>Total cap (USDC, optional)</span>
            <input inputMode="decimal" name="rules-cap" value={cap} placeholder="No cap" onChange={(e) => setCap(cleanAmountInput(e.target.value))} />
            <small>The rule stops once it has bought this much.</small>
          </label>
          <label className="plan-field">
            <span>Most I’ll pay over the real stock (%)</span>
            <input inputMode="decimal" name="rules-premium" value={premiumPct} onChange={(e) => setPremiumPct(cleanPercentInput(e.target.value))} />
            <small>Above this, the run waits.</small>
          </label>
          <label className="plan-field">
            <span>Most I’ll pay to trade (%)</span>
            <input inputMode="decimal" name="rules-cost" value={costPct} onChange={(e) => setCostPct(cleanPercentInput(e.target.value))} />
            <small>Price impact plus the pool fee; a run is sized down to fit.</small>
          </label>
          <label className="plan-field">
            <span>Earnings</span>
            <select value={earningsDays} onChange={(e) => setEarningsDays(Number(e.target.value))}>
              {EARNINGS_OPTIONS.map((o) => (
                <option key={o.days} value={o.days}>
                  {o.label}
                </option>
              ))}
            </select>
            <small>Prices often jump on an earnings report.</small>
          </label>
        </div>
        <div className="basket-row">
          <button type="submit" className="btn" disabled={!loaded}>
            Save the rule
          </button>
        </div>
        {formError && (
          <p key={errorSeq} className="geo-note geo-note-blocked" role="alert">
            {formError}
          </p>
        )}
      </form>

      {loaded && runs.length > 0 && (
        <section className="panel plan-log">
          <h2>Past runs</h2>
          <ul className="plan-log-list">
            {runs.map((r) => (
              <li key={`${r.ruleId}-${r.slot}`}>
                <span className="plan-log-date">{dayText(r.slot)}</span>
                <span className="plan-log-leg">
                  {r.outcome !== 'skipped' ? (
                    <>
                      {r.outcome === 'bought' ? 'Bought' : 'Sent (not confirmed yet):'} {usd(r.usd ?? 0, 2)} of {r.symbol}
                      {r.note ? ` (${r.note})` : ''}
                      {r.hash && (
                        <>
                          {' · '}
                          <a href={`https://basescan.org/tx/${r.hash}`} target="_blank" rel="noopener noreferrer" className="emph-link">
                            transaction&nbsp;<span className="ext-arrow">↗</span>
                          </a>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      {r.symbol}: {r.reason ?? 'Skipped.'}
                    </>
                  )}
                  {!rules.some((x) => x.id === r.ruleId) && <span className="plan-hint"> (rule deleted)</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="panel">
        <h2>Back up or move your rules</h2>
        <p className="plan-hint">
          Export saves your rules and past runs to a file. Import it in another browser, or here after clearing site data. Importing adds to what’s here; a
          rule with the same id is replaced.
        </p>
        <div className="basket-row">
          <button type="button" className="btn btn-secondary" disabled={!loaded || (problem !== null && !rules.length && !runs.length)} onClick={doExport}>
            Export
          </button>
          <button type="button" className="btn btn-secondary" disabled={!loaded || runBusy} onClick={() => fileRef.current?.click()}>
            Import
          </button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void doImport(e.target.files?.[0])} />
        </div>
        {backupNote && <p className="geo-note">{backupNote}</p>}
      </section>

      <p className="geo-note">
        <Link href="/plan" className="page-link">
          Make a one-off trade plan<span className="arrow">→</span>
        </Link>
      </p>
    </main>
  );
}
