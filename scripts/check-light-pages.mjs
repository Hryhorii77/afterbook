// After `npm run build`: every page outside app/(wallet) (app/(light), and any page straight under app/) must load no wallet code (wagmi, RainbowKit, WalletConnect, Coinbase's
// wallet SDK) and stay under a size budget (2026-12-16). Reads which JavaScript files each page loads from Next's build
// manifests and looks for strings only the wallet libraries contain. A page that imports wallet code, directly or through
// a shared component such as the header, fails here; at runtime it would also crash, with no wallet provider around it.
// Control: /markets (a page that trades) must still contain the markers, so the check can't pass by matching nothing.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

const NEXT = '.next';
/** Strings that survive minification and appear only in the wallet libraries' code (checked against a build, 2026-12-16). */
const MARKERS = ['WagmiProvider', 'RainbowKit', 'eth_requestAccounts', 'wallet_switchEthereumChain'];
/** The most a light page may load, gzipped (all its JavaScript, framework included). They were 198-200 KB on 2026-12-16 (/markets, with wallet code, 482 KB);
 *  measured over the network the same pages loaded ~900 KB before (raw), about half of it wallet code. Raise it on purpose, never to let wallet code back in. */
const BUDGET_KB = 260;

const build = JSON.parse(readFileSync(join(NEXT, 'build-manifest.json'), 'utf8'));
const rootFiles = [...(build.rootMainFiles ?? []), ...(build.polyfillFiles ?? [])];

function manifests(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return manifests(p);
    return name === 'page_client-reference-manifest.js' ? [p] : [];
  });
}
function pageFiles(manifestPath) {
  globalThis.self = globalThis;
  globalThis.__RSC_MANIFEST = {};
  // The manifest is a script that assigns into self.__RSC_MANIFEST.
  new Function(readFileSync(manifestPath, 'utf8'))();
  const entry = Object.values(globalThis.__RSC_MANIFEST)[0];
  return [...new Set([...rootFiles, ...Object.values(entry.entryJSFiles).flat()])];
}
const cache = new Map();
function read(file) {
  if (!cache.has(file)) cache.set(file, readFileSync(join(NEXT, file)));
  return cache.get(file);
}
function inspect(manifestPath) {
  const files = pageFiles(manifestPath);
  const wallet = files.flatMap((f) => {
    const text = read(f).toString('utf8');
    const hit = MARKERS.find((m) => text.includes(m));
    return hit ? [`${f} (${hit})`] : [];
  });
  const gzKB = files.reduce((n, f) => n + gzipSync(read(f)).length, 0) / 1024;
  return { files, wallet, gzKB };
}

// Every page outside app/(wallet) is held to the light rules: app/(light), and any page added straight under app/ (the
// not-found page today), so a new page can't skip the check by not choosing a group.
const all = manifests(join(NEXT, 'server/app'));
const light = all.filter((m) => !m.includes('/(wallet)/'));
if (!light.some((m) => m.includes('/(light)/'))) throw new Error('no pages found under .next/server/app/(light): run npm run build first');
let failed = false;
for (const m of light) {
  const page = '/' + relative(join(NEXT, 'server/app'), m).replace(/\/?page_client-reference-manifest\.js$/, '');
  const { files, wallet, gzKB } = inspect(m);
  const over = gzKB > BUDGET_KB;
  console.log(`${wallet.length || over ? 'FAIL' : 'ok  '} ${page.padEnd(16)} ${gzKB.toFixed(0).padStart(4)} KB gzipped in ${files.length} files${wallet.length ? `; wallet code in ${wallet.join(', ')}` : ''}${over ? `; over the ${BUDGET_KB} KB budget` : ''}`);
  if (wallet.length || over) failed = true;
}
// Not covered here: code a light page loads later (on scroll, a tap, a prefetch). Its links use prefetch={false}; check
// those with the browser recipe in .claude/skills/verify/SKILL.md ("Pages without wallet code").
const control = inspect(join(NEXT, 'server/app/(wallet)/markets/page_client-reference-manifest.js'));
console.log(`control /markets: ${control.gzKB.toFixed(0)} KB gzipped, wallet code ${control.wallet.length ? 'found' : 'NOT found'}`);
if (!control.wallet.length) {
  console.log('FAIL: the wallet markers no longer match the wallet libraries; update MARKERS in scripts/check-light-pages.mjs');
  failed = true;
}
process.exit(failed ? 1 : 0);
