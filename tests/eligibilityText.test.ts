import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EligibilityText } from '../app/components/ui/EligibilityText';

// The one sentence every trade, borrow and lend box says (2026-12-09): it must keep covering each condition in /terms'
// "Who may use it" and link to the terms, whatever a panel passes in.
const text = (props: Parameters<typeof EligibilityText>[0] = {}) => renderToStaticMarkup(createElement(EligibilityText, props));

describe('EligibilityText', () => {
  it('covers every condition and links to /terms in a new tab', () => {
    const html = text();
    for (const part of ['18 or older', 'not a US person', 'not in the US or its territories', 'not on a sanctions list', 'not acting for anyone who is', 'not in a sanctioned country or region', 'allowed under my local law to trade tokenized stocks', 'I accept the'])
      expect(html).toContain(part);
    expect(html).toMatch(/<a href="\/terms" target="_blank" rel="noopener noreferrer"[^>]*>terms<\/a>/);
  });

  it("keeps a panel's own action and risk", () => {
    const html = text({ action: 'lend USDC in Aave', extra: 'I can lose part of what I lend' });
    expect(html).toContain('allowed under my local law to lend USDC in Aave. I understand I can lose part of what I lend. I accept the');
  });
});
