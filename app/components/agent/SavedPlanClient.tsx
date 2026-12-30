'use client';

// An agent's saved plan, or one the person asked the Telegram bot for (/plan/<id>, lib/agent/planLink.ts). The server ran the plan's checks again for this
// view; a buy is offered only where they still pass, at most the amount the agent was shown, through the
// normal swap panel (one stock) or basket buy (the whole basket, one signature with Base Account), behind
// the same region gate and eligibility box as /plan. Nothing is sent without the person's signature.
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { GeoInfo } from '@/lib/server/geo';
import type { PlanLeg } from '@/lib/agent/plan';
import type { RecheckedBuy, SavedPlan, basketRecheck } from '@/lib/agent/planLink';
import { getStock } from '@/lib/stocks/tokens';
import { AUTO_PICK_HOLD } from '@/lib/agent/limits';
import { usd, usdExact } from '@/lib/format';
import { SwapPanel } from '../swap/SwapPanel';
import { BasketBuyPanel } from '../baskets/BasketBuyPanel';
import { PlanLegCard } from './PlanLegCard';
import { PlanLinkShare } from './PlanLinkShare';
import { PlanReceipts } from './PlanReceipts';
import { LocalTime } from '../ui/LocalTime';
import type { ReceiptView } from '@/lib/agent/planReceipt';
import { EligibilityText } from '../ui/EligibilityText';

type Recheck = { legs: PlanLeg[]; checkedAt: number; buys: RecheckedBuy[]; basket: ReturnType<typeof basketRecheck> | null; gapNotes: string[] };
type Props =
  | { state: 'missing' | 'error' }
  | { state: 'ok'; saved: SavedPlan; recheck: Recheck | null; geo: GeoInfo; receipts?: ReceiptView[] };

const UNKNOWN_BUY =
  'Your wallet sent this buy, but whether it went through couldn’t be read, so it isn’t offered again here. Check your wallet activity or Portfolio first; if nothing was bought, reload this page to try again.';

const ticker = (sym: string) => getStock(sym)?.cashTicker ?? sym;

export function SavedPlanClient(props: Props) {
  if (props.state !== 'ok') {
    return (
      <main className="plan-page">
        <header className="top">
          <h1>{props.state === 'missing' ? 'Plan not found' : 'Couldn’t load this plan'}</h1>
        </header>
        <p className="plan-intro">
          {props.state === 'missing'
            ? 'This link has expired (plan links last 7 days) or isn’t complete. Ask for a new one (from the agent, or /plan in the Telegram bot), or make your own plan.'
            : 'The plan couldn’t be read just now. Reload the page in a moment.'}
        </p>
        <p className="geo-note">
          <Link href="/plan" className="page-link">
            Make your own plan<span className="arrow">→</span>
          </Link>
        </p>
      </main>
    );
  }
  return <SavedPlanView {...props} />;
}

