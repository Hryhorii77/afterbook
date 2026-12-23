import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

import { BasketPicker } from '../app/components/baskets/BasketPicker';
import { BasketRunContext } from '../app/components/baskets/BasketRun';

// Loading another basket replaces the buy and sell panels, so nothing in the picker may work during a trade.
const render = (running: boolean) => {
  const value = { running, setRunning: () => {}, loading: false, setLoading: () => {} };
  const picker = createElement(BasketPicker, {
    symbols: ['NVDAc', 'AAPLc', 'METAc'].map((symbol) => ({ symbol, thin: false })),
    initial: [{ symbol: 'NVDAc', weightPct: 50 }, { symbol: 'AAPLc', weightPct: 50 }],
  });
  const html = renderToStaticMarkup(createElement(BasketRunContext.Provider, { value }, picker));
  const controls = html.match(/<(button|input)\b[^>]*>/g) ?? [];
  return { html, total: controls.length, locked: controls.filter((c) => /\sdisabled=""/.test(c)).length };
};

describe('the basket picker during a trade', () => {
  it('locks every control and says why', () => {
    const r = render(true);
    expect(r.total).toBe(7); // three stocks, two weights, two buttons
    expect(r.locked).toBe(7);
    expect(r.html).toContain('You can change the basket once it finishes');
  });

  it('is free otherwise', () => {
    const r = render(false);
    expect([r.total, r.locked]).toEqual([7, 0]);
  });
});
