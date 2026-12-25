// Basis Tilt steps already signed and still being followed, per wallet (2026-12-25). The run outlives its panel (another
// page, another wallet), so a panel opened again for the same wallet reads this and stays locked until the step has ended:
// otherwise it would look idle and the same withdrawal or deposit could be started twice. In memory only: a reload also ends
// the run that would clear it.

export type SignedStep = 'deposit' | 'withdrawal';

const steps = new Map<string, SignedStep>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Marks a signed step as running; call the returned function when it has ended, however it ended. */
export function beginSignedStep(address: string, step: SignedStep): () => void {
  const key = address.toLowerCase();
  steps.set(key, step);
  changed();
  return () => {
    if (steps.delete(key)) changed();
  };
}

export const signedStepOf = (address: string | undefined): SignedStep | null => (address ? (steps.get(address.toLowerCase()) ?? null) : null);

export function onSignedSteps(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
