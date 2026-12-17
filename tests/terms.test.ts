import { describe, expect, it } from 'vitest';
import sitemap from '../app/sitemap';
import { buildAgentsMd, buildLlmsTxt } from '../lib/agent/agentsMd';
import { TERMS_PATH, TERMS_UPDATED, TERMS_VERSIONS } from '../lib/legal/terms';
import { readFileSync } from 'node:fs';
import { AGENT_DECLARATION_TTL_S, AGENT_PENDING_MAX_MIN, API_KEY_TTL_S, CLICK_LOG_MAX_ENTRIES, PLAN_FILLS_TTL_S, SHARE_SNAPSHOT_TTL_S, SWAP_RECORD_TTL_S, days } from '../lib/legal/retention';

const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// /terms (2026-12-09): the page states retention periods from lib/legal/retention.ts, which the stores read too, and
// its date drives the sitemap. These pin what the terms promise, so changing a number is a deliberate act.
describe('terms of use', () => {
  it('the newest version is the page date', () => {
    expect(TERMS_VERSIONS.at(-1)!.date).toBe(TERMS_UPDATED);
    expect(TERMS_UPDATED).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('the sitemap lists /terms with its own date, not the build time', () => {
    const entry = sitemap().find((e) => e.url.endsWith(TERMS_PATH));
    expect(entry?.lastModified).toEqual(new Date(TERMS_UPDATED));
  });

  it('agents find the terms in AGENTS.md and llms.txt', () => {
    expect(buildAgentsMd()).toContain('/terms');
    expect(buildLlmsTxt()).toContain('/terms');
  });

  it('retention the terms state', () => {
    expect(days(SWAP_RECORD_TTL_S)).toBe(400);
    expect(days(AGENT_DECLARATION_TTL_S)).toBe(400);
    expect(days(SHARE_SNAPSHOT_TTL_S)).toBe(30);
    expect(days(PLAN_FILLS_TTL_S)).toBe(8);
    expect(days(API_KEY_TTL_S)).toBe(365);
    expect(AGENT_PENDING_MAX_MIN).toBe(90);
    expect(CLICK_LOG_MAX_ENTRIES).toBe(10_000);
  });

  // The terms can't drift only if the stores take their periods from the same file, not a number of their own.
  // A text check: it would miss an aliased import (`import { X as Y }`), so keep the plain names.
  it.each([
    ['lib/swap/swapLog.ts', ['SWAP_RECORD_TTL_S', 'PLAN_FILLS_TTL_S'], /const TTL_S = SWAP_RECORD_TTL_S;/],
    ['lib/share/shareSnapshot.ts', ['SHARE_SNAPSHOT_TTL_S'], /const TTL_SECONDS = SHARE_SNAPSHOT_TTL_S;/],
    ['lib/server/clicks.ts', ['CLICK_LOG_MAX_ENTRIES'], /const MAX_LOG_ENTRIES = CLICK_LOG_MAX_ENTRIES;/],
    ['app/api/v1/x402/trade/route.ts', ['AGENT_DECLARATION_TTL_S'], /\.expire\(decl, AGENT_DECLARATION_TTL_S\)/],
    ['lib/server/apiKeys.ts', ['API_KEY_TTL_S'], /ex: API_KEY_TTL_S/],
    ['lib/swap/agentSwapIndex.ts', ['AGENT_PENDING_MAX_MIN'], /const GIVE_UP_MS = AGENT_PENDING_MAX_MIN \* 60_000;/],
  ])('%s reads its retention from lib/legal/retention.ts', (path, names, use) => {
    const code = src(path);
    for (const n of names) expect(code).toMatch(new RegExp(`import \\{[^}]*\\b${n}\\b[^}]*\\} from '(\\.\\./legal|@/lib/legal)/retention'`));
    expect(code).toMatch(use);
    expect(code).not.toMatch(/\b(400|30|8|365) \* (24|DAY)/);
  });
});

// 2026-12-11 (owner): the site's X links go to the project's account, never the owner's personal one.
describe('contacts', () => {
  it('/terms shows CONTACT_EMAIL as a mailto link', () => {
    expect(src('app/(light)/terms/page.tsx')).toMatch(/href=\{`mailto:\$\{CONTACT_EMAIL\}`\}>\s*\{CONTACT_EMAIL\}/);
  });
  for (const p of ['app/(light)/terms/page.tsx', 'app/components/home/TradeHome.tsx', 'app/components/markets/MarketsFooter.tsx']) {
    it(`${p} links @afterbookapp and not the personal account`, () => {
      expect(src(p)).toContain('https://x.com/afterbookapp');
      expect(src(p)).not.toMatch(/(?:x|twitter)\.com\/hryhorii77/i);
      expect(src(p)).not.toMatch(/@hryhorii77/i);
    });
  }
});
