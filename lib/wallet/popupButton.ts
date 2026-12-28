// Base Account's own "wants to continue" sheet, shown when the browser blocks its window because the swap checks ran
// between the tap and the window (every trade on an iPhone). Its button says "Try again", which reads as if something
// failed (owner, 2026-12-28); it is only the next step, so here it says "Continue". The SDK has no option for the text.
// Only the words on that one button change: what it does stays the SDK's. If the SDK's texts change, nothing happens.
const ROOT = '.-base-acc-sdk-css-reset';

interface Sheet {
  querySelectorAll(selector: string): ArrayLike<{ textContent: string | null; firstChild: { nodeValue: string | null } | null }>;
}

/** "Try again" on the blocked-window sheet becomes "Continue"; any other sheet of the SDK is left alone. The text
 *  node is changed, not replaced: the SDK's own renderer still holds it and draws the sheet again as it opens. */
export function renamePopupButton(root: Sheet): void {
  const messages = Array.from(root.querySelectorAll('.-base-acc-sdk-dialog-instance-content-message'));
  if (!messages.some((m) => m.textContent?.includes('open a new window'))) return;
  for (const b of Array.from(root.querySelectorAll('.-base-acc-sdk-dialog-instance-button-primary'))) if (b.firstChild && b.textContent === 'Try again') b.firstChild.nodeValue = 'Continue';
}

let watching = false;

/** Watches for the sheet, once per page: the SDK adds its root to the body the first time it needs one, and keeps it. */
export function watchPopupButton(): void {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  const follow = (root: Element) => {
    renamePopupButton(root);
    new MutationObserver(() => renamePopupButton(root)).observe(root, { childList: true, subtree: true });
  };
  const there = document.querySelector(ROOT);
  if (there) return follow(there);
  const body = new MutationObserver(() => {
    const root = document.querySelector(ROOT);
    if (!root) return;
    body.disconnect();
    follow(root);
  });
  body.observe(document.body, { childList: true });
}
