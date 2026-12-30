'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

/** Closes a small panel (language, bell, wallet, share) on a tap anywhere else, Escape, or another page: the header stays between
 *  pages, so its panels did too after a swipe back. `pointerdown`, not `mousedown`: iPhones send no mouse events for a tap on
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
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) latest.current();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && latest.current();
    // A page the browser keeps for Back must not come back with the panel open.
    const onHide = () => latest.current();
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('pagehide', onHide);
    };
  }, [open, path, wrap]);
}
