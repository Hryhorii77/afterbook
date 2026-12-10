import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// 2026-12-10 (owner): each footer links the terms once (the "Terms" link in its row; the disclaimer sentence doesn't
// repeat it), and the More tab is active on /terms. Text checks on the source: the header and footers pull in the
// wallet and React client code, which these offline tests don't render.
const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const footerOf = (code: string) => code.slice(code.indexOf('<footer'), code.indexOf('</footer>'));

describe('terms in the footers and the header', () => {
  it.each(['app/components/home/TradeHome.tsx', 'app/components/markets/MarketsFooter.tsx'])('%s links /terms exactly once', (path) => {
    const footer = footerOf(src(path));
    expect(footer.length).toBeGreaterThan(0);
    expect(footer.match(/href="\/terms"/g)).toHaveLength(1);
    expect(footer).toContain('Not for US persons or sanctioned places.');
  });

  it('the More tab is active on /terms', () => {
    expect(src('app/components/layout/SiteHeader.tsx')).toMatch(/href: '\/more',[\s\S]*?also: \(p\) =>[^\n]*p\.startsWith\('\/terms'\)/);
  });
});
