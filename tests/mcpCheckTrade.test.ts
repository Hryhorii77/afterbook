// The MCP tool check_trade (2026-12-17): the free trade check over MCP, one call per request, sharing the GET route's
// per-caller limit. The chain and the tape are mocked; nothing is built or signed.
import { describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ limited: false, limitNames: [] as string[] }));
vi.mock('server-only', () => ({}));
vi.mock('../lib/server/readGuard', async () => {
  const { NextResponse } = await import('next/server');
  return { limitRead: (_r: Request, name: string) => (fx.limitNames.push(name), fx.limited ? NextResponse.json({ error: 'x' }, { status: 429, headers: { 'Retry-After': '7' } }) : null) };
});
vi.mock('../lib/swap/agentTradeCheck', () => ({
  checkAgentTrade: async (get: (k: string) => string | null) => ({ status: 200, body: { pass: true, symbol: get('symbol'), side: get('side'), usdcIn: Number(get('usdcIn')) } }),
}));

import { POST } from '../app/api/mcp/route';
const rpc = (body: unknown) => POST(new Request('https://afterbook.app/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) }));
const callTool = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'check_trade', arguments: { symbol: 'NVDAc', side: 'buy', usdcIn: 100 } } });

describe('MCP check_trade', () => {
  it('answers with the check, counted on the shared trade-check limit', async () => {
    fx.limitNames = [];
    const res = await rpc(callTool(1));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('\\"pass\\":true');
    expect(text).toContain('\\"usdcIn\\":100');
    expect(fx.limitNames).toEqual(['trade-check']);
  });
  it('two check_trade calls in one batch are refused before anything runs', async () => {
    const res = await rpc([callTool(1), callTool(2)]);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain('one check_trade call per request');
  });
  it('over the limit: 429 with Retry-After', async () => {
    fx.limited = true;
    const res = await rpc(callTool(3));
    fx.limited = false;
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('7');
  });
});
