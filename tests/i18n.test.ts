import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { en } from '../lib/i18n/en';
import { uk, ukNextOpen, ukPlural } from '../lib/i18n/uk';
import { isTranslated, langCookie, LANG_INFO, LANGS, parseLang, type Lang } from '../lib/i18n/lang';
import { LangProvider } from '../app/components/layout/Lang';
import { ConnectPill } from '../app/components/layout/ConnectPill';

// 2026-12-26: English and Ukrainian texts. The build already refuses a missing key; these catch what a type can't.
type Leaf = string | ((...args: never[]) => string);
const leaves = (o: object, path = ''): [string, Leaf][] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? leaves(v, `${path}${k}.`) : [[`${path}${k}`, v] as [string, Leaf]]));

describe('texts', () => {
  it('the same keys in both languages, nothing extra', () => expect(leaves(uk).map(([k]) => k)).toEqual(leaves(en).map(([k]) => k)));

  it('every Ukrainian text is Ukrainian: Cyrillic, with no Russian-only letters', () => {
    for (const [key, v] of leaves(uk)) {
      if (typeof v !== 'string' || key === 'mode.pro' || key === 'mode.simple') continue; // Pro and Light are names
      expect(v, key).toMatch(/[а-яіїєґ]/i);
      expect(v, key).not.toMatch(/[ыэъё]/i);
    }
  });

  it('texts with values in them show the values', () => {
    for (const t of [en, uk]) {
      expect(t.home.buyStock('NVDA')).toContain('NVDA');
      expect(t.home.details('NVDA')).toContain('NVDA');
      expect(t.home.lendRate('4.2')).toContain('4.2%');
      expect(t.home.seeAll(41)).toContain('41');
      expect(t.home.intro(38)).toContain('38');
      expect(t.home.marketOpen('14:35')).toContain('14:35');
      expect(t.home.tickBox('NVDA', true)).not.toBe(t.home.tickBox('NVDA', false)); // a stock with no market can only be sold
      expect(t.bell.button(true)).not.toBe(t.bell.button(false));
      expect(new Set([0, 5, 120].map(t.bell.ago)).size).toBe(3);
    }
  });

  it('when the market opens, in New York time, winter and summer', () => {
    expect(ukNextOpen('2026-12-28T14:30:00.000Z')).toBe('пн, 09:30 за Нью-Йорком');
    expect(ukNextOpen('2027-07-01T13:30:00.000Z')).toBe('чт, 09:30 за Нью-Йорком');
    expect(uk.home.marketShut('closed-weekend', '2026-12-28T14:30:00.000Z')).toBe('Біржа США: вихідні, біржа закрита · відкриття пн, 09:30 за Нью-Йорком');
    expect(en.home.marketShut('closed-weekend', '2026-12-28T14:30:00.000Z')).toBe('US stock market: weekend — cash market closed · opens Mon 9:30 AM ET');
  });

  it('Ukrainian plurals', () => {
    const say = (n: number) => ukPlural(n, 'акція', 'акції', 'акцій');
    expect([1, 2, 5, 11, 12, 21, 38, 42, 111].map(say)).toEqual(['акція', 'акції', 'акцій', 'акцій', 'акцій', 'акція', 'акцій', 'акції', 'акцій']);
  });
});

describe('the choice', () => {
  it('English unless Ukrainian was picked', () => {
    expect([undefined, null, '', 'ru', 'UK', 'en', 'uk'].map(parseLang)).toEqual(['en', 'en', 'en', 'en', 'en', 'en', 'uk']);
  });
  it('every language has its own name and a real locale for dates', () => {
    expect(LANGS.map((l) => LANG_INFO[l].name)).toEqual(['English', 'Українська']);
    expect(Intl.DateTimeFormat.supportedLocalesOf(LANGS.map((l) => LANG_INFO[l].locale))).toHaveLength(LANGS.length);
  });
  it('a year-long cookie, secure on the live site', () => {
    expect(langCookie('uk', true)).toBe('afterbook-lang=uk; path=/; max-age=31536000; samesite=lax; secure');
    expect(langCookie('en', false)).not.toContain('secure');
  });
  it("the server's HTML is already in the chosen language, English with no provider", () => {
    const pill = createElement(ConnectPill);
    const html = (initial: Lang) => renderToStaticMarkup(createElement(LangProvider, { initial, children: pill }));
    expect(html('uk')).toContain('Підключити');
    expect(html('uk')).toContain('lang="uk"');
    expect(html('en')).toContain('Connect wallet');
    expect(renderToStaticMarkup(pill)).toContain('Connect wallet');
  });
  it('only the home page and Simple count as translated', () => expect(['/', '/simple/NVDAc', '/history', '/markets', '/NVDAc'].map(isTranslated)).toEqual([true, true, true, false, false]));
});
