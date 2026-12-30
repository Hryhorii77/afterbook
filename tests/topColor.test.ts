import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PAGE_BG, THEME_INIT_SCRIPT, mixHex } from '@/app/components/layout/theme';

const css = readFileSync('app/styles/tokens.css', 'utf8');
const [dark, light] = css.split(":root[data-theme='light']");
const token = (part: string, name: string) => part.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))?.[1];

describe('the strip behind the clock', () => {
  it('has the page background of each theme, also before the page is up', () => {
    expect([token(dark, 'bg'), token(light, 'bg')]).toEqual([PAGE_BG.dark, PAGE_BG.light]);
    for (const c of Object.values(PAGE_BG)) expect(THEME_INIT_SCRIPT).toContain(c);
  });
  it('can read every tab colour: six digits, in both themes', () => {
    for (const part of [dark, light]) for (const tab of ['home', 'stocks', 'history']) expect(token(part, `tab-${tab}-top`)).toBeTruthy();
  });
  it('fades to the page background with the gradient, and stays there', () => {
    expect(mixHex('#4b2f94', '#121214', 0)).toBe('#4b2f94');
    expect(mixHex('#4b2f94', '#121214', 0.5)).toBe('#2f2154');
    expect(mixHex('#4b2f94', '#121214', 3)).toBe('#121214');
    expect(mixHex('#4b2f94', '#121214', -0.4)).toBe('#4b2f94'); // pulled down past the top
  });
});
