---
name: verify
description: Build/launch/drive recipe for verifying changes to the afterbook Next.js app at runtime.
---

# Verifying afterbook (Next.js app)

## Launch

```bash
npm run dev            # next dev, port 3000
```

`.env.local` already has `KV_REST_API_URL`/`KV_REST_API_TOKEN` (real
Upstash Redis) so history/volatility/earnings data is live, not empty,
in local dev. **This is the same Redis instance production uses** —
confirmed directly (wrote real data locally, it was immediately
readable from `afterbook.app` with no separate deploy or sync step).
Cuts both ways: a one-time backfill/seed script run locally reaches
production instantly, which is genuinely useful — but so does any
throwaway write made "just to check something," so don't `recordX`/
`zadd`-style write against real keys from a scratch script unless you
mean for production to see it too. Reads are always safe. Check the
server's up with:

```bash
lsof -i :3000 -sTCP:LISTEN   # a next-server process may already be running
                              # from a prior session — reuse it, don't kill
                              # it blindly; curl :3000/ first to confirm it's healthy
```

## Drive it

- **API routes**: `curl -s -i "http://localhost:3000/api/<route>?..."`.
  For `/api/v1/x402/*` routes: without `CDP_API_KEY_ID`/`CDP_API_KEY_SECRET`/
  `X402_PAYOUT_ADDRESS` set, they correctly 503 with
  `{"error":"x402 tier not configured"}` — that IS the expected local
  response, not a failure. To exercise the actual handler logic
  (not just the paywall gate), call the underlying `lib/*` functions
  directly via a standalone script — see below.
- **UI**: claude-in-chrome tools. The home page (`/`, the Trade tab) and
  the tape (`/markets`) render instantly with real on-chain data. Lot Lab /
  depth chart / impact curve (on `/markets` and every `/<SYMBOL>` page) are client-
  fetched (`useEffect`), so `curl` on `/markets` won't show them — screenshot
  the actual browser after `find`-ing the section heading and
  `scroll_to`.
- **Lot Lab (headed "Trade calculator" on the page since 2026-10-19) is tabbed** (Trade / LP / Carry — `app/components/markets/LotLab.tsx`'s
  `lotLabTab` state, defaults to Trade). Each tab's content is
  conditionally rendered (`{lotLabTab === 'lp' && (...)}`), not just
  CSS-hidden — a tool not currently on that tab is absent from the DOM,
  so `find`/`scroll_to` won't locate it. Click the tab button first:
  impact curve lives under Trade (default, no click needed), the
  depth-chart drag selector and fee-APR/in-range-odds metrics under LP,
  the cash-and-carry calculator under Carry (only renders real numbers
  when `arbEdge` is non-null — i.e. cash market closed with a basis
  edge; otherwise it's just the "no edge right now" note).

## Agent trades (`/api/v1/x402/trade`, 2026-12-03)

The one paid route that returns transactions, for the paying wallet to sign. Free checks, safe on production (nothing is
built or paid):

```bash
curl -s -D - -o /dev/null https://afterbook.app/api/v1/x402/trade | grep -i -E '^HTTP|^payment-required'  # 402, with the header to decode
curl -s "https://afterbook.app/api/v1/x402/trade?symbol=NVDAc&side=buy&usdcIn=100"                       # free 400: missing notUsPerson
curl -s "https://afterbook.app/api/v1/x402/trade?symbol=NVDAc&side=sell&usdcIn=100&notUsPerson=true"     # free 400: a sell takes tokensIn
curl -s -o /dev/null -w "%{http_code}\n" "https://afterbook.app/api/v1/x402/trade?symbol=NVDAc&side=buy&usdcIn=100&notUsPerson=true"  # 402
```

Decode the 402's `payment-required` header as for the other x402 routes (amount 20000 = $0.02, the owner's payTo). The
handler logic (the payer, the caps, the cost checks, the refusal counts) is covered by `tests/agentTrade.test.ts` with a
mocked KyberSwap, the chain and Redis. A real end-to-end trade costs real money: the owner runs it from their own wallet
with an x402 client (about $1–2 of a deep stock such as SPCXc, plus the $0.02 fee and a few cents of ETH for gas; the minimum is $1), never this session.

## Bypassing the x402 paywall to test handler logic

The `handler()` function inside each `app/api/v1/x402/*/route.ts` is
plain async, independent of the `withX402` wrap. To sanity-check the
underlying math/data (not the payment gate) without touching CDP keys,
write a standalone script that imports the same `lib/*` functions the
handler calls, using **absolute file paths** as import specifiers
(Node ESM supports this) so it doesn't need tsconfig path aliases:

```ts
import { getStock } from '/Users/hryhorii/workSpace/afterbook/lib/stocks/tokens';
// ...
```

Run with real env loaded (Redis-backed functions need it):

```bash
node --env-file=.env.local $(which npx) tsx --conditions=react-server /path/to/script.ts
```

`--conditions=react-server` is needed (since 2026-11-12) for any script that reaches a `server-only` module: `lib/swap/swapBuild.ts`, `lib/swap/kyberClient.ts`, and through it `lib/memes/memestocks.ts` and what imports it (`stockDirectory`, `ogImage`, `shareSnapshot`, `memeSwap`). Without it the script stops with "This module cannot be imported from a Client Component module".

This hits the real Base RPC and real Redis — it's still a runtime
check, just below the HTTP layer, which is the only way to exercise
x402-gated logic without configuring payment locally.

## Known-good sanity checks

- `getCachedPoolState` + `getLiquidityDistribution` (lib/market/depth.ts): the
  bucket containing `currentTick` must carry liquidity exactly equal to
  `state.liquidity` — this is a hard invariant, not an approximation.
- `tickForPriceUsd` (lib/market/quote.ts) round-trips `midPriceUsd` to within
  one `tickSpacing` of the pool's actual current tick.
- `lib/stocks/tokens.ts` pools are on two CL factories (`pool.factory`): Aero's at `tickSpacing: 10` and the older Aerodrome one at 1 (41 tracked as of 2026-12-24). `getCachedLiquidityDistribution` must use each pool's own spacing; a tick-spacing-1 pool scans ten times as many bitmap words.

## Testing the depth chart's drag interaction

The Lot Lab depth chart (`DepthChart.tsx`) is a draggable LP range
selector, not just a static SVG — two green handles, dragged with
`left_click_drag` via claude-in-chrome. It only renders once the LP tab
is active (see above) — click "LP" in the Lot Lab tab bar before
`find`-ing it. **Dragging is off by default** — click the "Adjust range"
toggle next to the "Liquidity depth" heading first (`dragEnabled` starts
`false` so a finger landing on the chart on mobile scrolls the page
instead of hijacking it as a drag); the range stays visible either way,
but `left_click_drag` on the handles is a no-op until that toggle is on.
Gotcha: the *first*
`left_click_drag` right after a page navigation reliably does nothing
(no visible change, no metric update) — this reproduces 100% of the
time and is a browser-automation timing artifact (page/hydration not
fully settled at the exact synthetic-event moment), not an app bug —
a real user's mouse won't hit this pattern. Every drag after the first
one works reliably. So: navigate, `find` + `scroll_to` the section,
do one throwaway drag (ignore whether it visibly worked), then do the
real test drag and screenshot that one.

Handles clamp to each other (min ~0.1% gap) and to `currentPriceUsd` —
dragging past the current-price line should make the handle stick
there, not cross over. If a metrics cell goes blank (`—`) after a
drag, check whether the range still brackets current price before
assuming a bug — `capitalEfficiencyMultiplier`/
`computeInRangeProbabilityPct` intentionally return `null` otherwise.

## Driving the newer UI headlessly (real viewports, themes, touch)

The claude-in-chrome window can't be resized below a desktop width, and
`chrome --headless --window-size=390,…` is NOT a phone: new headless
enforces a ~500px minimum, so layout happens wider and the screenshot is
cropped. For real viewport, theme and touch checks drive Chrome over the
DevTools protocol with `puppeteer-core` (install it in the scratchpad
directory, not the repo):

```js
import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new' });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });   // a real phone viewport
await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);  // theme with no saved choice
await p.setExtraHTTPHeaders({ 'x-vercel-ip-country': 'DE' });                      // pass the fail-closed geo gate
await p.goto('http://localhost:3000/baskets', { waitUntil: 'networkidle2' });
```

- **Check phones in WebKit too, not only Chrome.** On 2026-11-03 the home page's top-stocks table looked fine in headless Chrome at 390px, while on the owner's iPhone Safari drew the stock names under the prices. Install Playwright in the scratchpad (`npm install playwright && npx playwright install webkit`), load the page with `webkit.launch()` and `devices['iPhone 15']`, `devices['iPhone SE']` (320px) and `devices['iPhone 15 Pro Max']`, and compare text boxes (`document.createRange().selectNodeContents(el).getBoundingClientRect()`) for overlaps, besides the overflow check. Reproduce a reported bug on the live site first, so you know the check can catch it.
- Run against a **production build** (`npm run build && npx next start
  -p <port>`), not `next dev` (see the wallet-modal CPU gotcha below).
  Run it with `.env.local` loaded if the page needs Redis/Glider
  (`set -a; . ./.env.local; set +a`).
