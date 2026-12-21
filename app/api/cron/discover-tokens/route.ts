import { NextRequest, NextResponse } from 'next/server';
import { redis } from '@/lib/server/redis';
import { sendTelegramMessage, sendTelegramMessageOk } from '@/lib/alerts/telegram';
import { packReport, type ReportPiece } from '@/lib/alerts/telegramChunks';
import { fetchPublishedStockList, diffAgainstTracked, verifyCandidate, lowestRecentDepthUsd, recentWindowStart, checkPoolPrice, type CandidateResult } from '@/lib/stocks/discovery';
import { usd, usdCompact } from '@/lib/format';
import { cronAuthorized } from '@/lib/server/sharedSecret';
import { saveDirectoryPools } from '@/lib/stocks/stockDirectory';
import { fetchCoinbaseStockList } from '@/lib/stocks/coinbaseStockList';
import { checkCoinbaseList, recordGuardAlerts } from '@/lib/stocks/coinbaseListGuard';
import { computeLiquidBar } from '@/lib/market/liquidityBar';
import { refreshOpenLeaderboard } from '@/lib/market/openLeaderboard';
import { refreshOpenGaps } from '@/lib/market/openGapsStore';
import { iconAlert as iconAlertFor, iconLoadProblem, iconsFromList, probeSample } from '@/lib/stocks/coinbaseIcons';

export const revalidate = 0;
// 120 s: after Denim (2026-11-05) each pool over $50k needs ~27 log reads for its three-hour low.
// 300 s since 2026-12-21: Coinbase's list grew to 539 tokens (500 untracked), and every run from Dec 17 to Dec 20
// hit the old 120 s limit after the saves but before the digest, the /stocks pools and the alerts (a local dry
// run took 129 s: 27 s for the leaderboard, Liquid label and open gaps, 30 s checking the untracked tokens, ~70 s
// for the three-hour depth checks). discover-memes runs under the same limit.
export const maxDuration = 300;

// Two Redis sets, so a token is reported when it first has an Aerodrome pool and
// again when that pool first becomes liquid, but never repeatedly.
const POOL_NOTIFIED_KEY = 'discover:notified';
const LIQUID_NOTIFIED_KEY = 'discover:liquid';
/** Listed tokens the site skips (splitListedTokens), by address and symbol, so each is reported once. */
const SKIPPED_NOTIFIED_KEY = 'discover:skipped';
/** Consecutive daily runs whose Coinbase list fetch failed. */
const FETCH_FAIL_KEY = 'cblist:fetchfail';
/** What the last icons alert was about (iconAlert's key), so a break is sent once; cleared when every logo is fine. */
const ICONS_ALERTED_KEY = 'icons:alerted';
const MAX_SKIPPED_LINES = 10;
/** Depth at which a candidate is worth a ready-to-paste snippet. Half the tape's
 *  own "liquid" line, since the rows it would join start as thin books anyway. */
const SNIPPET_MIN_DEPTH_USD = 250_000;
const MAX_SNIPPETS_PER_RUN = 4;
const CONCURRENCY = 8;
/** A pool that reads over this on one read is judged by its lowest depth over STEADY_HOURS instead.
 *  Well under the snippet line on purpose: on 2026-10-20 LLYc read $229k (under $250k, so it was not
 *  re-checked) and /stocks showed that, while its three-hour low was $29k. */
const STEADY_CHECK_FROM_USD = 50_000;
const STEADY_HOURS = 3;
const STEADY_CONCURRENCY = 3;

/** A share price for the digest: cents under $1,000, compact above (a mispriced pool can read $21.3M a share). */
const sharePrice = (n: number) => (n < 1000 ? usd(n) : usdCompact(n));

async function inChunks<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