function SavedPlanView({ saved, recheck, geo, receipts = [] }: { saved: SavedPlan; recheck: Recheck | null; geo: GeoInfo; receipts?: ReceiptView[] }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  // Only the symbol is kept: the amount always comes from the latest recheck, so "Check again" can never
  // leave a panel open for a stock that stopped passing, or at an older, higher amount.
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [eligible, setEligible] = useState(false);
  // `buyTaken`: the wallet took a buy (it stays set when the outcome can't be read: the panel then gives way to a note, so no second buy is offered).
  // `panelBusy`: the swap panel is preparing, approving or sending; a recheck then could replace it mid-buy.
  const [buyTaken, setBuying] = useState(false);
  const [panelBusy, setPanelBusy] = useState(false);
  /** Stocks an earlier try bought, or may have, after the person stopped waiting for it: not offered again on this visit. */
  const [lateOf, setLateOf] = useState<string[]>([]);
  const buying = buyTaken || panelBusy;
  // One buy per stock (and one basket) from this page: each closes once bought.
  const [bought, setBought] = useState<string[]>([]);
  const [basketBought, setBasketBought] = useState(false);
  const [basketUnknown, setBasketUnknown] = useState(false);
  const [basketMissed, setBasketMissed] = useState<string[]>([]);
  const basket = saved.kind === 'basket' ? saved.brief : null;
  const selected: RecheckedBuy | undefined =
    selectedSymbol && !bought.includes(selectedSymbol) ? recheck?.buys.find((b) => b.symbol === selectedSymbol) : undefined;
  const selectedStock = selected ? getStock(selected.symbol) : undefined;
  // Who asked for it: an agent (x402, MCP) or the person themselves through the Telegram bot's /plan (2026-11-22).
  const byBot = saved.via === 'telegram';
  const shownTo = byBot ? 'the bot showed you' : 'the agent was shown';
  const basketStocks = (basket?.basket ?? []).map((l) => ({ symbol: l.symbol, decimals: getStock(l.symbol)?.decimals ?? 8 }));

  const gate = (buy: React.ReactNode) =>
    geo.nonUs === true ? (
      <>
        <label className="eligibility">
          <input type="checkbox" checked={eligible} onChange={(e) => setEligible(e.target.checked)} disabled={buying} />
          <EligibilityText />
        </label>
        {/* A recheck on its way can replace the panel: nothing new can be started in it until it lands. */}
        {eligible ? <div className="basket-panels" inert={refreshing && !buying}>{buy}</div> : <p className="geo-note">Tick the box above to review the buy.</p>}
      </>
    ) : (
      <p className="geo-note geo-note-blocked">
        {geo.us
          ? "Trading is off in the United States: Coinbase's stock tokens aren't offered there. The plan itself still shows."
          : "Trading is off because we couldn't tell which country you're in (a VPN or privacy setting can hide it). The plan itself still shows."}
      </p>
    );

  return (
    <main className="plan-page">
      <header className="top">
        <h1>{basket ? 'Your basket' : 'Your plan'}</h1>
      </header>
      <p className="plan-intro">
        {byBot ? `You asked Afterbook’s Telegram bot for this ${basket ? 'basket' : 'plan'}.` : `An agent asked Afterbook for this ${basket ? 'basket' : 'plan'} and sent you the link.`} Afterbook’s code chose every stock and amount; the
        checks ran again when you opened this page, and you can buy only what still passes, once each on this visit, up to the amounts {shownTo}. Nothing is
        bought until you review a buy and sign it in your own wallet. This is a tool for your own decisions, not financial advice.
      </p>

      <PlanLinkShare title={basket ? 'A basket on Afterbook' : 'A plan on Afterbook'} />

      <section className="panel plan-result">
        <h2>Checked now</h2>
        <p className="plan-meta">
          <span>Made <LocalTime ms={saved.at} /></span>
          {recheck && (
            <>
              {' · '}
              <span>checked again <LocalTime ms={recheck.checkedAt} /></span>
            </>
          )}
        </p>
        <div className="basket-row">
          <button type="button" className="btn btn-secondary" disabled={refreshing || buying} onClick={() => startRefresh(() => router.refresh())}>
            {refreshing ? 'Checking…' : 'Check again'}
          </button>
        </div>

        {!recheck ? (
          <p className="geo-note geo-note-blocked" role="alert">
            The checks couldn’t run again just now, so buying is off. Try “Check again” in a moment.
          </p>
        ) : (
          <>
            {/* How much of a gap is the stock's own move, and how similar ones ended (lib/agent/planPastGaps.ts). Above the cards: a
                card's Review button scrolls to the buy, past anything under them. */}
            {recheck.gapNotes.length > 0 && (
              <div className="plan-swap">
                <h3>Before you buy: about these gaps</h3>
                <ul className="plan-reasons">
                  {recheck.gapNotes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            )}
            <ul className="plan-legs">
              {recheck.legs.map((leg) => {
                const buy = recheck.buys.find((b) => b.symbol === leg.symbol);
                return (
                  <PlanLegCard key={leg.symbol} leg={leg}>
                    {buy && bought.includes(leg.symbol) && <p className="plan-hint">Bought from this page.</p>}
                    {!buy && leg.verdict === 'buy' && AUTO_PICK_HOLD[leg.symbol] && (
                      <p className="plan-hint">
                        <span className="trade-top-new">Settling</span> Not offered from a plan link while the amount in its pool still changes a lot; you can still buy it on its{' '}
                        <Link href={`/${leg.symbol}#execute`} className="emph-link">
                          own page
                        </Link>
                        .
                      </p>
                    )}
                    {buy && !bought.includes(leg.symbol) && (
                      <div className="basket-row">
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={buying}
                          onClick={() => {
                            setSelectedSymbol(buy.symbol);
                            requestAnimationFrame(() => document.getElementById('plan-link-buy')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
                          }}
                        >
                          Review {usd(buy.usd, 0)} of {leg.symbol}
                        </button>
                      </div>
                    )}
                    {buy?.wasUsd != null && <p className="plan-hint">{byBot ? 'The bot showed you' : 'The agent was shown'} {usd(buy.wasUsd, 0)}; checked now, {usd(buy.usd, 0)} fits your limits.</p>}
                  </PlanLegCard>
                );
              })}
            </ul>

            {!basket && recheck.buys.length === 0 && (
              <p className="geo-note">Nothing in this plan passes its checks right now, so there is nothing to buy. Check again later, or make your own plan.</p>
            )}

            {!basket && selected && selectedStock && (
              <div className="plan-swap" id="plan-link-buy">
                <h3>
                  {selected.symbol} · at most {usd(selected.usd, 0)}
                </h3>
                <p className="geo-note">
                  The swap below gets a fresh quote and runs the usual checks. It starts at the plan’s amount and won’t go above it. If needed, your
                  wallet asks you to approve exactly the amount you review, then the swap (with Base Account, both in one signature). If you stopped an earlier
                  try after approving, that approval may still be open: a new try can use it, or revoke it on{' '}
                  <Link href="/portfolio#approvals" className="emph-link">
                    Portfolio
                  </Link>
                  .
                </p>
                {(buyTaken || lateOf.includes(selected.symbol)) && !panelBusy ? (
                  <p className="geo-note geo-note-blocked">{UNKNOWN_BUY}</p>
                ) : gate(
                  <SwapPanel
                    key={`${selected.symbol}-${selected.usd}`}
                    stock={selectedStock}
                    defaultUsd={selected.usd}
                    maxUsd={selected.usd}
                    maxLabel="This plan’s buy"
                    buyOnly
                    source={byBot ? 'telegram' : 'agent'}
                    planId={saved.id}
                    onBusy={setPanelBusy}
                    onBuyStarted={(late) => (late ? setLateOf((l) => [...l, selected.symbol]) : setBuying(true))}
                    onBought={() => {
                      setBuying(false);
                      setBought((b) => [...b, selected.symbol]);
                      setSelectedSymbol(null);
                    }}
                    onBuyFailed={() => setBuying(false)}
                  />,
                )}
              </div>
            )}

            {basket && recheck.basket && (
              <div className="plan-swap" id="plan-link-buy">
                <h3>Review &amp; buy the basket</h3>
                {/* Not while a run is going: an earlier try signed late can end up here in the middle of a newer one. */}
                {basketUnknown && !panelBusy ? (
                  <p className="geo-note geo-note-blocked">
                    Your wallet sent a swap for this basket, but whether it went through couldn’t be read, so the basket isn’t offered again here. Check your wallet
                    activity or Portfolio to see what was bought{basketMissed.length > 0 && ` (not bought: ${basketMissed.join(', ')})`}.
                  </p>
                ) : basketBought && !panelBusy ? (
                  <p className={basketMissed.length ? 'geo-note geo-note-blocked' : 'geo-note'}>
                    {basketMissed.length
                      ? `This basket stopped partway. Not bought: ${basketMissed.join(', ')}. What was bought is under Portfolio, where you can also revoke what the router may still spend.`
                      : 'Bought from this page. Your stocks are under Portfolio.'}
                  </p>
                ) : recheck.basket.ok && basket.basket ? (
                  <>
                    <p className="geo-note">
                      {basket.basket.map((l) => `${ticker(l.symbol)} ${l.weightPct}%`).join(', ')}, at most {usd(recheck.basket.usd, 2)} in all. One
                      approval of exactly the total, then one swap per stock, each rebuilt and checked before you sign. With Base Account it is one
                      signature and goes through whole or not at all; other wallets sign each swap in turn and can stop partway.
                    </p>
                    {gate(
                      <BasketBuyPanel
                        key={`${saved.id}`}
                        legs={basket.basket}
                        stocks={basketStocks}
                        defaultUsd={recheck.basket.usd}
                        maxUsd={recheck.basket.usd}
                        maxLabel="This basket"
                        source={byBot ? 'telegram' : 'agent'}
                        planId={saved.id}
                        onBusy={setPanelBusy}
                        onUnknown={() => setBasketUnknown(true)}
                        onRunDone={(r) => {
                          setBasketBought(true);
                          setBasketMissed(r.notBought);
                        }}
                      />,
                    )}
                  </>
                ) : (
                  <>
                    <p className="geo-note">This basket doesn’t pass its checks right now, so it can’t be bought from this link:</p>
                    <ul className="plan-reasons">
                      {(recheck.basket.ok ? [] : recheck.basket.why).map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {receipts.length > 0 && <PlanReceipts receipts={receipts} byBot={byBot} />}

      <section className="panel">
        <details>
          <summary>
            {byBot ? 'What the bot showed you' : 'What the agent was shown'}, <LocalTime ms={saved.at} />
          </summary>
          <p className="plan-explanation">{saved.explanation}</p>
          <p className="plan-hint">
            {saved.explainedBy === 'claude' ? 'Explained by Claude from the numbers at the time.' : 'Explained in fixed words from the numbers at the time.'}{' '}
            Prices have moved since; the checks above are the ones that count.
          </p>
          {saved.kind === 'plan' ? (
            <ul className="plan-legs">
              {saved.plan.legs.map((leg) => (
                <PlanLegCard key={leg.symbol} leg={leg} />
              ))}
            </ul>
          ) : (
            <ul className="plan-reasons">
              {(saved.brief.picks ?? []).map((p) => (
                <li key={p.symbol}>
                  <strong>{ticker(p.symbol)}</strong>: {usdExact(p.usd)}
                </li>
              ))}
            </ul>
          )}
        </details>
      </section>

      <p className="geo-note">
        <Link href={basket ? '/plan#basket' : '/plan'} className="page-link">
          Make your own {basket ? 'basket' : 'plan'}
          <span className="arrow">→</span>
        </Link>
      </p>
    </main>
  );
}
