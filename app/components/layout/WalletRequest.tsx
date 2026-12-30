'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { KYBER_ROUTER } from '@/lib/swap/swapConstants';
import { walletGuard } from '@/lib/wallet/walletRequests';
import type { WaitChoice } from '@/lib/wallet/walletGuard';
import { useNotify } from '../notifications/notify';
import { logSwapHash, swapSent } from '../swap/swapClient';
import { useLang } from './Lang';

/** How many times a wallet was connected again in the middle of a request: a card reviewed before that is checked again. */
export const useReconnects = () => useSyncExternalStore(walletGuard.subscribe, walletGuard.reconnects, () => 0);

/** What the person can do while a WalletConnect wallet is asked for something (lib/wallet/walletGuard.ts decides when).
 *  It only passes on their choice; it never builds or sends anything. */
export function WalletRequest() {
  const now = useSyncExternalStore(walletGuard.subscribe, walletGuard.shown, () => null);
  const { t, lang } = useLang();
  const text = t.walletRequest;
  const { notify } = useNotify();

  // Signed in the wallet after "Stop waiting" or a reload: it is the person's money, so it is told and reaches History.
  useEffect(
    () =>
      walletGuard.onLate((late) => {
        notify({ kind: 'tx', tone: 'info', title: text.lateTitle, body: text.lateBody, stay: true, ...(late.hash ? { href: `https://basescan.org/tx/${late.hash}` } : {}) });
        if (!late.hash || late.to?.toLowerCase() !== KYBER_ROUTER.toLowerCase()) return;
        swapSent({ id: late.hash, kind: 'tx', wallet: late.account, at: Date.now(), ...(late.unlisted ? { unlisted: true as const } : {}) });
        void logSwapHash(late.hash, late.unlisted ? null : late.account);
      }),
    [notify, text],
  );

  const sheet = useRef<HTMLElement>(null);
  const path = usePathname();
  // A panel says itself when it goes (useOnScreen); this is for a request without one.
  useEffect(() => walletGuard.leave(), [path]);
  // A tap on plain page beside it: not a scroll, not a button, a link or a notification, and not one already on its way when the sheet
  // came up. A link that leaves the page takes the sheet along by itself.
  const step0 = now?.step;
  useEffect(() => {
    if (!step0) return;
    const since = Date.now();
    let from: { x: number; y: number } | null = null;
    // The trade's own buttons are locked while the wallet is asked, and a tap goes through a locked one to the page behind it.
    const onLocked = (e: PointerEvent) =>
      [...document.querySelectorAll(':is(button, input, select):disabled')].some((el) => {
        const r = el.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      });
    const beside = (e: PointerEvent) => !!sheet.current && !sheet.current.contains(e.target as Node) && !(e.target as Element).closest?.('a, button, input, select, textarea, summary, [role="button"], [role="dialog"], .toaster') && !onLocked(e);
    const down = (e: PointerEvent) => void (from = beside(e) && Date.now() - since > 500 ? { x: e.clientX, y: e.clientY } : null);
    const lift = (e: PointerEvent) => {
      if (from && beside(e) && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 10) walletGuard.dismiss();
      from = null;
    };
    const cancel = () => void (from = null);
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', lift);
    document.addEventListener('pointercancel', cancel);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', lift);
      document.removeEventListener('pointercancel', cancel);
    };
  }, [step0]);

  if (!now || (now.step === 'sent' && !now.canOpen)) return null;
  const button = (choice: WaitChoice, label: string, main = false) => (
    <button key={choice} type="button" className={main ? 'btn' : 'btn btn-secondary'} onClick={() => walletGuard.choose(choice)}>
      {label}
    </button>
  );
  const { step, wallet, canOpen, canTry } = now;
  const title = { connecting: text.connectingTitle, sent: text.sentTitle(wallet), silent: text.silentTitle, unseen: text.unseenTitle, earlier: text.earlierTitle, maybe: text.maybeTitle }[step];
  const body = { connecting: text.connectingBody, sent: text.sentBody, silent: canTry ? text.silentBody : text.endedBody, unseen: text.oldNote, earlier: text.earlierBody(wallet), maybe: text.maybeBody }[step];
  return (
    <section ref={sheet} className="wallet-request" role="alertdialog" aria-labelledby="wallet-request-title" aria-describedby="wallet-request-body" lang={lang}>
      <h2 id="wallet-request-title">{title}</h2>
      <p id="wallet-request-body">{body}</p>
      <div className="wallet-request-row">
        {step === 'connecting' && button('stop', text.stop)}
        {step === 'sent' && button('open', text.open(wallet), true)}
        {step === 'silent' && [button('again', text.again, true), canTry && button('try', text.tryAnyway), button('stop', text.stop)]}
        {step === 'unseen' && [canOpen && button('open', text.openAgain, true), button('again', text.again), button('stop', text.stop)]}
        {step === 'earlier' && [canOpen && button('open', text.open(wallet), true), button('declined', text.declined), button('went', text.went), button('stop', text.stop)]}
        {step === 'maybe' && [button('went', text.went), button('other', text.other), button('stop', text.stop)]}
      </div>
    </section>
  );
}
