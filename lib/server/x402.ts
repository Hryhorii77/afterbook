import { x402ResourceServer } from '@x402/next';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { createFacilitatorConfig } from '@coinbase/x402';
import { bazaarResourceServerExtension } from '@x402/extensions/bazaar';
import { builderCodeResourceServerExtension } from '@x402/extensions/builder-code';
import { recordSettlement } from './x402Ledger';
import { sharedSupported } from './x402Supported';

// Machine-payable tier for agents: x402 settles via the facilitator (CDP's
// hosted service, confirmed to default to the real mainnet endpoint
// api.cdp.coinbase.com, not the testnet-only x402.org/facilitator shown in
// generic quick-starts), never by this app signing anything. CDP_API_KEY_ID/
// SECRET authenticate this server to Coinbase's facilitator API — platform
// credentials, not a blockchain key. The only on-chain fact this app
// supplies is where payment should land.
const CDP_API_KEY_ID = process.env.CDP_API_KEY_ID;
const CDP_API_KEY_SECRET = process.env.CDP_API_KEY_SECRET;
export const X402_PAYOUT_ADDRESS = process.env.X402_PAYOUT_ADDRESS as `0x${string}` | undefined;

const BASE_MAINNET_CAIP2 = 'eip155:8453';

export const x402Configured = Boolean(CDP_API_KEY_ID && CDP_API_KEY_SECRET && X402_PAYOUT_ADDRESS);

/** The facilitator client: Coinbase's, except that "which payments do you support" is shared by the routes in
 *  this instance and retried on any failure or a read over 8 s (lib/server/x402Supported.ts). verify and settle are the
 *  library's own, never retried. */
class SharedSupportedFacilitatorClient extends HTTPFacilitatorClient {
  override getSupported() {
    return sharedSupported(() => super.getSupported());
  }
}

/** Only call when x402Configured is true — callers gate on that at module
 *  load so an unconfigured deploy serves a clean 503 instead of this
 *  throwing or silently running unpriced.
 *
 *  A new server for each route, never one shared (2026-12-21): the library clears a server's list of supported
 *  payments before each fetch, so with one shared server a single route's failed fetch made every other route
 *  answer 500 ("Facilitator does not support exact on eip155:8453") until something fetched it again. Each
 *  route's withX402 retries its own start-up on the next request; the facilitator's answer itself is shared. */
export function getX402Server(): x402ResourceServer {
  const facilitatorClient = new SharedSupportedFacilitatorClient(createFacilitatorConfig(CDP_API_KEY_ID, CDP_API_KEY_SECRET));
  // Bazaar discovery (2026-11-25): routes declare their inputs and an example output (lib/server/x402Discovery.ts) so
  // the facilitator can list them where agents search for paid services.
  return (
    new x402ResourceServer(facilitatorClient)
      .register(BASE_MAINNET_CAIP2, new ExactEvmScheme())
      .registerExtension(bazaarResourceServerExtension)
      // The builder-code extension each route declares (lib/server/x402Discovery.ts): Afterbook's code on settlements.
      .registerExtension(builderCodeResourceServerExtension)
      // Every settled payment, once, for /traction's paid-call count (lib/server/x402Ledger.ts). Never throws:
      // an error here must not fail a call that was already paid.
      .onAfterSettle(recordSettlement)
  );
}

export const X402_NETWORK = BASE_MAINNET_CAIP2;
// The prices live in x402Prices.ts (no packages, no env) so /AGENTS.md's generator can read them.
export { X402_PRICE, X402_PRICE_PREMIUM } from './x402Prices';
