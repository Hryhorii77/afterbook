import { describe, expect, it } from 'vitest';
import sitemap from '../app/sitemap';
import { buildAgentsMd, buildLlmsTxt } from '../lib/agent/agentsMd';
import { TERMS_PATH, TERMS_UPDATED, TERMS_VERSIONS } from '../lib/legal/terms';
import { AGENT_DECLARATION_TTL_S, SHARE_SNAPSHOT_TTL_S, SWAP_RECORD_TTL_S, days } from '../lib/legal/retention';

// /terms (2026-12-09): the page states retention periods from lib/legal/retention.ts, which the stores read too, and
// its date drives the sitemap. These pin what the terms promise, so changing a number is a deliberate act.
describe('terms of use', () => {
  it('the newest version is the page date', () => {
    expect(TERMS_VERSIONS[0].date).toBe(TERMS_UPDATED);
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
  });
});
