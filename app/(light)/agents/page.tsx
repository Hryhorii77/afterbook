// /agents (2026-11-25, for the Stocks Maxxing quest): how an agent uses Afterbook. The free MCP server and the paid
// x402 routes, on one page instead of only in the README. The rule throughout: the agent proposes, Afterbook's code
// checks, and the trade is signed in the trader's own wallet: a person's, or, since 2026-12-03, through the paid trade
// route, the agent's own wallet that paid for it. Afterbook never holds a key or signs. Static text; every tool,
// route and price is the code's own (app/api/mcp/route.ts, app/api/v1/x402/*, lib/server/x402.ts).
import Link from 'next/link';
import { shareMetadata } from '@/lib/share/shareMeta';
import { FREE_KEY, MCP_URL, PAID, TOOLS } from '@/lib/agent/agentDirectory';

export const metadata = shareMetadata({
  title: 'Afterbook for agents',
  description: 'Free MCP tools and paid x402 routes for Coinbase tokenized stocks on Base. The agent proposes, the code checks, and the trader signs in their own wallet.',
  path: '/agents',
  card: { page: 'agents' },
});

const EXAMPLE = `→ make_plan { "symbols": ["NVDAc"], "budgetUsd": 100 }

← { "plan": { "legs": [ { "symbol": "NVDAc", "verdict": "buy",
       "usd": 100, "costBp": 3.4, "gapBp": -2.2 } ] },
     "planUrl": "https://afterbook.app/plan/…" }`;

export default function AgentsPage() {
  return (
    <main className="plan-page">
      <header className="top">
        <h1>Afterbook for agents</h1>
      </header>
      <p className="plan-intro">
        Your agent can plan trades in Coinbase&apos;s tokenized stocks on Base, check loans, and hand a person a link to act, or trade from its own
        wallet. The agent proposes, Afterbook&apos;s code checks every number, and the trade is signed in the trader&apos;s own wallet. Afterbook never
        holds a key or signs.
      </p>

      <section className="panel">
        <h2>Connect, free</h2>
        <p className="geo-note" style={{ marginTop: 0 }}>
          A remote MCP server, no key and no sign-up. Rate-limited per caller; plan links last 7 days.
        </p>
        <h3>Claude Code</h3>
        <pre className="agent-code">
          <code>claude mcp add --transport http afterbook {MCP_URL}</code>
        </pre>
        <h3>Claude Desktop and claude.ai</h3>
        <p className="geo-note">
          Settings → Connectors → Add custom connector, and paste <code>{MCP_URL}</code>.
        </p>
        <h3>Any MCP client</h3>
        <p className="geo-note">
          Streamable HTTP at <code>{MCP_URL}</code>.
        </p>
      </section>

      <section className="panel">
        <h2>Seven tools</h2>
        <div className="agent-table-wrap">
          <table className="agent-table">
            <thead>
              <tr>
                <th>Tool</th>
                <th>What it gives back</th>
              </tr>
            </thead>
            <tbody>
              {TOOLS.map((t) => (
                <tr key={t.name}>
                  <td>
                    <code>{t.name}</code>
                  </td>
                  <td>{t.does}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="geo-note">None of the seven builds or signs a transaction. They read public data; make_plan and make_basket also save the plan so its link works for 7 days.</p>
      </section>

      <section className="panel">
        <h2>From a plan to a signed buy</h2>
        <pre className="agent-code">
          <code>{EXAMPLE}</code>
        </pre>
        <ol className="agent-steps">
          <li>Your agent calls make_plan. Afterbook&apos;s code decides each verdict and size; nothing comes from a model.</li>
          <li>It passes planUrl to the person, in chat or anywhere.</li>
          <li>The person opens it on Afterbook. The checks run again on live prices, and only what still passes is offered, never more than the plan showed.</li>
          <li>They connect their own wallet and sign. With Base Account the approval and the swap are one signature, tried on Base first.</li>
        </ol>
        <p className="geo-note">
          The same plans come from the Telegram bot: send <code>/plan NVDA 100</code> to{' '}
          <a className="emph-link" href="https://t.me/afterbook_bot" target="_blank" rel="noopener noreferrer">
            @afterbook_bot&nbsp;<span className="ext-arrow">↗</span>
          </a>
          .
        </p>
      </section>

      <section className="panel">
        <h2>Pay per call, x402</h2>
        <p className="geo-note" style={{ marginTop: 0 }}>
          For agents that pay their own way: USDC on Base per call over{' '}
          <a className="emph-link" href="https://x402.org" target="_blank" rel="noopener noreferrer">
            x402&nbsp;<span className="ext-arrow">↗</span>
          </a>
          , no key.
        </p>
        <div className="agent-table-wrap">
          <table className="agent-table">
            <thead>
              <tr>
                <th>Route</th>
                <th className="num">Price</th>
                <th>What</th>
              </tr>
            </thead>
            <tbody>
              {PAID.map((r) => (
                <tr key={r.route}>
                  <td>
                    <code>{r.route}</code>
                  </td>
                  <td className="num">{r.price}</td>
                  <td>{r.does}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h2>Trade from the agent&apos;s own wallet</h2>
        <p className="geo-note" style={{ marginTop: 0 }}>
          <code>/api/v1/x402/trade</code> builds a checked trade for the wallet that pays for the call, and that wallet signs and sends it. A buy
          passes the same checks as a plan first. Every trade gets the site&apos;s calldata checks and caps ($25,000, and 10% of the pool, for sells
          too), and is tried on Base before it is handed over when the node supports it. The agent&apos;s operator declares the owner is not a US
          person (<code>notUsPerson=true</code>). Any refusal is free.
        </p>
        <ol className="agent-steps">
          <li>Call it with the stock, buy or sell, and the amount, paying from the wallet that will trade.</li>
          <li>Check the transactions it returns against the router and token addresses in AGENTS.md, then send them in order from that wallet.</li>
          <li>
            Report the swap&apos;s hash to <code>/api/swap/log</code>, so it counts.
          </li>
        </ol>
        <p className="geo-note">
          <a className="emph-link" href="/AGENTS.md">
            How to call it and what to check, in AGENTS.md
          </a>
        </p>
      </section>

      <section className="panel">
        <h2>Free API key</h2>
        <p className="geo-note" style={{ marginTop: 0 }}>
          For the plain JSON tape without MCP or payment. {FREE_KEY.note}
        </p>
        <ul className="agent-steps">
          <li>
            Get a key: <code>{FREE_KEY.issue}</code>
          </li>
          <li>
            Use it: <code>{FREE_KEY.use}</code>
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2>What an agent can&apos;t do</h2>
        <ul className="agent-steps">
          <li>Sign for anyone else: a link ends with a person signing in their own wallet, and a paid trade is built only for the wallet that paid for it.</li>
          <li>Pick amounts past the checks: the code caps every trade at $25,000, 10% of the pool and your cost limit.</li>
          <li>Put its own numbers in a link: a link carries only what the code decided, and the page checks it again.</li>
          <li>Trade for US persons: the site&apos;s own swap is off in the US and its territories; the trade route has no IP check and needs the agent&apos;s operator to declare the owner isn&apos;t a US person.</li>
        </ul>
        <p className="geo-note">
          The{' '}
          <Link prefetch={false} href="/terms" className="emph-link">
            terms of use
          </Link>{' '}
          apply to agents and their operators: you are responsible for what your agent does and for the trade route&apos;s declaration.
        </p>
        <p className="geo-note">
          <Link prefetch={false} href="/traction" className="page-link">
            What people signed so far<span className="arrow">→</span>
          </Link>
        </p>
      </section>
    </main>
  );
}
