import { describe, expect, it } from 'vitest';
import { buildOpenApi, priceAmount, schemaOf } from '../lib/agent/openapi';
import { CONTACT_EMAIL } from '../lib/legal/terms';
import { PAID } from '../lib/agent/agentDirectory';
import { X402_DISCOVERY } from '../lib/server/x402Routes';

// /openapi.json lists every paid route with its price, parameters and answer shape (x402scan's discovery spec).
describe('/openapi.json', () => {
  const doc = buildOpenApi();
  const ops = Object.entries(doc.paths).map(([path, p]) => ({ path, op: p.get }));

  it('lists exactly the paid routes', () => {
    expect(ops.map((o) => o.path).sort()).toEqual(PAID.map((p) => p.route).sort());
  });

  it('gives each its own price, a 402 and an answer schema', () => {
    for (const { path, op } of ops) {
      const paid = PAID.find((p) => p.route === path)!;
      expect(op['x-payment-info']).toEqual({ price: { mode: 'fixed', currency: 'USD', amount: priceAmount(paid.price) }, protocols: [{ x402: {} }] });
      expect(op.responses['402']).toBeDefined();
      expect(op.responses['200'].content['application/json'].schema).toMatchObject({ type: 'object' });
    }
  });

  it('declares the parameters each route takes, and which are required', () => {
    for (const { path, op } of ops) {
      const d = X402_DISCOVERY[path.split('/').pop() as keyof typeof X402_DISCOVERY];
      expect(op.parameters.map((p) => p.name).sort()).toEqual(Object.keys(d.properties).sort());
      expect(op.parameters.filter((p) => p.required).map((p) => p.name).sort()).toEqual([...d.required].sort());
    }
  });

  it('has the top-level fields x402scan requires', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.title && doc.info.version && doc.info['x-guidance']).toBeTruthy();
    expect(doc.info.contact.email).toBe(CONTACT_EMAIL);
  });

  it('writes prices as decimal USD', () => {
    expect(priceAmount('$0.02')).toBe('0.020000');
    expect(priceAmount('$0.05')).toBe('0.050000');
    expect(() => priceAmount('free')).toThrow();
  });

  it('describes an example answer by its shape', () => {
    expect(schemaOf({ a: 1, b: 1.5, c: 'x', d: [{ e: true }], f: null, g: [] })).toEqual({
      type: 'object',
      properties: { a: { type: 'integer' }, b: { type: 'number' }, c: { type: 'string' }, d: { type: 'array', items: { type: 'object', properties: { e: { type: 'boolean' } } } }, f: { type: 'null' }, g: { type: 'array' } },
    });
  });
});

describe('/openapi.json answer schemas', () => {
  it('say they are sketched from an example and never claim to be strict', () => {
    const doc = JSON.stringify(buildOpenApi());
    expect(doc).not.toContain('additionalProperties');
    expect(doc).not.toMatch(/"required":\["/);
    for (const p of Object.values(buildOpenApi().paths)) expect(p.get.responses['200'].description).toContain('not a strict contract');
  });
});