// Daily: compares Coinbase's published tokenized-stock list against lib/stocks/tokens.ts
// and tells the maintainer (one digest message, not one per token) about names
// that now have a USDC pool (Aero or the older Aerodrome factory), with real depth, and once about any listed
// token the site skips (splitListedTokens: an unexpected symbol, no address, a duplicate). Never edits tokens.ts.
// ?dry=1 returns the digest without sending anything or writing to Redis.
export async function GET(request: NextRequest) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const dry = request.nextUrl.searchParams.get('dry') === '1';
  const adminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
  if (!dry && (!redis || !adminChatId)) {
    return NextResponse.json({ ok: false, reason: 'discovery not configured' });
  }

  // The daily "Liquid" label (lib/market/liquidityBar.ts): each tracked stock's 72-hour depth low, saved for
  // /stocks and /memes. Display only; best effort, it never stops discovery, and it runs before the
  // Coinbase fetch so a failed fetch doesn't skip it. `?dry=1&bar=1` returns it unsaved.
  // And /today's open leaderboard (lib/market/openLeaderboard.ts), once a day before the open, so no visitor computes
  // it cold after a deploy. Best effort too; run alongside the bar.
  const [bar] = await Promise.all([
    computeLiquidBar({ save: !dry }).catch(() => null),
    refreshOpenLeaderboard({ save: !dry }).catch((err) => console.error('[discover-tokens] open leaderboard', err instanceof Error ? err.message : err)),
    // The paid open-gaps route's data (lib/market/openGapsStore.ts, 2026-12-18): every stock's opens, same reasoning.
    refreshOpenGaps({ save: !dry }).catch((err) => console.error('[discover-tokens] open gaps', err instanceof Error ? err.message : err)),
  ]);
  if (dry && request.nextUrl.searchParams.get('bar') === '1') return NextResponse.json({ ok: true, dry: true, bar });

  const raw = await fetchCoinbaseStockList({ cache: 'no-store' }).catch(() => null);
  if (!raw) {
    // Alert on the second failed day in a row (one failure is often a blip); the counter lives 3 days.
    if (!dry && redis) {
      const fails = await redis.incr(FETCH_FAIL_KEY).catch(() => 0);
      await redis.expire(FETCH_FAIL_KEY, 3 * 24 * 3600).catch(() => {});
      if (fails === 2) await sendTelegramMessage(adminChatId!, `Coinbase's tokenized-stock list could not be fetched on ${fails} daily runs in a row. /stocks, the icons and the meme job may be failing too.`).catch(() => {});
    }
    return NextResponse.json({ ok: false, reason: 'stock list fetch failed' });
  }
  if (!dry && redis) await redis.del(FETCH_FAIL_KEY).catch(() => {});
  // The list guard (lib/stocks/coinbaseListGuard.ts): saves the last good list, or alerts when the list shrank too
  // far or a tracked stock is missing from it. Runs before anything else so an alert is never skipped.
  const guard = await checkCoinbaseList(raw, { dry }).catch((err) => ({ saved: false, alerts: [`Coinbase list guard failed: ${(err as Error).message}`], error: true, useList: raw }));
  if (!dry) {
    if ('error' in guard) {
      for (const a of guard.alerts) await sendTelegramMessage(adminChatId!, a).catch(() => {});
    } else {
      // Send first, then record only what Telegram accepted, so a failed send is retried on the next run.
      const sent = new Set<string>();
      for (const c of guard.toSend) if (await sendTelegramMessageOk(adminChatId!, c.text)) sent.add(c.key);
      const staleSent = guard.staleReport ? await sendTelegramMessageOk(adminChatId!, guard.staleReport) : false;
      await recordGuardAlerts(guard, sent, staleSent).catch(() => {});
    }
  }
  // Logos (2026-12-16: a URL form change turned every logo into a letter tile unnoticed): alert when any tracked stock
  // gets no icon from the list, or one of four logos spread across the list doesn't load as an image from an allowed host (each redirect hop checked,
  // a temporary failure retried once). A failed Redis write after a send means one repeat the next day.
  // Sent once per break (by what is broken); a Redis read error skips the send rather than risk repeats.
  const shown = Object.values(iconsFromList(guard.useList));
  const iconAlert = iconAlertFor(guard.useList, await iconLoadProblem(probeSample(shown)));
  if (!dry && redis) {
    if (!iconAlert) await redis.del(ICONS_ALERTED_KEY).catch(() => {});
    else {
      const last = await redis.get<string>(ICONS_ALERTED_KEY).then((v) => v ?? '', () => null);
      if (last !== null && last !== iconAlert.key && (await sendTelegramMessageOk(adminChatId!, iconAlert.text))) {
        await redis.set(ICONS_ALERTED_KEY, iconAlert.key).catch(() => {});
      }
    }
  }
  if (dry && request.nextUrl.searchParams.get('icons') === '1') return NextResponse.json({ ok: true, dry: true, iconAlert });
  if (dry && request.nextUrl.searchParams.get('guard') === '1') {
    const { useList, ...summary } = guard;
    return NextResponse.json({ ok: true, dry: true, guard: { ...summary, usingLastGood: useList !== raw } });
  }
  // Discovery and the /stocks pool data use the guarded list, so a shrunk list doesn't turn rows into "not checked".
  const listing = await fetchPublishedStockList(guard.useList).catch(() => null);
  if (!listing) return NextResponse.json({ ok: false, reason: 'stock list fetch failed' });
  const published = listing.stocks;

  const [poolSeen, liquidSeen, skippedSeen] = dry || !redis
    ? [new Set<string>(), new Set<string>(), new Set<string>()]
    : await Promise.all([redis.smembers(POOL_NOTIFIED_KEY), redis.smembers(LIQUID_NOTIFIED_KEY), redis.smembers(SKIPPED_NOTIFIED_KEY)]).then(
        ([a, b, c]) => [new Set(a), new Set(b), new Set(c)],
      );
  // Tokens Coinbase lists that /stocks and this check leave out (odd symbol, no address, a duplicate).
  const skipKey = (s: { symbol: string; address: string }) => `${s.address.toLowerCase()}|${s.symbol}`;
  const newSkipped = listing.skipped.filter((s) => !skippedSeen.has(skipKey(s)));

  const untracked = diffAgainstTracked(published);
  if (untracked.length === 0 && newSkipped.length === 0) return NextResponse.json({ ok: true, untracked: 0 });

  const checked = await inChunks(untracked, CONCURRENCY, async (t) => ({
    t,
    r: await verifyCandidate(t.symbol, t.tokenAddress, t.name).catch((): CandidateResult | null => null),
  }));

  // A pool over STEADY_CHECK_FROM_USD on one read is judged by the lowest it has been in the last few hours
  // (lowestRecentDepthUsd), so liquidity that comes and goes can't make it look liquid. Few pools
  // are over the line, so this is a few dozen log reads a pool, once a day. If the history can't be read the
  // pool keeps its one read but gets no snippet.
  const unsteady = new Set<string>();
  const toCheck = checked.filter((c) => c.r?.stock && (c.r.depthUsd ?? 0) >= STEADY_CHECK_FROM_USD);
  // One block search for the run, then up to STEADY_CONCURRENCY pools at a time: since Denim each
  // pool's three hours is ~27 log reads (4-6 s measured on 2026-11-05), and bot-filled pools come in groups.
  const fromBlock = toCheck.length > 0 ? await recentWindowStart(STEADY_HOURS).catch(() => null) : null;
  // The digest names the window it measured and the price it valued it at: a later check covers a later window at
  // another price (ANTc read $299k at the 13:00 run and $244k an hour later, 2026-11-20).
  const steadyEnd = new Date();
  const hhmm = (d: Date) => d.toISOString().slice(11, 16);
  const steadyWindow = `${hhmm(new Date(steadyEnd.getTime() - STEADY_HOURS * 3_600_000))}–${hhmm(steadyEnd)} UTC ${steadyEnd.toISOString().slice(0, 10)}`;
  // First the pool's USDC side and its price against the real stock's (checkPoolPrice, 2026-12-21): depth is valued
  // at the pool's own price, so HTZc read $1.23M at $21.3M a share with about $1 of USDC.
  // - Almost no USDC: the depth isn't real. It shows as unreadable, gets no snippet, skips the log reads and leaves
  //   the liquid set, so a real deep pool later is reported again.
  // - Priced more than twice off with a real USDC side: the pool may be fine and Yahoo's ticker another security, so
  //   its depth stays, but it gets no snippet until someone checks, and the line says to check both.
  // - The stock's price or the pool's balances unreadable: no snippet. A failed balance read is not an empty pool,
  //   so it never counts as thin and never takes a pool off the liquid set.
  const mispriced = new Map<string, string>();
  const priceOff = new Map<string, string>();
  const unpriced = new Map<string, string>();
  await inChunks(toCheck, CONCURRENCY, async (c) => {
    const p = await checkPoolPrice(c.r!.stock!).catch(() => null);
    if (p?.kind === 'thinUsdc') {
      const note = `only ${usd(p.usdcUsd)} of USDC in a pool reading ${usdCompact(p.totalUsd)}, priced at ${sharePrice(p.poolUsd)} a share${p.stockUsd != null ? ` against ${sharePrice(p.stockUsd)}` : ''}: depth not real`;
      mispriced.set(c.t.symbol, note);
      // A finding, not a failure: a warning, so a run that worked doesn't show in Vercel's error view (2026-12-21).
      console.warn(`[discover-tokens] ${c.t.symbol}: ${note}; depth ${c.r!.depthUsd} not used`);
      c.r!.depthUsd = null;
    } else if (p?.kind === 'mismatch') {
      priceOff.set(c.t.symbol, `pool prices it at ${sharePrice(p.poolUsd)} a share against ${sharePrice(p.stockUsd)} for ${c.r!.stock!.cashTicker} on Yahoo: check the pool's price and that the ticker is this company; no snippet`);
    } else if (p == null || p.kind === 'unknown') {
      unpriced.set(c.t.symbol, p?.kind === 'unknown' && p.reason === 'price' ? "the stock's own price couldn't be read, so no snippet" : "the pool couldn't be read, so no snippet");
    }
  });
  await inChunks(toCheck.filter((c) => !mispriced.has(c.t.symbol)), STEADY_CONCURRENCY, async (c) => {
    try {
      if (fromBlock == null) throw new Error('block window unreadable');
      c.r!.depthUsd = Math.min(c.r!.depthUsd ?? Infinity, await lowestRecentDepthUsd(c.r!.stock!, STEADY_HOURS, undefined, fromBlock));
    } catch (err) {
      console.error(`[discover-tokens] ${c.t.symbol}: liquidity history unreadable`, err);
      unsteady.add(c.t.symbol);
    }
  });

  // The /stocks page's pool column: every untracked token's pool and depth from this run (one write a day).
  // A failed check is left out, so the page shows it as not checked rather than as having no pool. Skipped when the
  // list guard itself failed: the list it ran on may be the collapsed one, and yesterday's pools stay up instead.
  if (!dry && !('error' in guard)) {
    await saveDirectoryPools({
      checkedAt: Date.now(),
      pools: Object.fromEntries(checked.filter((c) => c.r).map((c) => [c.t.symbol, { pool: c.r!.poolAddress, depthUsd: c.r!.depthUsd }])),
    });
  }

  // A token once reported liquid whose pool is now mispriced leaves the liquid set, so a real deep pool is reported.
  if (!dry && redis && mispriced.size > 0) {
    const [first, ...rest] = [...mispriced.keys()];
    await redis.srem(LIQUID_NOTIFIED_KEY, first, ...rest).catch((err) => console.error('[discover-tokens] liquid set', err));
  }

  const withPool = checked.filter((c) => c.r?.snippet);
  const stockFirst = checked.filter((c) => c.r?.stockFirstOnly).length;
  const noPool = checked.length - withPool.length - stockFirst;
  const liquid = (c: (typeof checked)[number]) =>
    (c.r?.depthUsd ?? 0) >= SNIPPET_MIN_DEPTH_USD && !unsteady.has(c.t.symbol) && !unpriced.has(c.t.symbol) && !mispriced.has(c.t.symbol) && !priceOff.has(c.t.symbol);

  // New this run: first time with a pool, or first time that pool is liquid.
  const newPool = withPool.filter((c) => !poolSeen.has(c.t.symbol));
  const newLiquid = withPool.filter((c) => liquid(c) && !liquidSeen.has(c.t.symbol));
  const reportable = [...new Set([...newPool, ...newLiquid])];

  if (reportable.length === 0 && newSkipped.length === 0) {
    return NextResponse.json({ ok: true, untracked: untracked.length, withPool: withPool.length, noPool, reported: 0 });
  }

  // The digest as pieces, each naming what it reports (lib/alerts/telegramChunks.ts): split into messages Telegram
  // accepts (4,096 characters each), and only the tokens in messages it accepted are marked, so a long digest after
  // missed runs is still delivered, and a failed send reports its tokens again on the next run.
  const pieces: ReportPiece[] = [];
  if (reportable.length > 0) {
    pieces.push({
      text:
        `Coinbase lists ${published.length + listing.skipped.length} tokenized stocks; ${untracked.length} aren't tracked here. ` +
        `New Aero or Aerodrome USDC pools since last check (${reportable.length}), deepest first:\n`,
    });
    for (const c of [...reportable].sort((a, b) => (b.r?.depthUsd ?? -1) - (a.r?.depthUsd ?? -1))) {
      pieces.push({
        text: `${c.t.symbol} — ${c.t.name || 'unnamed'} — ${c.r?.depthUsd != null ? `${usdCompact(c.r.depthUsd)} depth` : 'depth unreadable'}${unsteady.has(c.t.symbol) ? ' (one read; its history could not be checked)' : ''}${mispriced.has(c.t.symbol) ? ` (${mispriced.get(c.t.symbol)})` : ''}${priceOff.has(c.t.symbol) ? ` (${priceOff.get(c.t.symbol)})` : ''}${unpriced.has(c.t.symbol) ? ` (${unpriced.get(c.t.symbol)})` : ''}`,
        keys: [`pool:${c.t.symbol}`],
      });
    }
    pieces.push({
      text: `\n${noPool} others have no pool yet (checked again daily)${stockFirst > 0 ? `; ${stockFirst} ${stockFirst === 1 ? 'has a pool' : 'have pools'} listing the stock before USDC, which this check can't read yet` : ''}. Depth over ${usdCompact(STEADY_CHECK_FROM_USD)} is the lowest it has been over ${steadyWindow}, valued at the ${hhmm(steadyEnd)} price; a later check covers a later window. Liquid ones get a snippet below; follow the add-tokenized-stock steps before adding.`,
    });
  }
  if (newSkipped.length > 0) {
    pieces.push({
      text: `\nSkipped: Coinbase lists ${newSkipped.length} token${newSkipped.length === 1 ? '' : 's'} that /stocks and this check leave out:\n`,
    });
    newSkipped.slice(0, MAX_SKIPPED_LINES).forEach((s) => pieces.push({ text: `${s.symbol} — ${s.address} — ${s.reason}`, keys: [`skip:${skipKey(s)}`] }));
    const rest = newSkipped.slice(MAX_SKIPPED_LINES);
    if (rest.length > 0) pieces.push({ text: `…and ${rest.length} more`, keys: rest.map((s) => `skip:${skipKey(s)}`) });
    pieces.push({ text: `\nIf one is a real stock, widen splitListedTokens in lib/stocks/coinbaseStockList.ts. Each is reported once.` });
  }
  const messages = packReport(pieces);

  const snippets = reportable.filter(liquid).slice(0, MAX_SNIPPETS_PER_RUN);

  if (dry) {
    return NextResponse.json({ ok: true, dry: true, digest: messages.map((m) => m.text).join('\n\n'), messages: messages.length, snippetFor: snippets.map((c) => c.t.symbol), skipped: newSkipped });
  }

  // Send first, then mark only what Telegram accepted, as the guard alerts above do.
  const delivered = new Set<string>();
  for (const m of messages) if (await sendTelegramMessageOk(adminChatId!, m.text)) m.keys.forEach((k) => delivered.add(k));
  const reported = reportable.filter((c) => delivered.has(`pool:${c.t.symbol}`));
  for (const c of snippets) {
    if (!delivered.has(`pool:${c.t.symbol}`)) continue;
    await sendTelegramMessage(adminChatId!, `Ready-to-paste STOCKS entry for ${c.t.symbol} (${usdCompact(c.r!.depthUsd)} depth, the lowest over ${steadyWindow}, at the ${hhmm(steadyEnd)} price):\n\n${c.r!.snippet}`);
  }
  if (redis) {
    const store = redis;
    const remember = async (key: string, rows: typeof checked) => {
      const [first, ...rest] = rows.filter((c) => delivered.has(`pool:${c.t.symbol}`)).map((c) => c.t.symbol);
      if (first) await store.sadd(key, first, ...rest);
    };
    await remember(POOL_NOTIFIED_KEY, newPool);
    await remember(LIQUID_NOTIFIED_KEY, newLiquid);
    const [firstSkip, ...restSkip] = newSkipped.map(skipKey).filter((k) => delivered.has(`skip:${k}`));
    if (firstSkip) await store.sadd(SKIPPED_NOTIFIED_KEY, firstSkip, ...restSkip);
  }
  const allDelivered = messages.every((m) => m.keys.every((k) => delivered.has(k)));
  if (!allDelivered) {
    console.error(`[discover-tokens] digest not fully delivered; ${reportable.length - reported.length} tokens stay unreported for the next run`);
    return NextResponse.json({ ok: false, reason: delivered.size === 0 ? 'digest not delivered' : 'digest partly delivered', untracked: untracked.length, withPool: withPool.length, noPool, reported: reported.length });
  }

  return NextResponse.json({ ok: true, untracked: untracked.length, withPool: withPool.length, noPool, reported: reported.length, messages: messages.length, snippets: snippets.length, skipped: newSkipped.length });
}
