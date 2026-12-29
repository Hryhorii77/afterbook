'use client';

import { useEffect, useRef, useState } from 'react';
import { cardPath } from '@/lib/share/cardUrl';
import { resultText } from '@/lib/swap/profit';
import { useLang } from '../layout/Lang';
import { useTheme } from '../layout/theme';

/** What the server froze for the link (createSaleShare in lib/share/shareSnapshot.ts): the picture and the post say the same. */
interface Made {
  id: string;
  gainPct: number;
  gainUsd?: number;
}

function Icon({ d, width = 2 }: { d: string; width?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** "Share" on a sale (2026-12-30): a link and a picture with the stock and the percent. Dollars only when turned on, and never the wallet
 *  or the transaction. `inDollars`: the result is at least half a cent. */
export function ShareSale({ address, trade, symbol, name, inDollars }: { address: string; trade: string; symbol: string; name: string; inDollars: boolean }) {
  const { t } = useLang();
  const text = t.simple.trades.share;
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [dollars, setDollars] = useState(false);
  /** Kept per choice, so turning dollars on and off doesn't make a new link each time. */
  const [made, setMade] = useState<{ on?: Made; off?: Made }>({});
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const choice = dollars ? 'on' : 'off';
  const now = made[choice];

  const asking = useRef(new Set<string>());
  const make = async () => {
    if (asking.current.has(choice)) return;
    asking.current.add(choice);
    setFailed(false);
    const res = await fetch('/api/share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ card: { page: 'sale', address, trade, dollars } }), signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const got = res?.ok ? ((await res.json().catch(() => null)) as Made | null) : null;
    asking.current.delete(choice);
    if (got?.id) setMade((m) => ({ ...m, [choice]: got }));
    else setFailed(true);
  };
  const latest = useRef(make);
  latest.current = make;
  useEffect(() => {
    setCopied(false);
    setFailed(false);
    if (open && !now) void latest.current();
  }, [open, now, choice]);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);
  // The picture and the icons both on screen, however far down Share was tapped.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [open]);

  // Opens the stock's page. The card is drawn from what the server kept under `s`, never from the address.
  const url = now ? `${window.location.origin}/${symbol}?s=${now.id}${theme === 'light' ? '&theme=light' : ''}` : '';
  const picture = now ? cardPath({ page: 'stock', sym: symbol }, { theme, s: now.id }) : '';
  const post = now ? text.post(name, resultText({ costUsd: 0, gainUsd: now.gainUsd ?? 0, gainPct: now.gainPct })) : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // refused by the browser: the other buttons still work
    }
  };

  return (
    <div className="simple-share">
      <button type="button" className="btn btn-secondary simple-wide-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
        {text.share}
      </button>
      {open && (
        <div className="simple-share-box" ref={box}>
          <div className="simple-share-picture" aria-busy={!now && !failed}>
            {now ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={picture} alt={post} width={1200} height={630} />
            ) : (
              <span role="status">{failed ? text.failed : text.making}</span>
            )}
          </div>
          {inDollars && (
            <label className="simple-share-dollars">
              <input type="checkbox" checked={dollars} onChange={(e) => setDollars(e.target.checked)} />
              {text.dollars}
            </label>
          )}
          {failed && !now ? (
            <button type="button" className="btn btn-secondary" onClick={() => void make()}>
              {text.again}
            </button>
          ) : (
            // There from the start, so the page doesn't grow after it has scrolled here; they work once the link is made.
            <div className="simple-share-ways" aria-busy={!now}>
              <a href={now && `https://x.com/intent/post?text=${encodeURIComponent(post)}&url=${encodeURIComponent(url)}`} target="_blank" rel="noopener noreferrer">
                <Icon d="M5 4l14 16M19 4L5 20" />
                {text.x}
              </a>
              <button type="button" disabled={!now} onClick={copy}>
                <Icon d={copied ? 'M5 13l4 4L19 7' : 'M9 9h11v11H9zM15 9V4H4v11h5'} />
                <span aria-live="polite">{copied ? text.copied : text.copy}</span>
              </button>
              <a href={now && picture} download={`afterbook-${symbol}.png`}>
                <Icon d="M12 4v11M7 10l5 5 5-5M5 20h14" />
                {text.save}
              </a>
              {typeof navigator.share === 'function' && (
                <button type="button" disabled={!now} onClick={() => void navigator.share({ title: 'Afterbook', text: post, url }).catch(() => {})}>
                  <Icon d="M5 12h.01M12 12h.01M19 12h.01" width={3} />
                  {text.more}
                </button>
              )}
            </div>
          )}
          <p className="geo-note">{text.note}</p>
        </div>
      )}
    </div>
  );
}
