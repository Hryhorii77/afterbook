// The one sentence every eligibility box says (2026-12-09, owner): trade, plan, basket, rule, saved plan, memestock,
// Borrow and Lend. It matches the conditions in /terms ("Who may use it"), so ticking it confirms the same thing
// everywhere. `action` is what the panel does; `extra` is the panel's own risk ("can go to zero", "is sold if…").
// The terms open in a new tab, so following the link doesn't lose what the person typed in the panel.
// The Basis Tilt enrollment box (BasketPanel.tsx) still has its own wording: switch it to this before enrollments reopen.
import type { ReactNode } from 'react';
import { TERMS_PATH } from '@/lib/legal/terms';

export function EligibilityText({ action = 'trade tokenized stocks', extra }: { action?: string; extra?: ReactNode }) {
  // One span: the label is a flex row (box, then text), so loose text and the link would become separate columns.
  return (
    <span>
      I am 18 or older; not a US person and not in the US or its territories; not on a sanctions list, not acting for anyone who is, and not
      in a sanctioned country or region; and allowed under my local law to {action}
      {extra ? <>. I understand {extra}</> : null}. I accept the{' '}
      <a href={TERMS_PATH} target="_blank" rel="noopener noreferrer" className="emph-link">
        terms
      </a>
      .
    </span>
  );
}
