import { describe, expect, it } from 'vitest';
import { encodeBuilderCodeSuffix, parseBuilderCodeSuffixFromCalldata } from '@x402/extensions/builder-code';
import { X402_DISCOVERY, bazaarListing, type X402Route } from '../lib/server/x402Discovery';
import { BUILDER_CODE } from '../lib/wallet/builderCode';

// Afterbook's Builder Code on every x402 settlement (2026-12-21): each paid route declares it as the app code, and
// the facilitator appends it to the settlement calldata next to its own ('cdp_facil1', read from the Dec 21 settlements).
describe('x402 builder code', () => {
  it("every paid route declares Afterbook's code as the app code, and only that", () => {
    for (const route of Object.keys(X402_DISCOVERY) as X402Route[]) {
      expect(bazaarListing(route).extensions['builder-code'].info).toEqual({ a: BUILDER_CODE });
    }
  });

  it('keeps the Bazaar listing next to it', () => {
    for (const route of Object.keys(X402_DISCOVERY) as X402Route[]) expect((bazaarListing(route).extensions as Record<string, unknown>).bazaar).toBeDefined();
  });

  it('round-trips as the facilitator would write it', () => {
    const suffix = encodeBuilderCodeSuffix({ a: BUILDER_CODE, w: 'cdp_facil1' });
    expect(parseBuilderCodeSuffixFromCalldata(`0xe3ee160e${'00'.repeat(32)}${suffix.slice(2)}`)).toMatchObject({ a: BUILDER_CODE, w: 'cdp_facil1' });
  });
});
