import { describe, expect, it } from 'vitest';
import { X402_DISCOVERY, exampleUrl, unknownParam, type ParamSchema, type X402Route } from '../lib/server/x402Routes';
import { basketFromQuery, planFromQuery } from '../lib/agent/x402Input';
import { estCostUsd } from '../lib/agent/runPlan';
import { getSessionInfo, sessionStateAt } from '../lib/market/marketClock';
import { getStock } from '../lib/stocks/tokens';
import { paidRouteInputs } from '../lib/agent/agentsMd';

// The paid routes' call format (agents' feedback, 2026-12-02): the examples /AGENTS.md and the 402 answer print must
// be calls the routes accept, unknown parameters are refused (quote answered direction=sell with a buy quote), and
// plan and basket answers carry one estimated cost.
const routes = Object.keys(X402_DISCOVERY) as X402Route[];

function fits(p: ParamSchema, v: string | number): boolean {
  if (p.enum) return p.enum.includes(String(v));
  if (p.type === 'string') return typeof v === 'string';
  const n = Number(v);
  if (!Number.isFinite(n)) return false;
  if (p.type === 'integer' && !Number.isInteger(n)) return false;
  if (p.minimum != null && n < p.minimum) return false;
  if (p.maximum != null && n > p.maximum) return false;
  if (p.exclusiveMinimum != null && n <= p.exclusiveMinimum) return false;
  if (p.exclusiveMaximum != null && n >= p.exclusiveMaximum) return false;
  return true;
}

describe('paid route examples', () => {
  for (const route of routes) {
    it(`${route}: the example has every required parameter, each within its schema`, () => {
      const d = X402_DISCOVERY[route];
      const props = d.properties as Record<string, ParamSchema>;
      for (const r of d.required) expect(d.input).toHaveProperty(r);
      for (const [k, v] of Object.entries(d.input)) {
        expect(props[k], k).toBeDefined();
        expect(fits(props[k], v), `${k}=${v}`).toBe(true);
      }
      const url = new URL(exampleUrl(route));
      expect(unknownParam(route, url.searchParams)).toBeNull();
      expect(paidRouteInputs(route).join('\n')).toContain(`Example: \`GET ${url.href}\``);
    });
  }

  it('the plan and basket examples pass the routes’ own parsers (the basket’s said theme "AI", a 400)', () => {
    expect(typeof planFromQuery(new URL(exampleUrl('plan')).searchParams, (s) => !!getStock(s))).toBe('object');
    expect(typeof basketFromQuery(new URL(exampleUrl('basket')).searchParams)).toBe('object');
  });
});

describe('unknown parameters', () => {
  it('quote refuses direction and points a sell at execute-link', () => {
    expect(unknownParam('quote', new URLSearchParams('symbol=NVDAc&usdcIn=10&direction=sell'))).toMatch(/buy quote only.*execute-link with direction=sell/);
  });
  it('a typo names the parameters the route takes', () => {
    expect(unknownParam('execute-link', new URLSearchParams('symbol=NVDAc&usdc=10'))).toBe('unknown parameter: usdc (allowed: symbol, usdcIn, direction)');
    expect(unknownParam('tape', new URLSearchParams('x=1'))).toBe('unknown parameter: x (allowed: none)');
  });
  it('execute-link takes direction', () => {
    expect(unknownParam('execute-link', new URLSearchParams('symbol=NVDAc&usdcIn=10&direction=sell'))).toBeNull();
  });
});

describe('estCostUsd', () => {
  it('adds each buy’s amount times its cost, rounded up to the cent', () => {
    expect(estCostUsd([{ usd: 100, costBp: 3.4 }, { usd: 50, costBp: 10 }])).toBe(0.09); // 0.034 + 0.05
    expect(estCostUsd([{ usd: 1000, costBp: 5 }])).toBe(0.5);
    expect(estCostUsd([])).toBe(0);
    expect(estCostUsd([{ usd: 100 }])).toBe(0);
  });
});

describe('history session labels', () => {
  it('labels every 5 minutes of 30 days exactly as the full session clock does', () => {
    const start = Date.parse('2026-11-01T00:00:00Z'); // takes in Thanksgiving and the early close after it
    const seen = new Set<string>();
    for (let i = 0; i < 8640; i++) {
      const at = new Date(start + i * 300_000);
      const state = sessionStateAt(at);
      expect(state, at.toISOString()).toBe(getSessionInfo(at).state);
      seen.add(state);
    }
    expect([...seen].sort()).toEqual(['after-hours', 'closed-holiday', 'closed-overnight', 'closed-weekend', 'open', 'pre-market']);
  });
});

