import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Unticking an eligibility box closes (or hides) the panel behind it, so every one must be locked while a step is with
// the wallet (2026-12-25). A text check: it sees that a box has a `disabled`, not what drives it.
const root = new URL('../app/components', import.meta.url).pathname;
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : f.name.endsWith('.tsx') ? [join(dir, f.name)] : []));
const boxes = files(root).flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/<label className="eligibility">\s*<input[\s\S]*?\/>/g)].map((m) => [path.slice(root.length + 1), m[0]] as const));

describe('eligibility boxes', () => {
  it('finds them all', () => expect(boxes.length).toBeGreaterThanOrEqual(10));
  it.each(boxes)('%s is locked while a trade is running', (_path, box) => expect(box).toMatch(/disabled=\{/));
});
