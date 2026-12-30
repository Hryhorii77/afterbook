'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

/** A finished tap where `counts` says so: not the start of a scroll (the browser cancels that pointer), nor a drag. */
export function onTap(counts: (e: PointerEvent) => boolean, tapped: () => void): () => void {
  let from: { x: number; y: number } | null = null;
  const down = (e: PointerEvent) => void (from = counts(e) ? { x: e.clientX, y: e.clientY } : null);
  const lift = (e: PointerEvent) => {
    const start = from;
    from = null;
    if (start && counts(e) && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 10) tapped();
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
}

/** Closes a small panel (language, bell, wallet, share) on a tap anywhere else, Escape, or another page: the header stays between
 *  pages, so its panels did too after a swipe back. Pointer events, not `mousedown`: iPhones send no mouse events for a tap on
 *  plain page (2026-12-30). */
export function useDismiss(wrap: React.RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  const path = usePathname();
  const latest = useRef(close);
  latest.current = close;
  const openedOn = useRef(path);
  useEffect(() => {
    if (!open) {
      openedOn.current = path;
      return;
    }
    if (openedOn.current !== path) return latest.current();
    const stopTaps = onTap((e) => !wrap.current?.contains(e.target as Node), () => latest.current());
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && latest.current();
    // A page the browser keeps for Back must not come back with the panel open.
    const onHide = () => latest.current();
    document.addEventListener('keydown', onKey);
    window.addEventListener('pagehide', onHide);
    return () => {
      stopTaps();
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('pagehide', onHide);
    };
  }, [open, path, wrap]);
}
