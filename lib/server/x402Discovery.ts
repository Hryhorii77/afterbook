// Bazaar discovery for the paid x402 routes (2026-11-25, for agent traction): each route declares what it takes and
// an example of what it returns, so Coinbase's facilitator can catalog it in the x402 Bazaar, where agents search for
// services to pay (the method, GET, is filled in by the server extension). Listing metadata only: it changes no price, payee, check or answer. A route is catalogued once a
// payment for it is settled through the facilitator.
import { declareDiscoveryExtension } from '@x402/extensions/bazaar';
import { BUILDER_CODE as BUILDER_CODE_EXTENSION, declareBuilderCodeExtension } from '@x402/extensions/builder-code';
import { BUILDER_CODE } from '../wallet/builderCode';
import { X402_DISCOVERY, x402Path, type RouteDiscovery, type X402Route } from './x402Routes';

// The parameters, examples and answers live in x402Routes.ts (plain data, also printed in /AGENTS.md).
export { X402_DISCOVERY, x402Path, type X402Route } from './x402Routes';

const SERVICE = { serviceName: 'Afterbook', iconUrl: 'https://afterbook.app/icon1.png', mimeType: 'application/json' } as const;
const BASE_TAGS = ['tokenized-stocks', 'base', 'coinbase'];

function discoverable(d: RouteDiscovery) {
  return {
    ...SERVICE,
    tags: [...BASE_TAGS, ...d.tags],
    extensions: {
      ...declareDiscoveryExtension({ input: d.input, inputSchema: { properties: d.properties, required: d.required }, output: { example: d.output } }),
      // Afterbook's Builder Code as the app code (2026-12-21): the payer's x402 client copies it into its payment, and
      // the facilitator appends it to the settlement transaction's calldata (ERC-8021 schema 2, next to its own code)
      // so the payment is attributed to Afterbook onchain. Metadata only: no price, payee or check changes.
      [BUILDER_CODE_EXTENSION]: declareBuilderCodeExtension(BUILDER_CODE),
    },
  };
}

/** The route config fields that list `route` in the x402 Bazaar: spread into withX402's config. */
export const bazaarListing = (route: X402Route) => discoverable(X402_DISCOVERY[route]);

/** withX402's routes argument in the keyed form: the route's own fixed path, so the Bazaar lists that path rather
 *  than a wildcard. The key MUST match the request path: x402 answers "no payment required" for a path no key
 *  matches, so a wrong key would make the route free (tests/x402Discovery.test.ts checks every route). */
export function x402Route<C extends object>(route: X402Route, config: C): Record<string, C> {
  return { [x402Path(route)]: config };
}
