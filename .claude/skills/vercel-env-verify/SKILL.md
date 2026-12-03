---
name: vercel-env-verify
description: Change a Vercel production environment variable and confirm it actually reached the live site. Use any time an env var is added/updated/removed for the afterbook Vercel project — an env var change alone does not redeploy, so the live site silently keeps serving the old value until this full sequence completes.
---

# Update and verify a Vercel env var

Vercel bakes env vars into a deployment at build/deploy time. Editing a
variable's value (via `vercel env` or the dashboard) does **not**
redeploy anything — the currently-live deployment keeps serving the old
value indefinitely until a new deploy runs. Treat "I updated the env
var" and "the change is live" as two separate, both-required steps.

Production env var changes and `vercel deploy --prod` are gated by this
session's permission model — see the root `CLAUDE.md`. If a `vercel env`
command gets blocked, don't work around it; explain what you were
attempting and let the user either do it via the dashboard or grant the
permission.

## Sequence

1. **Change the value** — via `vercel env rm <NAME> production --yes`
   then `vercel env add <NAME> production` (piping the value directly is
   fine for non-secret values like public addresses; for real secrets,
   have the user do this step in the dashboard). Confirm with
   `vercel env ls production | grep <NAME>` — note the value is hidden,
   this only confirms *a* change happened, not *which* value.

2. **Redeploy** — `vercel deploy --prod`. Check the current production
   deployment's age first (`vercel ls <project> --prod`); if it's older
   than the env change, it's serving stale config and this step is
   required, not optional.

3. **Verify against the live site directly** — don't trust the deploy
   command's success output alone. Hit an endpoint that actually
   surfaces the value:
   ```bash
   curl -s -i https://afterbook.app/api/v1/x402/quote | grep -i "payment-required" \
     | sed 's/payment-required: //' | base64 -d
   ```
   (For `X402_PAYOUT_ADDRESS` specifically, check the decoded `payTo`
   field on all ten `/api/v1/x402/*` routes — `quote`, `tape`,
   `history`, `lp-range`, `execute-link`, `liquidation-capacity`, `plan`,
   `basket`, `loan-health`, `trade` (curl each bare, with no query: since 2026-12-02 a call
   with bad parameters gets a free 400 before the paywall, but a bare one still gets the 402) —
   they're independent route handlers, each
   with its own `withX402(...)` call, so each needs to reflect the
   change separately; missing one means it's silently still paying
   out to the old address. Re-count this list if another x402 route
   gets added later.) For a different env var, find an equivalent
   externally-observable signal before declaring the change live.

## Pasted values and Glider (Basis Tilt) variables

Env values are typed or pasted into the dashboard by hand, and stray
characters have caused real failures. Never print a secret value to
check it; check *shape* instead (length, leading/trailing whitespace,
placeholder `<`/`>`).

- `GLIDER_STRATEGY_ID` once had a space on each side in Vercel, so
  Glider saw a different id and enrollment failed on the live site with
  "Strategy not found or not owned by tenant". The client now trims
  `GLIDER_API_KEY`, `GLIDER_API_BASE` and `GLIDER_STRATEGY_ID`, but
  re-save a value cleanly if you notice this.
- A **Secret/Sensitive** variable can't have its environments edited and
  can't be read back (`vercel env ls` shows `Hidden`). To change its
  scope, delete it and add it again. A plain URL like `GLIDER_API_BASE`
  doesn't need to be sensitive.
- Scopes matter: a variable set only for *Development* is invisible to
  the live site. `vercel env ls` shows each variable's environments.
- The Glider variables: `GLIDER_API_KEY` (production tenant key — there is
  no staging), `GLIDER_API_BASE` (optional; defaults to
  `https://api.glider.fi/v2`), `GLIDER_STRATEGY_ID` (**setting it, with
  the key, is what switches the public enroll panel on**), and
  `BASKET_AUTOPUBLISH` (**on** in Production since 2026-10-07, owner decision; unsetting it and redeploying is the off switch).
  Adding `GLIDER_STRATEGY_ID` to Production is a public launch of a real-
  money feature: confirm with the user first.
- Verifying a Glider change on the live site without moving money:
  `curl -s -i -X POST -H 'content-type: application/json' -d '{"owner":"0x000000000000000000000000000000000000dEaD"}' https://afterbook.app/api/baskets/enroll/signature`
  — expect `503 baskets are not enabled yet` before the switch is on,
  `403` from a US/unknown location, and `200` with a signable message
  from a non-US one (stage 1 only reads and reserves nothing). Never call
  stage 2 or the withdraw routes as a test.

## Secrets that switch routes off when missing

`CRON_SECRET` and `TELEGRAM_WEBHOOK_SECRET` are fail-closed in every
built deployment (`lib/server/sharedSecret.ts`): removing either, even for a moment during a
rm/add swap, makes every cron run (or every Telegram message) answer 401
until a redeploy with the new value. Swap them right before a redeploy, and
for `TELEGRAM_WEBHOOK_SECRET` also call Telegram's `setWebhook` with the new
`secret_token` (the user does that; it needs the bot token). Check after:
`curl -s -o /dev/null -w "%{http_code}" https://afterbook.app/api/cron/fee-snapshot`
must be `401` (refused without the header), never `200`.

## Also watch for

Unrelated build breakage surfacing during this sequence isn't
necessarily connected to the env var (a redeploy builds whatever is on
`main`). Read the actual build error rather than assuming it's about the
env var change.
