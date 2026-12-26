'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ToastLink } from './ToastLink';
import { useNotify } from './notify';
import { useLang } from '../layout/Lang';

const minutesAgo = (at: number) => Math.max(0, Math.round((Date.now() - at) / 60_000));

export function NotificationBell() {
  const { liveOn, setLiveOn, recent, ready } = useNotify();
  const { lang, t: strings } = useLang();
  const t = strings.bell;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="bell-wrap" ref={wrapRef} lang={lang}>
      <button
        type="button"
        className="theme-toggle bell-btn"
        onClick={() => setOpen((o) => !o)}
        aria-label={t.button(liveOn)}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {/* Status light, not an unread count: lit while live alerts are on. */}
        {ready && liveOn && <span className="bell-dot" aria-hidden="true" />}
      </button>

      {open && (
        <div className="bell-panel" role="dialog" aria-label={t.title}>
          <div className="bell-head">
            <h2>{t.title}</h2>
            <button type="button" className="toast-close" onClick={() => setOpen(false)} aria-label={t.close}>
              ×
            </button>
          </div>
          <p className="bell-sub">{t.sub}</p>

          <div className="bell-row">
            <div>
              <div className="bell-row-title">{t.live}</div>
              <div className="bell-row-body">{t.liveBody}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={liveOn}
              aria-label={t.live}
              className={`switch${liveOn ? ' switch-on' : ''}`}
              onClick={() => setLiveOn(!liveOn)}
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div className="bell-row bell-row-fixed">
            <div>
              <div className="bell-row-title">{t.yours}</div>
              <div className="bell-row-body">{t.yoursBody}</div>
            </div>
            <span className="bell-always">{t.always}</span>
          </div>

          {recent.length > 0 && (
            <div className="bell-recent">
              <div className="bell-recent-title">{t.recent}</div>
              {recent.map((e) => (
                <div key={e.id} className="bell-recent-item">
                  {/* Alert texts are English only for now. */}
                  <div lang="en">
                    {e.href ? (
                      <ToastLink href={e.href} onClick={() => setOpen(false)}>
                        {e.title}
                      </ToastLink>
                    ) : (
                      e.title
                    )}
                    {e.body && <div className="bell-row-body">{e.body}</div>}
                  </div>
                  <span className="bell-ago">{t.ago(minutesAgo(e.at))}</span>
                </div>
              ))}
            </div>
          )}

          <div className="bell-foot">{t.foot}</div>
        </div>
      )}
    </div>
  );
}
