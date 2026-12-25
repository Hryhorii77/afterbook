'use client';

import { useNotify } from './notify';
import { ToastLink } from './ToastLink';

export function Toaster() {
  const { toasts, dismiss } = useNotify();
  return (
    // aria-live so screen readers announce a toast without stealing focus.
    // Links don't prefetch: toasts also show on pages without wallet code, where a trading page's prefetch would
    // download its wallet code (2026-12-16).
    <div className="toaster" aria-live="polite" aria-relevant="additions">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`} role={t.tone === 'error' ? 'alert' : 'status'}>
          <span className="toast-dot" aria-hidden="true" />
          <div className="toast-text">
            <div className="toast-title">{t.title}</div>
            {t.body && <div className="toast-body">{t.body}</div>}
            {t.href && (
              <ToastLink href={t.href} className="toast-link" onClick={() => dismiss(t.id)}>
                View {/^https?:/.test(t.href) ? <span className="ext-arrow">↗</span> : '→'}
              </ToastLink>
            )}
          </div>
          <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss notification">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
