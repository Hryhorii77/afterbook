// /openapi.json (2026-12-21): the paid x402 routes for agent directories such as x402scan, built in lib/agent/openapi.ts
// from the same lists as /AGENTS.md and the Bazaar listing. Static: no Redis, no chain read.
import { buildOpenApi } from '@/lib/agent/openapi';

export const dynamic = 'force-static';

export function GET() {
  return new Response(JSON.stringify(buildOpenApi(), null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'access-control-allow-origin': '*',
    },
  });
}
