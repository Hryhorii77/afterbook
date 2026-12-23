// /openapi.json (2026-12-21): the paid x402 routes as an OpenAPI 3.1 document, the format x402scan and other agent
// directories read to list a server (x402scan's "Become Discoverable" spec: info.x-guidance, and per paid operation
// x-payment-info and a 402 response). Built from the same lists as /AGENTS.md and the Bazaar listing
// (lib/server/x402Routes.ts for parameters and example answers, lib/agent/agentDirectory.ts for prices and wording), so
// the three can't disagree. Static: no Redis, no chain read.
import { PAID } from './agentDirectory';
import { SITE } from './agentsMd';
import { CONTACT_EMAIL } from '../legal/terms';
import { X402_DISCOVERY, x402Path, type ParamSchema, type X402Route } from '../server/x402Routes';

type JsonSchema = Record<string, unknown>;

/** A JSON schema for an example answer: its shape, with the example kept for agents to read. Arrays take the shape of
 *  their first item; an empty array is an array of anything. A sketch for directory listings, not a contract: a field
 *  the example leaves out isn't listed, so the schema never says additionalProperties: false or which fields are
 *  required, and the 200's description says so. One example can't show that a field is always null or always whole, so a
 *  null is anything and a number is any number. AGENTS.md is the reference for the answers. */
export function schemaOf(value: unknown): JsonSchema {
  if (value === null) return {};
  if (Array.isArray(value)) return value.length ? { type: 'array', items: schemaOf(value[0]) } : { type: 'array' };
  switch (typeof value) {
    case 'string':
      return { type: 'string' };
    case 'number':
      return { type: 'number' };
    case 'boolean':
      return { type: 'boolean' };
    case 'object': {
      const entries = Object.entries(value as Record<string, unknown>);
      return { type: 'object', properties: Object.fromEntries(entries.map(([k, v]) => [k, schemaOf(v)])) };
    }
    default:
      return {};
  }
}

/** The price as OpenAPI x-payment-info wants it: decimal USD as a string ('$0.05' -> '0.050000'). */
export function priceAmount(price: string): string {
  const n = Number(price.replace(/^\$/, ''));
  if (!Number.isFinite(n) || n <= 0) throw new Error(`bad x402 price: ${price}`);
  return n.toFixed(6);
}

const param = (name: string, schema: ParamSchema, required: boolean) => {
  const { description, ...rest } = schema;
  return { name, in: 'query', required, ...(description ? { description } : {}), schema: rest };
};

function operation(route: X402Route) {
  const d = X402_DISCOVERY[route];
  const paid = PAID.find((p) => p.route === x402Path(route));
  if (!paid) throw new Error(`no price for x402 route ${route}`);
  return {
    get: {
      operationId: route.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()),
      summary: paid.does,
      tags: d.tags,
      'x-payment-info': {
        price: { mode: 'fixed', currency: 'USD', amount: priceAmount(paid.price) },
        protocols: [{ x402: {} }],
      },
      parameters: Object.entries(d.properties as Record<string, ParamSchema>).map(([k, s]) => param(k, s, (d.required as string[]).includes(k))),
      responses: {
        '200': {
          description:
            'The answer (only a successful answer is charged). The schema is sketched from one example answer, not a strict contract: an answer may carry fields it leaves out, arrays may hold items of other shapes, and a field may be null when there is nothing to give. AGENTS.md describes every field.',
          content: { 'application/json': { schema: schemaOf(d.output), example: d.output } },
        },
        '400': { description: 'A bad parameter: says what is wrong, before any payment is asked for (charged: false)' },
        '402': { description: 'Payment Required: the PAYMENT-REQUIRED header (base64 JSON, x402 v2) holds the price in USDC on Base and payTo' },
      },
    },
  };
}

export function buildOpenApi() {
  const routes = Object.keys(X402_DISCOVERY) as X402Route[];
  return {
    openapi: '3.1.0',
    info: {
      title: 'Afterbook',
      version: '1.0.0',
      // The mailbox already public on /terms (owner, 2026-12-22): x402scan verifies who owns a listing by it.
      contact: { name: 'Afterbook', url: `${SITE}/terms`, email: CONTACT_EMAIL },
      description:
        'Prices, gaps and checked trades for Coinbase’s tokenized stocks on Base: the onchain price against the real stock, pool depth, trade plans and swaps the paying wallet signs itself.',
      'x-guidance':
        `Every paid route is a GET with its inputs as query parameters, paid over x402 in USDC on Base. Call it once without payment to read the 402 challenge, then pay. A bad parameter gets a free 400 before any payment. Symbols are the tokens' onchain symbols ending in c (NVDAc, AAPLc). Afterbook never signs or sends a transaction. Full guide: ${SITE}/AGENTS.md`,
    },
    servers: [{ url: SITE }],
    externalDocs: { description: 'AGENTS.md: every route, its parameters and answers (the reference; the schemas here are sketches)', url: `${SITE}/AGENTS.md` },
    paths: Object.fromEntries(routes.map((r) => [x402Path(r), operation(r)])),
  };
}
