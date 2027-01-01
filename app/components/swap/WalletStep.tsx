'use client';

import { useSyncExternalStore } from 'react';
import { walletAsk } from '@/lib/wallet/walletAsk';
import { useLang } from '../layout/Lang';

/** Which signature of how many a trade is at; null when there is only one. */
export type Step = { n: number; of: number } | null;

/** A panel's own buttons (`children`). While a WalletConnect wallet is asked to sign for it (`on`), these two instead: one says what to
 *  do in which wallet, and a tap opens it, since an iPhone can stop the page from doing that by itself; Cancel stops waiting. */
export function WalletStep({ on, step = null, wide, children }: { on: boolean; step?: Step; wide?: boolean; children: React.ReactNode }) {
  const ask = useSyncExternalStore(walletAsk.subscribe, walletAsk.shown, () => null);
  const { lang, t } = useLang();
  if (!on || !ask) return children;
  const text = t.walletStep;
  // Nothing to open from here: a computer with the wallet on a phone, or a request still on its way.
  const what = !ask.canOpen ? text.waiting(ask.wallet) : ask.kind === 'approve' ? text.allow(ask.wallet) : text.sign(ask.wallet);
  const size = wide ? ' simple-wide-btn' : '';
  return (
    <>
      <button type="button" className={`btn${size}`} lang={lang} onClick={ask.open} disabled={!ask.canOpen}>
        {step ? text.step(step.n, step.of, what) : what[0].toUpperCase() + what.slice(1)}
      </button>
      <button type="button" className={`btn btn-secondary${size}`} lang={lang} onClick={ask.cancel}>
        {text.cancel}
      </button>
    </>
  );
}

/** The same two on their own, for a panel whose buttons went away while the wallet is asked (another account was picked there). */
export function WalletStepAlone({ on }: { on: boolean }) {
  const ask = useSyncExternalStore(walletAsk.subscribe, walletAsk.shown, () => null);
  if (!on || !ask) return null;
  return (
    <div className="basket-row">
      <WalletStep on>{null}</WalletStep>
    </div>
  );
}
