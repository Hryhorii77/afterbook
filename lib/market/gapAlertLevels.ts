// The gap alert levels, apart from gapAlerts.ts so the paid routes' parameter list (lib/server/x402Routes.ts, also read by
// scripts/generate-agents-md.mts) loads nothing else. From a replay of 19 days (2026-12-22): 21 alerts a day at 100 bp,
// 14 at 150, 10 at 200, 5 at 300, over pools of $250k or more.
export const GAP_ALERT_LEVELS = [100, 150, 200, 300, 500] as const;
export const GAP_ALERT_DEFAULT_BP = 150;
