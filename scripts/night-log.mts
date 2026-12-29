// Prints what the night log (lib/market/nightLog.ts) says: was Chainlink's night price nearer the opening price than the last
// close? Read-only, one Redis request. For the owner's decision on 2027-01-12.
//   npm run night-log     (with the site's environment loaded)
import { redis } from '../lib/server/redis';
import { NIGHT_LOG_KEY, summarizeNightLog, type NightHour, type NightOpen } from '../lib/market/nightLog';

if (!redis) throw new Error('no store configured');
const s = summarizeNightLog((await redis.hgetall<Record<string, NightHour | NightOpen>>(NIGHT_LOG_KEY)) ?? {});
const pct = (n: number | null) => (n == null ? '-' : `${n.toFixed(2)}%`);
console.table(s.perNight);
console.log(`Night price nearer the open for most stocks: ${s.nightsNightNearer} of ${s.nights} nights`);
console.log(`Per stock and night: ${s.stockNightsNightNearer} of ${s.stockNights}`);
console.log(`Typical miss: night price ${pct(s.medianMissNightPct)}, last close ${pct(s.medianMissClosePct)}`);
console.log(`The plan would have decided differently: ${s.planDiffers} of ${s.hours} stock-hours`);
process.exit(0);
