// Basis Tilt deposits and withdrawals still going on, per wallet (2026-12-25). A run outlives its panel (another page, another
// wallet), so a panel opened again for the same wallet reads this. `signed`: locked until the step has ended, otherwise the
// same withdrawal or deposit could be started twice. `asking`: the wallet may still show the earlier request; the person is
// told and can carry on, because a dropped request may never be answered. In memory only: a reload also ends the run.

export type Step = 'deposit' | 'withdrawal';
interface Entry {
  step: Step;
  signed: boolean;
}

const open = new Map<string, Entry[]>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const of = (address: string | undefined) => (address ? (open.get(address.toLowerCase()) ?? []) : []);

/** Records a step just before the wallet is asked for it. `signed` once the wallet answered yes (also after the person
 *  dismissed the request), `end` when it is over, however it ended; an ending removes only its own step. */
export function openStep(address: string, step: Step): { signed: () => void; end: () => void } {
  const key = address.toLowerCase();
  const entry: Entry = { step, signed: false };
  const put = (list: Entry[]) => {
    if (list.length) open.set(key, list);
    else open.delete(key);
    changed();
  };
  put([...of(key), entry]);
  return {
    signed: () => {
      entry.signed = true;
      put([...of(key).filter((e) => e !== entry), entry]);
    },
    end: () => {
      if (of(key).includes(entry)) put(of(key).filter((e) => e !== entry));
    },
  };
}

/** A step this wallet signed that is still being followed, or null. */
export const signedStepOf = (address: string | undefined): Step | null => of(address).find((e) => e.signed)?.step ?? null;

/** A step whose request the wallet hasn't answered yet, or null. */
export const askedStepOf = (address: string | undefined): Step | null => of(address).find((e) => !e.signed)?.step ?? null;

/** The person says the wallet no longer shows it. */
export function dismissAsked(address: string): void {
  const key = address.toLowerCase();
  const rest = of(key).filter((e) => e.signed);
  if (rest.length) open.set(key, rest);
  else open.delete(key);
  changed();
}

export function onOpenSteps(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
