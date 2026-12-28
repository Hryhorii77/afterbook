import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renamePopupButton } from '../lib/wallet/popupButton';

const sheet = (message: string, button: string) => {
  const text = { nodeValue: button };
  const b = { firstChild: text, textContent: button };
  renamePopupButton({ querySelectorAll: (s) => (s.endsWith('content-message') ? [{ firstChild: null, textContent: message }] : s.endsWith('button-primary') ? [b] : []) });
  return text.nodeValue;
};

describe("Base Account's blocked-window sheet", () => {
  it('says Continue instead of Try again, on that sheet only', () => {
    expect(sheet('This action requires your permission to open a new window.', 'Try again')).toBe('Continue');
    expect(sheet('Something else happened.', 'Try again')).toBe('Try again');
    expect(sheet('This action requires your permission to open a new window.', 'Confirm')).toBe('Confirm');
  });
  it('the SDK still has the texts and classes this looks for', () => {
    const at = (p: string) => readFileSync(`node_modules/@base-org/account/dist/${p}`, 'utf8');
    expect(at('util/web.js')).toContain("POPUP_BLOCKED_MESSAGE = 'This action requires your permission to open a new window.'");
    expect(at('util/web.js')).toContain("text: 'Try again'");
    expect(at('ui/Dialog/index.js')).toContain("'-base-acc-sdk-css-reset'");
    for (const c of ['content-message', 'button-primary']) expect(at('ui/Dialog/Dialog.js')).toContain(`-base-acc-sdk-dialog-instance-${c}`);
  });
});
