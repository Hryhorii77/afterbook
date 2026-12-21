import { describe, expect, it } from 'vitest';
import { packReport } from '../lib/alerts/telegramChunks';

// Long Telegram reports (2026-12-21): Telegram refuses a message over 4,096 characters, so a digest is split and
// each message carries the keys it reports.
describe('packReport', () => {
  it('keeps a short report as one message, with the blank lines it asked for', () => {
    const m = packReport([{ text: 'Intro:\n' }, { text: 'A', keys: ['a'] }, { text: 'B', keys: ['b'] }, { text: '\nFooter' }]);
    expect(m).toEqual([{ text: 'Intro:\n\nA\nB\n\nFooter', keys: ['a', 'b'] }]);
  });

  it('splits at line boundaries, every message within the limit, each with only its own keys', () => {
    const pieces = Array.from({ length: 200 }, (_, i) => ({ text: `TOKEN${i}c — Some Company Name, Inc. — $1.2k depth`, keys: [`k${i}`] }));
    const m = packReport([{ text: 'Intro:\n' }, ...pieces, { text: '\nFooter' }]);
    expect(m.length).toBeGreaterThan(1);
    for (const x of m) expect(x.text.length).toBeLessThanOrEqual(4096);
    expect(m.flatMap((x) => x.keys)).toEqual(pieces.map((p) => p.keys[0]));
    expect(m[0].text.startsWith('Intro:\n\nTOKEN0c')).toBe(true);
    expect(m.at(-1)!.text.endsWith('\n\nFooter')).toBe(true);
    // Every line arrives once, whole.
    const lines = m.flatMap((x) => x.text.split('\n')).filter((l) => l.startsWith('TOKEN'));
    expect(lines).toEqual(pieces.map((p) => p.text));
  });

  it('drops a leading blank line at the top of a message', () => {
    const m = packReport([{ text: 'x'.repeat(10) }, { text: '\nNext part' }], 15);
    expect(m.map((x) => x.text)).toEqual(['x'.repeat(10), 'Next part']);
  });

  it('cuts a single piece longer than the limit so it can still be sent', () => {
    const m = packReport([{ text: 'y'.repeat(50), keys: ['y'] }], 20);
    expect(m).toEqual([{ text: `${'y'.repeat(19)}…`, keys: ['y'] }]);
  });

  it('sends nothing for nothing', () => {
    expect(packReport([])).toEqual([]);
  });
});