- **Overflow check**: `document.documentElement.scrollWidth > innerWidth`
  at 390px, per page and per theme.
- **Themes**: the saved choice is `localStorage['afterbook-theme']`
  (`'light' | 'dark'`); with none saved the OS setting
  (`prefers-color-scheme`) decides. Each port/origin has its own storage.
- **Touch vs mouse**: `isMobile + hasTouch` gives `(hover: none)`, which
  is what the ticker pause rule keys off; a plain desktop page has a
  mouse (`hover: hover`).
- **Marquee**: read `new DOMMatrix(getComputedStyle(el).transform).m41`
  twice a second apart; unchanged means paused. It must move when idle,
  pause while a mouse hovers an item, and keep moving after a click and on
  touch.
- **Text that differs between server and browser** (React error 418): it shows only on slow loads, so hold every `script` request for 12 s (`setRequestInterception`), wait ~25 s after `domcontentloaded`, and expect no `pageerror`. Anything read from the clock must come from a prop the server sent on the first render (2026-12-24: the tape's "updated … ago" on `/markets` and stock pages).
- **Layout shift**: compare an element's *document* position
  (`getBoundingClientRect().top + scrollY`) before and after the thing
  that should not move the page. Let the page settle first (several
  seconds), or a chart still loading looks like a shift.
- **Screenshots of a scrolled page**: use an element screenshot or an
  unclipped viewport screenshot — `clip` coordinates are document-relative
  and silently capture the top of the page.
- **Lazy images**: full-page screenshots taken before scrolling show
  offscreen token icons as empty tiles (`loading="lazy"`); scroll through,
  then check `img.complete && img.naturalWidth > 0`.
- **Client-rendered pieces** (the ticker strip, trend charts, toasts) are
  absent from the server HTML by design — `curl` will not see them. Use a
  browser.
- **Notifications**: intercept `/api/tape` with `setRequestInterception`
  and return a scripted sequence (baseline → gap crosses 100 bp → market
  opens), and shorten the 60s poll by patching `window.setInterval`
  in `evaluateOnNewDocument`.

### What can't be driven headlessly

- **The RainbowKit wallet modal / a connected wallet.** A fake
  `window.ethereum` did not open the modal reliably. To look at
  wallet-dependent UI, render the presentational component with sample
  props in a **temporary** page (`MyLotsContent` takes plain props for
  exactly this); delete the page before committing and confirm the
  production build is clean without it. For the basket panel's connected
  states, ask the user to look with a real wallet.
- **Real-money actions** (enroll, deposit, publish a strategy version,
  withdraw): never from a script on your own initiative. See the
  `basis-tilt-ops` skill and `CLAUDE.md`.

## Baskets locally

- The enroll panel and `/api/baskets/*` only work when both
  `GLIDER_API_KEY` and `GLIDER_STRATEGY_ID` are set; otherwise they
  answer "not enabled yet". Locally `.env.local` may point
  `GLIDER_STRATEGY_ID` at a **test strategy** — check which one before
  trusting a "blocked: asset list does not match" from the basket job.
- `DEV_GEO_COUNTRY=DE` in `.env.local` lets `next dev` pass the
  fail-closed geo gate; a production build ignores it, so use the
  `x-vercel-ip-country` header there.
- Read-only checks are always safe: `curl` the `/api/baskets/portfolio`
  route, the `?dry=1` forms of `/api/cron/basket-tilt` and
  `/api/cron/discover-tokens` (with `Authorization: Bearer $CRON_SECRET`).

## Pages without wallet code (`app/(light)`, 2026-12-16)

`npm run check-light-pages` (after `npm run build`) checks each light page's first-load JavaScript. It can't see code a page
loads later, so after touching a light page, its links, the header or `LightWalletButton`, check in a real browser
(production build, `next start`, headless Chrome via puppeteer-core):
- Load each light page in a fresh browser context, scroll to the bottom in steps, wait a few seconds: no script response
  may contain `WagmiProvider`, `RainbowKit` or `eth_requestAccounts`. Links on light pages use `prefetch={false}`: a
  prefetched link to a trading page downloads that page's wallet code (the header tabs did, before 2026-12-16).
- Tap the header's "Connect wallet": it says "Opening…" while the code downloads, then RainbowKit's list opens.
- A returning wallet: before the page loads, set `localStorage['wagmi.store']` to
  `{"state":{"connections":{"__type":"Map","value":[["u1",{"accounts":["0x…"],"chainId":8453,"connector":{"id":"x","name":"x","type":"x","uid":"u1"}}]]},"chainId":8453,"current":"u1"},"version":2}`:
  wallet code must load only after the `load` event. With `current` naming no saved connection and no `afterbook-wallet-connected` key, it must not load at all.
- Click from a light page to `/markets` and back: no full reload (a value set on `window` survives).

## Verifying the deployed site

After a merge, wait for the Vercel production deployment to be `Ready`
(`vercel ls`), then check the live site, not just the build: status
codes with `curl`, and a browser run (the `puppeteer-core` recipe works
against `https://afterbook.app` for read-only checks) for anything
rendered client-side.

## Local production build: region gate, wallet states, build gotchas

- **Region gate.** A local `next start` never receives Vercel's
  `x-vercel-ip-country` header, so the gate fails closed: Lot Lab's
  "Open on Aerodrome" / "Add liquidity" buttons and the Baskets panel are
  disabled ("Region could not be detected"). That is correct, not a bug.
  To click through the enabled state in your own browser without
  `next dev`, run a tiny header-adding proxy (local only):

  ```js
  // geoproxy.mjs: localhost:3001 -> localhost:3000 plus the Vercel header
  import http from 'node:http';
  http.createServer((req, res) => {
    const up = http.request({ host: '127.0.0.1', port: 3000, path: req.url, method: req.method,
      headers: { ...req.headers, host: 'localhost:3000', 'x-vercel-ip-country': 'DE' } },
      (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end('upstream down'); });
    req.pipe(up);
  }).listen(3001, '127.0.0.1');
  ```
- **Wallet UI states** (connected, wrong network, switch failed): render
  `WalletButtonView` (props only) on a temporary page. Do **not** mount a
  second `WagmiProvider` with a mock connector inside the root layout: it
  looped ("Maximum update depth exceeded"; the cause was not found, and
  giving it its own `storage: null` did not help). Read URL state in a
  `useEffect`, not during render, or hydration mismatches. The layout's
  header has its own `.wallet-connect-btn`, so scope selectors to your
  test host (`#host .wallet-connect-btn`). Delete the temp page, then
  `rm -rf .next/dev` before the final build: a prior `next dev` run leaves
  generated types that still import the deleted page and fail the build
  with "Cannot find module '../../../app/tmp-…/page.js'".
- **See market-hours wording without waiting for the market.** Intercept
  `/api/tape` (puppeteer `setRequestInterception`), fetch the real tape from
  `127.0.0.1:3000`, then rewrite `session.state` (`'pre-market'`,
  `'after-hours'`, `'open'`) and each row's `cashPriceType`, `cashLastUsd`
  and `basisBp` (for a mixed tape give only some rows the extended-hours type: the table header should then read "Cash (latest)"); also patch `window.setInterval` in `evaluateOnNewDocument`
  so the 20s tape poll fires quickly, and wait with
  `waitUntil: 'domcontentloaded'` (a fast poll never lets the network go
  idle). Check the hero sentence and the cash-card label per state. Note:
  with no real extended-hours print (`cashPriceType === 'regular'`) the hero
  must say "Friday's close", never "pre-market price".
- **Link-preview cache:** after a card change, `curl` a page and check its `og:image` / `twitter:image` URL ends in the new `v=N` (`curl -s <url> | grep -o 'content="[^"]*image[^"]*"'`); a shared URL (`?s=x&sym=NVDAc&theme=light`) must keep `sym` and `theme` in it, and `robots.txt` must not disallow it. A shared link's card is cached by URL, so test a preview with a fresh `s` value.
- **Share cards** come from one PNG route: `curl -s 'localhost:3000/card?page=today&sym=METAc&theme=light' -o card.png` (pages: `home`, `stock&sym=`, `today[&sym=]`, `build&spec=`, `borrow`, `meme&addr=`, `agents`, `plan&id=` (a saved plan link; an unknown id draws the plain card); `theme=light` or dark by default; anything unknown is a 404) and open the file, in both themes. They render with satori, so a conditional wrapper must be a real flex `<div>` (a bare Fragment reorders children), and the content must fit in 1200x630 (check the bottom line is not crowded). Keep the bottom-left corner clear: X overlays the alt text there (the footer line is bottom-right). To check the Share button end to end, set `localStorage['afterbook-theme']` with `evaluateOnNewDocument`, click `.share-wrap .btn`, and compare the stock on screen with `sym` in the "Post on X" link and in the "Download card" href. **Share snapshots:** `curl -X POST -H 'content-type: application/json' -d '{"card":{"page":"stock","sym":"AAPLc"}}' localhost:3000/api/share` returns `{id, text}`; then `/card?page=stock&sym=AAPLc&s=<id>` must show the number in `text` even after the live gap moves (wait 30 s and compare with the card without `s`). Locally this writes `share:<id>` keys (30-day TTL) to the shared production Redis: harmless, but keep it to a few. In a browser, the panel says "Freezing the numbers…" first, then the X link's sentence and the Download href carry the same `s`.
- **Wallet window on a phone:** emulate it with `page.setUserAgent(<iPhone UA>)` plus `isMobile`/`hasTouch` viewport, load with `waitUntil: 'domcontentloaded'`, click the header "Connect wallet". In a normal phone browser the RainbowKit list must hold exactly `rk-wallet-option-base` then `rk-wallet-option-walletConnect` (since 2026-11-03); tapping WalletConnect must open its "All Wallets" window (a `w3m-modal` element; its list is in shadow DOM, and puppeteer's `pierce/` selector threw on it, so look for the tag name in `document.querySelectorAll('*')`). On desktop, clicking Base must open a `keys.coinbase.com` window. With a fake `window.ethereum` injected (a wallet app's own browser) and on desktop the RainbowKit list must show instead (desktop: Base, Browser Wallet, Coinbase Wallet, Rabby Wallet, Rainbow, Trust, OKX, Zerion, WalletConnect; no MetaMask). **Do not** set the `x-vercel-ip-country` extra header for this test: it is sent to every request, and WalletConnect's API rejects it in the CORS preflight (a false "wallets never load"). Console CSP errors name what to allow (`blob:` images, `verify.walletconnect.org`); the Google Fonts one is expected. The real hand-off to a wallet app can only be tested on a phone.
- **A connected wallet, headlessly** (e.g. the connected Baskets screen): inject a fake injected provider with `evaluateOnNewDocument`: `window.ethereum = { request: async ({ method }) => ... }` answering `eth_accounts`/`eth_requestAccounts` with one address, `eth_chainId` `'0x2105'` (Base), `net_version` `'8453'`, `wallet_switchEthereumChain` null, and **refusing everything else** (so it can never sign or send), plus no-op `on`/`removeListener`. wagmi reconnects by itself (the header shows the address); if not, open the Connect window and click `rk-wallet-option-injected`. Use a public address, load through the geo proxy (`localhost:3001`) so `/api/baskets/*` pass the region gate, and **never click** Send USDC, Enroll, Withdraw or Start: only read and measure. It reads real Glider data through the local read-only key. Check at 390, 360 and 320px that `document.documentElement.scrollWidth` does not exceed the viewport (long addresses once pushed the page wider).
- **Basket buys** (`/build/<spec>` → Buy it): the fake-wallet recipe above through the geo proxy on a 3-leg basket (`NVDAc-40_AAPLc-30_METAc-30`, $100). Run three cases: decline the approval (only `approve` USDC → router, exactly the total, with the suffix; nothing bought); approve with a fake hash, then decline the first swap (stops, "Review the rest" offered); fake hashes for everything with intercepted receipts (one approval, then one router swap per leg, `amount` = that leg's share, `dstReceiver` = the account, each with the suffix). Leaving (2026-12-24): with a request open, and again in the pause after a stock, press Back or a header link (a click, not a reload), then answer the open request with a fake hash: no new request may follow within 15 s, and a notification that stays must say what was bought and what wasn't. A full `/rules` rebalance run (a rule seeded in `localStorage['afterbook-rules']`) must end without "You left". Decode the recorded calldata with viem's `decodeFunctionData` and the router's `swap` ABI from `lib/swap/swap.ts`. Each run uses about 3–6 `/api/swap/build` calls of the 30-per-minute limit. Sells: switch to "Sell basket" and use an account that holds the stock tokens; Aave's Equities Hub `0xa4d5…864E` holds all seven (read-only use with the fake wallet). Sell 1% so each leg stays under $25k (by 2026-11-03 the hub's 1% of NVDAc was already over it and the panel correctly refused; the NVDAc pool address, 1% ≈ $5k, works for a one-leg sell), and expect per leg an approval of that token for exactly the leg amount, then a router swap with `srcToken` = the stock, `dstToken` = USDC and `dstReceiver` = the account.
- **In-app Aave loans** (`/borrow#borrow-here`; real money, nothing sent): (1) `eth_simulateV1` from a real holder of a stock token (an EOA from recent NVDAc `Transfer` logs) of approve(spoke, x) then `multicall([supply, setUsingAsCollateral, borrow])` with the Builder Code, then approve USDC + `repay(usdcReserve, MAX)` and `withdraw(stockReserve, MAX)`: all `ok`, balances back to the start less a unit of interest. (2) Real borrowers for the panel's read side come from the spoke's own logs (`getUserAccountData` with `borrowCount > 0`, prefer EOAs); the panel's health must equal Aave's. (3) Fake wallet through the geo proxy, tick `#borrow-here .eligibility`: fresh borrow (approve exactly the added stock to the spoke, then one `multicall` with the three calls for the account), partial repay from a borrower holding USDC (approve + `repay`), withdraw Max on a borrower (one `withdraw`, and simulate that amount: it must pass, 10% more must revert). A wallet without enough USDC must get "does not hold enough USDC". Leaving (2026-12-24): click a header link with the approval open, sign it with a fake hash, and no `multicall`, `repay` or `supply` may follow; the notification must name the open Aave approval, and the eligibility box must be locked during the run. Phone 390px in both themes. **Shut market and paused feeds** (2027-01-01): answer `/api/tape` with every `tokenUsd` 10-20% lower (the browser's clock must be in a weekend, holiday or night: patch `Date` if it isn't): the health at Base's price shows for a first loan too, the extra tick appears under 1.25, and the button stays off until it is ticked; an old `fetchedAt` says the price can't be checked. Rewrite the RPC answer of the registry's `getOracleParams` to `paused`: Borrow and Withdraw are off, while Repay and adding collateral still reach the wallet.
- **In-app lending** (`/borrow#lend-here`; real money, nothing sent): (1) `eth_simulateV1` from an address holding USDC (Morpho Blue `0xBBBB…FFCb` works, read-only) of approve(spoke, x) + `supply(usdcReserve, x, addr)`, then `withdraw` part and `withdraw(MAX)`: all `ok`, back to the start less a unit; a second `supply` without approval reverts. (2) Real lenders come from the spoke's `Supply` logs for the USDC reserve (`reserveId` 7 on 2026-11-03). (3) Fake wallet through the geo proxy, tick `#lend-here .eligibility`: deposit $100 (exactly `approve(spoke, 100e6)` then `supply(7, 100e6, account)`, both with the suffix), 30000 shows the $25,000 cap, and on a real lender Withdraw → Max sends one `withdraw(7, MAX, account)` and a typed 10 sends `withdraw(7, 10e6, account)`. Phone 390px in both themes.
- **Telegram alerts:** test the rules as pure functions (`nextBasisState` and `findStock` in `lib/alerts/alerts.ts` / `lib/stocks/tokens.ts`) with a `tsx` script that replays a wobbling gap through the old and new rule. Loan alerts the same way: replay a health sequence through `nextLoanState` (`lib/lending/loanHealth.ts`; include `null` for a failed read and `'no-loans'`), and read real wallets with `getWalletLoans` (`lib/lending/loanPositions.ts`, read-only). Find real borrowers from the Aave spoke's `Borrow` logs on `base-rpc.publicnode.com` (`mainnet.base.org` refuses `eth_getLogs` ranges) or Morpho's API `marketPositions(where: {marketUniqueKey_in, borrowShares_gte: "1"})`, and compare health with `getUserAccountData` and Morpho's `healthFactor`. **Never POST to `/api/telegram/webhook` or call `/api/cron/alerts` from a local machine:** `.env.local` shares production's Redis (a fake chat would be stored and the cron would message real chats). The bot's @username is `afterbook_bot` and its profile picture is set in BotFather (`/setuserpic`), not from code.
- **Seeing exactly what a wallet would be asked to send** (e.g. the Builder Code suffix on the deposit): use the fake-wallet recipe above, but answer `eth_sendTransaction` by recording `params[0]` in `window.__sent` and **throwing an error with `code: 4001`** (user rejected), never returning a hash, so nothing can go onchain. Load `/baskets` through the geo proxy with the owner's public address, type `1` in the amount box and click Send USDC; then check the recorded `data`: selector `a9059cbb`, the deposit address and `1000000`, ending with the 29-byte suffix `62635f68656267363174340b00` + `8021`×8. The UI then says "Signature declined in your wallet — nothing was submitted." Recreate `geoproxy.mjs` in the scratchpad if it has vanished (the scratchpad gets cleaned).
- **In-app swaps** (`lib/swap/swap.ts`, `SwapPanel.tsx`, the shared wallet steps in `useSwapWallet.ts`; real money). Three checks, none of which sends anything:
  0. Meme buys: `SWAP_FEE_BPS=20 SWAP_FEE_RECIPIENT=<payout> npx tsx --conditions=react-server .claude/skills/verify/meme-swap-check.mts` (9 tamper cases, including any fee at all, plus simulated BLUECHIP buys with USDC from Morpho Blue and with NVDAc from the first holder with enough: a market-maker wallet, else the NVDAc pool). The allowlist and liquidity-floor refusals need the app's cache: check them through `/api/swap/quote?meme=…&payWith=…` on a local build (unknown meme, thin meme, wrong pay token, over $1,000; the swap limiter allows 30 calls a minute, so pace a loop). For the fake-wallet run on a meme page, the approval answered with a made-up hash needs its receipt faked by intercepting the page's RPC POSTs (with an `access-control-allow-origin` header, or the browser drops it).
  1. `SWAP_FEE_BPS=20 SWAP_FEE_RECIPIENT=<payout> npx tsx --conditions=react-server .claude/skills/verify/swap-check.mts` from the repo root (the flag is needed since 2026-11-12: `lib/swap/swapBuild.ts` is `server-only`, which refuses to load without it): tampered calldata must be refused (9 cases) and `eth_simulateV1` of approve + the built swap (Builder Code appended) from Morpho Blue (USDC) and the first NVDAc holder with enough for the sell (a market-maker wallet, empty by 2026-11-12, else the NVDAc pool, which a sell's route can spend from) must succeed for a buy and a sell, with the fee reaching the recipient. Run it again with the fee variables unset: nothing may reach the recipient. The stock tokens are precompile-like (no storage reads in an access list), so state overrides cannot fake a balance; simulating from a real holder is the way.
  2. Fake wallet in a real browser, local production build behind the geo proxy, account = the NVDAc pool address (a public address with USDC and NVDAc): type an amount, Review, Buy. With no allowance the wallet must be asked for `approve` on USDC with spender `0x6131…37b5`, the exact amount and the Builder Code suffix; answering that with a made-up hash (and answering `eth_getTransactionByHash` / `eth_getTransactionReceipt` for it via request interception) must lead to the swap request: `to` = the router, selector `0xe21fd0e9`, calldata ending in the suffix. Decline with code 4001 and the panel must say "Declined in your wallet — nothing was submitted." After a faked approval the allowance onchain is still zero, so the rebuild often reports "The price moved since you reviewed it" and the next confirm asks for the approval again: also answer the allowance `eth_call` (selector `0xdd62ed3e`, from the page's RPC POSTs) with the amount the fake approval named, and the run reaches the swap request. Check 390px light and desktop dark, and no horizontal overflow. Clear the Lot Lab amount first (the field is prefilled; typing appends).
  3. Routes: `/api/swap/quote` 403 without the country header, 400 on an unknown symbol, 400 over $25,000, 400 on a stock buy over 10% of its pool depth (swap-check.mts tests it on a tracked pool it picks live at $20k-$150k of depth; a fixed SONYc pick broke when that pool fell to ~$51 on 2026-11-12); `/api/swap/build` 400 on a bad account; `/api/swap/stats` 401 without the cron bearer.
  The first real swap after a change is a tiny one the owner signs.
- **Leaving the Basis Tilt panel** (2026-12-24): intercept **every** `/api/baskets/*` request and answer it with made-up data, so nothing reaches Glider (the account must be the one `depositAccount.ts` derives for the fake wallet). Press "Withdraw as USDC", leave, then answer the first signature: no second signature and no `/withdraw/signature` call may follow. Leave on the second signature instead: once signed, the withdrawal is still submitted and followed. Then the double-start cases (2026-12-25): switch wallet (or leave) and come back after signing (buttons locked with a note until it ends) and with a request still open (a note, and a button to carry on).
- **Seeing the "Glider has not counted it yet" state:** with the fake wallet, intercept `/api/baskets/portfolio` in puppeteer, fetch the real response from `127.0.0.1:3000` and set `positions.totalValueUsd = '0.00'` and `positions.assets = []`. The real USDC balance still comes from the chain. For a send test use an amount below the wallet's balance, and have the fake wallet answer `eth_sendTransaction` with a made-up hash (`0x` + 32 repeated bytes) so nothing real is sent.
- **Web Analytics:** locally `/_vercel/insights/script.js` is a 404 (the route only exists on Vercel), so a local check can only show the request is made and not blocked by the CSP. Confirm on the live site: that request returns 200 and the Vercel Analytics tab shows a visit within a minute.
- **Button consistency:** inventory every `button, a.btn, [role=button]` on `/`, `/today`, `/baskets`, `/baskets/risks` (tick the Execute checkbox first) and group by computed height / font size+weight / radius / filled. Everything that is an action must land in two groups: 44px 14px/700 pill solid and the same outline. Icon circles, size chips and the thin-books text toggle are the only other kinds.
- **Share button:** it must be the same on every page (compare computed size, font, radius on `/` and `/today`; it is the standard `.btn btn-secondary` pill). Test the panel items' hrefs (decode the X intent URL), the download target (`curl` it: 200 `image/png`), Esc and outside click, and the phone panel inside 390px. Headless Chrome has no `navigator.share`: stub it in `evaluateOnNewDocument` to see the "Share via…" item and what it receives. Clipboard needs a real `page.click` (not `element.click()` in `evaluate`) plus `overridePermissions` for `clipboard-read`/`clipboard-write`, otherwise the write is silently refused.
- **Crawler files:** `curl localhost:3000/robots.txt` and `/sitemap.xml` (locally the URLs say `http://localhost:3000`; on production they must say `https://afterbook.app/...`, check after each deploy that touches `lib/share/siteUrl.ts`).
- **The browser-test library can disappear** from the scratchpad (a half-deleted `node_modules/puppeteer-core` gives "Cannot find package .../index.js"): `rm -rf node_modules/puppeteer-core && npm install puppeteer-core` in the scratchpad, never in the project.
- **Gate commits on the build.** Chain `npm run build > log 2>&1 && git
  commit …`; with `;` a failed build still gets committed and a PR opened.
- **Quoting external links.** For a `t.me/<name>` link, `curl` the page
  and read `og:title`: "Contact @name" means no such user (a bot's real
  page shows its name). Confirm a bot's username with Telegram's `getMe`.
- Phone-width checks: price cards sit two per row under the hero and the
  hero's trade button should be on the first screen at 390px.

## Wallet-connect modal — dev-mode CPU gotcha

Both My Lots' own "Connect wallet" and the header's "Connect wallet"
button (`app/components/layout/WalletConnectButton.tsx`) open the same
RainbowKit multi-wallet picker (`app/components/layout/WalletProviders.tsx`, `lib/wallet/wagmiConfig.ts`; on pages without wallet code the header button loads it on a tap, `LightWalletButton.tsx`)
instead of grabbing `window.ethereum` directly — they read the same
global wagmi account state, so testing either one is equivalent. Once
connected, clicking the button opens an account panel (it does not
disconnect); on a non-Base network it turns amber ("Wrong network").
**Under `npm run dev` specifically**, loading
the page has been observed to spin up a Chrome renderer process that
climbs to 60%+ CPU and keeps climbing — confirmed via `ps aux` showing
one PID monotonically increasing over ~30s, and confirmed it does NOT
stop on its own even after the tab is closed (only `kill -9`ing the
renderer PID stops it). Root-caused to React 19's dev-only strict-mode
double-invocation interacting with wagmi/RainbowKit's connector setup —
confirmed by testing the identical code as a production build
(`npm run build && npm run start`) under repeated, sustained `ps aux`
monitoring (20s+, including opening the connect modal) with zero runaway
CPU. So this is a `next dev`-only artifact, not a bug that reaches
production/Vercel (React never double-invokes in production regardless
of `reactStrictMode`) — but it's a real hazard while developing locally:
if a Chrome tab feels stuck after touching My Lots in dev, check
`ps aux | grep -i "chrome.*renderer"` for a PID climbing over time and
`kill -9` it rather than waiting it out or repeatedly reloading (reloading
without killing the old renderer compounds the problem — each stuck tab
keeps consuming CPU even after "closing" it in the UI). Prefer verifying
wallet-connect changes specifically against `npm run build && npm run
start` rather than `npm run dev` for this reason.

## Cache-aware timing

`/api/depth` and `/api/v1/x402/history` both call
`getCachedLiquidityDistribution` (lib/market/depth.ts), which holds a 60s
in-memory cache per symbol — a repeat call to the same symbol inside
that window returns near-instantly and is NOT exercising a fresh
tick-bitmap/`ticks()` scan. To time or test the real cold-path RPC
work, either use a symbol not hit in the last 60s or wait out the TTL.
On local dev (single persistent process) this cache is reliable; on
Vercel it's per-warm-instance, so production timings are noisier and
don't cleanly separate into "cold" vs "cached" the way local ones do.
