import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Every paid data route holds each caller to a per-IP limit before any read (2026-12-02, review of #254): the handler
// runs after the payment is verified and before it settles, so one signed payment sent many times at once could
// otherwise run many chain reads. Requests with an unknown parameter stop at the 400 right after the limit, so this
// counts requests without a chain read. The payment layer is stubbed to call the handler.
vi.mock('server-only', () => ({}));
vi.mock('@x402/next', () => ({ withX402: (h: unknown) => h }));
// The free precheck before the paywall is tested on its own (tests/x402Precheck.test.ts); here the handler's own
// checks and limit are under test, so it lets every call through.
vi.mock('../lib/server/x402Precheck', () => ({ withPrecheck: (_route: string, paid: unknown) => paid }));
vi.mock('../lib/server/x402', () => ({
  x402Configured: true,
  getX402Server: () => ({}),
  X402_PAYOUT_ADDRESS: '0x0000000000000000000000000000000000000001',
  X402_NETWORK: 'eip155:8453',
  X402_PRICE: '$0.02',
  X402_PRICE_PREMIUM: '$0.05',
}));

type Get = (r: NextRequest) => Promise<Response>;
const ROUTES: Record<string, () => Promise<{ GET: Get }>> = {
  tape: () => import('../app/api/v1/x402/tape/route'),
  quote: () => import('../app/api/v1/x402/quote/route'),
  'execute-link': () => import('../app/api/v1/x402/execute-link/route'),
  history: () => import('../app/api/v1/x402/history/route'),
  'lp-range': () => import('../app/api/v1/x402/lp-range/route'),
  'liquidation-capacity': () => import('../app/api/v1/x402/liquidation-capacity/route'),
  'open-gaps': () => import('../app/api/v1/x402/open-gaps/route'),
  'gap-alerts': () => import('../app/api/v1/x402/gap-alerts/route'),
};
const LIMIT: Record<string, number> = { tape: 60, quote: 60, 'execute-link': 60, history: 10, 'lp-range': 10, 'liquidation-capacity': 10, 'open-gaps': 10, 'gap-alerts': 10 };

describe('per-caller limits on the paid data routes', () => {
  for (const [route, load] of Object.entries(ROUTES)) {
    it(`${route}: ${LIMIT[route]} a minute per IP, then 429 with Retry-After; another caller is not held up`, async () => {
      const { GET } = await load();
      const req = (ip: string) => new NextRequest(`https://afterbook.app/api/v1/x402/${route}?zz=1`, { headers: { 'x-forwarded-for': ip } });
      const ip = `203.0.113.${route.length}`;
      for (let i = 0; i < LIMIT[route]; i++) expect((await GET(req(ip))).status).toBe(400);
      const over = await GET(req(ip));
      expect(over.status).toBe(429);
      expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
      expect((await GET(req('198.51.100.7'))).status).toBe(400);
    });
  }
});
