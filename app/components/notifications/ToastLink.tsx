import Link from 'next/link';
import type { ReactNode } from 'react';

/** A notification's link. Another site (Basescan) opens in a new tab: a wallet step may still be going on in this one, and
 *  leaving the site would end its follow-up. */
export function ToastLink({ href, className, onClick, children }: { href: string; className?: string; onClick: () => void; children: ReactNode }) {
  return /^https?:/.test(href) ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick}>
      {children}
    </a>
  ) : (
    <Link href={href} prefetch={false} className={className} onClick={onClick}>
      {children}
    </Link>
  );
}
