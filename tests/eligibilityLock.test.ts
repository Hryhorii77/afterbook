import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Unticking an eligibility box closes (or hides) the panel behind it, so every one must be locked while a step is with
// the wallet (2026-12-25). A text check: the box's `disabled` must come from state that the panel's `onBusy` sets.
const root = new URL('../app/components', import.meta.url).pathname;
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : f.name.endsWith('.tsx') ? [join(dir, f.name)] : []));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const boxes = files(root).flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/<label className="eligibility">\s*<input[\s\S]*?\/>/g)].map((m) => [path.slice(root.length + 1), m[0]] as const));

/** What each `onBusy={…}` in the source runs, braces matched. */
function onBusyBodies(source: string): string[] {
  return [...source.matchAll(/\bonBusy=\{/g)].map((m) => {
    const start = m.index + m[0].length;
    let end = start;
    for (let open = 1; open > 0 && end < source.length; end++) open += source[end] === '{' ? 1 : source[end] === '}' ? -1 : 0;
    return source.slice(start, end - 1);
  });
}

/** Whether every `onBusy` in the source sets a state that turns `expression` on (one of the terms joined by ||). */
function followsPanel(source: string, expression: string): boolean {
  const terms = (e: string): string[] =>
    e.split('||').flatMap((t) => {
      const name = t.trim();
      const derived = /^\w+$/.test(name) ? source.match(new RegExp(`const ${name} = ([\\w\\s|]+);`))?.[1] : undefined;
      return derived ? terms(derived) : [name];
    });
  const setters = terms(expression).flatMap((t) => (/^\w+$/.test(t) ? (source.match(new RegExp(`\\[${t}, (\\w+)\\] = useState`))?.[1] ?? []) : []));
  const bodies = onBusyBodies(source).filter((b) => !b.startsWith('rbBusy(')); // the rebalance run's own, checked below
  return bodies.length > 0 && bodies.every((b) => setters.some((s) => b.trim() === s || new RegExp(`\\b${s}\\((b|busy)\\)`).test(b)));
}

describe('eligibility boxes', () => {
  it('finds them all', () => expect(boxes.length).toBeGreaterThanOrEqual(11));

  // RebalanceRun gets both from RulesClient, checked below.
  it.each(boxes.filter(([path]) => path !== 'agent/RebalanceRun.tsx'))('%s is locked while its panel is busy', (path, box) => {
    const disabled = box.match(/disabled=\{([^}]*)\}/)?.[1];
    expect(disabled).toBeDefined();
    expect(followsPanel(read(path), disabled!)).toBe(true);
  });

  it('a rebalance run is locked by the page that runs it', () => {
    expect(boxes.find(([path]) => path === 'agent/RebalanceRun.tsx')?.[1]).toContain('disabled={locked}');
    const rules = read('agent/RulesClient.tsx');
    expect(rules).toContain('locked={rbActive !== null}');
    expect(rules).toMatch(/onBusy=\{rbBusy\(/);
    expect(rules).toMatch(/const rbBusy = [\s\S]{0,250}setRbActive\(key\)/);
  });

  it('the check itself refuses a box tied to something else', () => {
    const page = (disabled: string, onBusy: string) => followsPanel(`const [busy, setBusy] = useState(false); const [geo, setGeo] = useState(false); const both = geo || busy; <P onBusy={${onBusy}} />`, disabled);
    expect([page('busy', 'setBusy'), page('both', '(b) => { setBusy(b); }')]).toEqual([true, true]);
    expect([page('geo', 'setBusy'), page('false', 'setBusy'), page('busy', '() => { log(); }')]).toEqual([false, false, false]);
  });
});
