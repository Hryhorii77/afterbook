import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarketsFooter } from '../app/components/markets/MarketsFooter';
import { isActiveTab, NAV_TAB_HREFS } from '../app/components/layout/navTabs';
import { STOCKS } from '../lib/stocks/tokens';
import { en } from '../lib/i18n/en';

// 2026-12-10 (owner): each footer links the terms once (the "Terms" link in its row; the disclaimer sentence doesn't
// repeat it), and the More tab is the current one on /terms.

/** Any link to the terms page, however it is written: a quoted or braced path, a full afterbook.app URL, or TERMS_PATH. */
const TERMS_LINK = /href=\{?\s*(?:["'`](?:https:\/\/(?:www\.)?afterbook\.app)?\/terms\/?["'`]|TERMS_PATH)/g;

describe('terms in the footers', () => {
  it('the Markets and stock-page footer, rendered, links /terms exactly once', () => {
    const html = renderToStaticMarkup(createElement(MarketsFooter, { activeStock: STOCKS[0] }));
    expect(html.match(TERMS_LINK)).toHaveLength(1);
    expect(html).toContain('Not for US persons or sanctioned places.');
  });

  // TradeHome is a client component with the wallet behind it, so its footer is checked in the source.
  it("the Trade home's footer links /terms exactly once", () => {
    const code = readFileSync(new URL('../app/components/home/TradeHome.tsx', import.meta.url), 'utf8');
    const start = code.indexOf('<footer');
    const end = code.indexOf('</footer>', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const footer = code.slice(start, end);
    expect(footer.match(TERMS_LINK)).toHaveLength(1);
    expect(footer).toContain('{text.legal}');
    expect(en.home.legal).toContain('Not for US persons or sanctioned places.');
  });

  it('the link pattern catches every way of writing it', () => {
    for (const s of ['href="/terms"', "href={'/terms'}", 'href={`/terms`}', 'href="https://afterbook.app/terms"', 'href={TERMS_PATH}']) expect(s.match(TERMS_LINK)).toHaveLength(1);
  });
});

describe('the current tab', () => {
  const active = (path: string) => NAV_TAB_HREFS.filter((t) => isActiveTab(t, path));

  it('More, and only More, on /terms', () => {
    expect(active('/terms')).toEqual(['/more']);
  });

  it('the other tabs still pick their own pages', () => {
    expect(active('/')).toEqual(['/']);
    expect(active('/NVDAc')).toEqual(['/markets']);
    expect(active('/today')).toEqual(['/markets']);
    expect(active('/borrow')).toEqual(['/borrow']);
    expect(active('/agents')).toEqual(['/more']);
    expect(active('/portfolio')).toEqual(['/portfolio']);
  });

  it('the header and the phone bar both mark the current tab with isActiveTab', () => {
    const header = readFileSync(new URL('../app/components/layout/SiteHeader.tsx', import.meta.url), 'utf8');
    expect(header.match(/aria-current=\{isActiveTab\(t\.href, pathname\) \? 'page' : undefined\}/g)).toHaveLength(2);
    expect(header).toMatch(/const TABS = NAV_TAB_HREFS\.map\(/);
    expect(header).toMatch(/Record<NavTabHref, /);
  });
});
