import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { hasSimple, modeCookie, parseMode, shownMode } from '../lib/mode';
import { GET } from '../app/simple/route';

// 2026-12-26: Simple is a preview until plan task 10. Nobody sees it without asking for it.
describe('Simple and Pro', () => {
  it('no cookie, or a broken one, is not in the preview: Pro, no switch', () => {
    expect([undefined, null, '', 'Simple', '1', 'simple', 'pro'].map(parseMode)).toEqual([null, null, null, null, null, 'simple', 'pro']);
    expect(shownMode(null, '/')).toBe('pro');
  });
  it('Simple only on pages that have it: a Pro or agent link opens as sent', () => {
    expect(shownMode('simple', '/')).toBe('simple');
    for (const p of ['/markets', '/NVDAc', '/plan/abc', '/borrow', '/agents', '/terms']) expect(hasSimple(p) || shownMode('simple', p) === 'simple', p).toBe(false);
    expect(shownMode('pro', '/')).toBe('pro');
  });
  it('a year-long cookie, secure on the live site', () => {
    expect(modeCookie('pro', true)).toBe('afterbook-mode=pro; path=/; max-age=31536000; samesite=lax; secure');
  });
  it('/simple turns the preview on, /simple?off removes it, both go to our own home page', () => {
    const on = GET(new NextRequest('https://afterbook.app/simple'));
    const off = GET(new NextRequest('https://afterbook.app/simple?off'));
    for (const r of [on, off]) expect([r.status, r.headers.get('location'), r.headers.get('x-robots-tag')]).toEqual([307, '/', 'noindex']);
    expect(on.cookies.get('afterbook-mode')?.value).toBe('simple');
    expect(off.headers.get('set-cookie')).toMatch(/afterbook-mode=;.*Max-Age=0/);
  });
});
