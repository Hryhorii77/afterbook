// /terms (2026-12-09): the site-wide terms of use. Base's amplification rules ask apps that move value for terms
// covering applicable law and sanctions, and there were none beyond the baskets' own (/baskets/risks). Every
// statement describes what the code does today and must not promise more: the US check is lib/server/geo.ts, used by
// the swap build and quote routes, the Basis Tilt routes and the pages' panels (Borrow and Lend check in the
// browser only); there is no sanctions screening, age check or record of acceptance. Retention numbers come from
// lib/legal/retention.ts, which the code that stores each record reads too. Bump TERMS_UPDATED and TERMS_VERSIONS
// (lib/legal/terms.ts) with any change.
import type { Metadata } from 'next';
import Link from 'next/link';
import { shareMetadata } from '@/lib/share/shareMeta';
import { PLAN_LINK_TTL_S } from '@/lib/agent/planLink';
import { AGENT_DECLARATION_TTL_S, AGENT_PENDING_MAX_MIN, API_KEY_TTL_S, CLICK_LOG_MAX_ENTRIES, PLAN_FILLS_TTL_S, SHARE_SNAPSHOT_TTL_S, SWAP_RECORD_TTL_S, days } from '@/lib/legal/retention';
import { CONTACT_EMAIL, TERMS_UPDATED, TERMS_VERSIONS } from '@/lib/legal/terms';
import { BUILDER_CODE } from '@/lib/wallet/builderCode';

export const metadata: Metadata = shareMetadata({
  title: 'Terms of use — Afterbook',
  description: 'Who can use Afterbook, what it does and does not do, the risks of trading tokenized stocks, and what it keeps.',
  path: '/terms',
  card: { page: 'home' },
});

export default function TermsPage() {
  return (
    <main>
      <header className="top">
        <h1>Terms of use</h1>
      </header>
      <p className="geo-note" style={{ marginTop: 0 }}>
        Last updated {TERMS_UPDATED}. By using afterbook.app, its API, its MCP server or its Telegram bot, you agree to these terms. If you don&apos;t
        agree, don&apos;t use them. Baskets have their own extra terms on{' '}
        <Link prefetch={false} href="/baskets/risks" className="emph-link">
          basket risks and terms
        </Link>
        .
      </p>

      <section className="panel">
        <h2>Who may use it</h2>
        <ul className="geo-note">
          <li>
            You may not use Afterbook to trade, borrow or lend if you are a US person, or are in the United States or one of its territories.
          </li>
          <li>
            You may not use it if you are in a country or region under comprehensive sanctions (for example Cuba, Iran, North Korea, Syria, or
            the Crimea, Donetsk and Luhansk regions), if you are on a sanctions list (such as those of the US, the UK, the EU or the UN), or if you
            act for anyone who is.
          </li>
          <li>
            You may not use it where your local law doesn&apos;t allow you to trade tokenized stocks. You are responsible for knowing and following
            the laws that apply to you.
          </li>
          <li>You must be at least 18 and able to enter into a binding agreement.</li>
        </ul>
      </section>

      <section className="panel">
        <h2>What Afterbook checks, and what it doesn&apos;t</h2>
        <ul className="geo-note">
          <li>
            The site looks up the country of your IP address. From the US or its territories, it refuses to build or price a trade (the swap
            and quote services behind the trade, plan, basket, rule and memestock panels, and the Baskets service), and the Borrow and Lend
            panels switch off in your browser. This is a best-effort filter, not a compliance control, and a VPN gets around it; using one to do
            so does not make your use permitted.
          </li>
          <li>
            The IP check does not apply to the read-only pages, the free API and MCP server, the Telegram bot, or the agent trade route, which
            relies on the operator&apos;s declaration instead (see &ldquo;Agents and the API&rdquo;).
          </li>
          <li>
            Afterbook does not block sanctioned countries by IP, does not screen wallets against sanctions lists, does not check your age, and
            keeps no record of anyone accepting these terms. The conditions above still apply to you; meeting them is your responsibility.
          </li>
          <li>
            The box you tick before a trade, borrow or lend is your statement that you meet each condition in &ldquo;Who may use it&rdquo; and accept
            these terms; on Borrow, Lend
            and memestocks it also names the risk you accept. The site doesn&apos;t keep a record of the tick.
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2>What Afterbook is</h2>
        <ul className="geo-note">
          <li>
            Software that shows how Coinbase&apos;s tokenized stocks on Base are priced against the real stocks, and builds transactions that you
            review and sign in your own wallet. Trades go through KyberSwap&apos;s router to the stocks&apos; pools on Aero; loans and deposits made
            in the app go to Aave. It also reads Aave and Morpho loans to show their health and send alerts.
          </li>
          <li>
            Afterbook is non-custodial: it never holds your funds or your keys, never signs or sends a transaction for you, and never asks for a
            seed phrase. Anyone who asks for one in Afterbook&apos;s name is not Afterbook.
          </li>
          <li>
            One exception: Baskets (Basis Tilt) run on Glider, a third-party service whose automation key can move the basket account&apos;s funds
            and change its settings. Read{' '}
            <Link prefetch={false} href="/baskets/risks" className="emph-link">
              basket risks and terms
            </Link>{' '}
            before using it. New basket enrollments are paused.
          </li>
          <li>
            Afterbook is not a broker, exchange, bank, investment adviser or issuer, and is not affiliated with Coinbase, Base, the stocks&apos;
            companies, the index funds&apos; managers or the issuer of the tokens.
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2>Not advice</h2>
        <p className="geo-note" style={{ marginTop: 0 }}>
          Nothing on Afterbook is investment, financial, legal or tax advice, or a recommendation to buy or sell anything. Plans, verdicts, sizes,
          baskets and alerts are the result of fixed checks in code; the written explanations next to some of them are generated by an AI model
          (Anthropic&apos;s Claude) and only describe those results. You decide what to trade, and the decision and its outcome are yours.
        </p>
      </section>

      <section className="panel">
        <h2>Your transactions</h2>
        <ul className="geo-note">
          <li>
            You sign every transaction yourself (Baskets are the exception, see above). Read what your wallet shows before you sign: a transaction on Base can&apos;t be reversed, and
            Afterbook can&apos;t cancel, refund or recover it.
          </li>
          <li>
            Afterbook checks each trade before your wallet sees it (checks such as the price and the cost, exact approvals and, for a single swap,
            a dry run on Base). Those checks reduce
            some risks; they don&apos;t remove them, and a trade can still fill worse than shown, fail, or cost network fees when it fails.
          </li>
          <li>Keeping your wallet, its keys and its devices safe is your responsibility.</li>
        </ul>
      </section>

      <section className="panel">
        <h2>You can lose money</h2>
        <ul className="geo-note">
          <li>
            Tokenized stocks, index funds included, are not shares. They are tokens whose backing is the issuer&apos;s claim, which Afterbook does not verify. They
            trade around the clock while the real stock doesn&apos;t, and their price can be far from the stock&apos;s.
          </li>
          <li>
            Many pools are thin. A thin pool&apos;s price may just be its last trade, and a large trade moves it a lot. You may not be able to sell
            when you want, or at the price you expect.
          </li>
          <li>Loans can be liquidated if your collateral falls in value, including while the stock market is closed.</li>
          <li>Memecoins can go to zero.</li>
          <li>
            Afterbook depends on others it doesn&apos;t control: the token issuer, Base, Aero, KyberSwap, Aave, Glider, wallets, price feeds and
            data providers. Any of them can fail, change, pause or be attacked, and so can Afterbook&apos;s own software.
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2>Fees</h2>
        <ul className="geo-note">
          <li>
            Afterbook adds no fee to trades, loans or deposits today. You pay the network&apos;s gas and the pools&apos; and protocols&apos; own
            fees, which are part of the price shown before you sign. Afterbook&apos;s fee would change only after these terms say so.
          </li>
          <li>
            The paid agent routes cost the USDC price listed on{' '}
            <Link prefetch={false} href="/agents" className="emph-link">
              the agents page
            </Link>{' '}
            per call.
          </li>
          <li>
            Every transaction Afterbook asks your wallet to send carries its Builder Code ({BUILDER_CODE}), a short tag at the end of the transaction&apos;s data that
            attributes it to Afterbook onchain. It costs a little gas and moves no money; Base may reward Afterbook for that activity. Baskets, where you sign
            messages for Glider rather than send transactions, don&apos;t carry it.
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2>Agents and the API</h2>
        <ul className="geo-note">
          <li>
            If you run an agent that uses Afterbook, you are responsible for what it does, and these terms apply to you and to the person whose
            wallet it uses. Read{' '}
            <a className="emph-link" href="/AGENTS.md">
              AGENTS.md
            </a>{' '}
            before connecting one.
          </li>
          <li>
            The agent trade route builds trades only for the wallet that paid for the call, and only after the operator declares that the
            wallet&apos;s owner is not a US person and not in a sanctioned country or region, or anywhere local law prohibits tokenized stocks.
            The operator who makes that declaration is responsible for it being true; Afterbook doesn&apos;t verify it.
          </li>
          <li>
            Rate limits apply. Afterbook may refuse or limit any request, caller or wallet, including to protect the service or comply with law.
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2>What Afterbook keeps</h2>
        <ul className="geo-note">
          <li>No account and no identity check. Your wallet address is public onchain; the site reads it to show balances and build trades.</li>
          <li>
            Swaps built by Afterbook: a record of each verified swap (its transaction, stock, side, size in dollars and tokens, source and the wallet as a short hash, which anyone who
            knows an address can recompute, so it is not anonymity), kept {days(SWAP_RECORD_TTL_S)} days. Simple&apos;s Home reads a wallet&apos;s records to show its
            last trades and profit or loss: anyone who knows the address can ask for the same list. A swap made from a plan link is also kept in that plan&apos;s list of fills for{' '}
            {days(PLAN_FILLS_TTL_S)} days; the receipts it shows have no wallet or transaction.
          </li>
          <li>
            Paid agent calls: each payment&apos;s transaction, route, amount and paying wallet address, kept without an end date. The same payment
            is public on Base.
          </li>
          <li>
            Agent trades: each wallet&apos;s declaration (when it first and last asked for a trade, how many times, and the declaration&apos;s wording;
            no IP), kept {days(AGENT_DECLARATION_TTL_S)} days after the last trade built for it. A trade built for an agent&apos;s wallet is noted (the wallet, the token it spends and its two-minute window) until Afterbook has
            looked for it onchain, at most {AGENT_PENDING_MAX_MIN} minutes after the trade expires. Swaps signed by agents&apos; own wallets are listed publicly on{' '}
            <Link prefetch={false} href="/traction" className="emph-link">
              /traction
            </Link>{' '}
            with their transactions, which lead to the wallet; swaps people sign on the site are never listed.
          </li>
          <li>
            Plans: saved plan links for {days(PLAN_LINK_TTL_S)} days. To write a plan&apos;s or basket&apos;s explanation, the finished plan and any
            note you add are sent to Anthropic&apos;s Claude. Stock rules are stored only in your browser.
          </li>
          <li>Shares: the prices frozen when you click Share, for {days(SHARE_SNAPSHOT_TTL_S)} days, so the link&apos;s card matches the post. For a sale you share: the stock and
            your profit or loss in percent, in dollars only if you turn them on, and never your wallet.</li>
          <li>
            Clicks out to Aerodrome: the stock, the amount shown, the venue, your country and the time, in a log of the newest{' '}
            {CLICK_LOG_MAX_ENTRIES.toLocaleString('en-US')} clicks, plus daily totals (count, amount and stock, nothing about you) kept without an
            end date.
          </li>
          <li>
            Working records: most (a trade just built, refusal counters, single-use signature checks) hold the wallet address for a few hours
            at most; the marker that stops one swap being counted twice lasts as long as the swap record, and its transaction leads to the
            wallet.
          </li>
          <li>
            Free API keys: only a hash of the key, when it was made and when it expires, for {days(API_KEY_TTL_S)} days.
          </li>
          <li>
            In your browser: two cookies for a year (your language, and Simple or Pro), and settings such as the theme, hidden amounts, your price limit,
            notifications, your recent plans and stock rules, and whether a wallet was connected. They hold no name or address, but two do hold your address: your wallet&apos;s connection, which the wallet
            software saves so you stay signed in, and a swap you just sent, until it is saved in your history (at most a few days).
          </li>
          <li>
            Page views: counted by Vercel Web Analytics, which uses no cookies and gives Afterbook totals such as pages, referrers, countries
            and devices, not individual visitors.
          </li>
          <li>The Telegram bot: your chat&apos;s alerts and any wallet you ask it to watch, until you send /stop.</li>
          <li>
            IP addresses: used to look up your country, and as the key for rate limits, in memory and in the database, normally for up to two
            days (an in-memory count can last until the server restarts). The hosting provider also sees them.
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2>No warranty, limited liability</h2>
        <ul className="geo-note">
          <li>
            Afterbook is provided as it is and as available, without any warranty. Prices, gaps, depths and other data may be late, wrong or
            missing. Features may change, stop or be removed at any time.
          </li>
          <li>
            To the extent the law allows, Afterbook and the person who runs it are not liable for any loss arising from your use of it, including
            trading losses, liquidations, failed or mistaken transactions, and losses caused by third parties or by software errors.
          </li>
          <li>If any part of these terms can&apos;t be enforced, the rest still applies.</li>
          <li>Afterbook&apos;s source code is MIT licensed on GitHub. Company names and logos belong to their owners.</li>
        </ul>
      </section>

      <section className="panel">
        <h2>Who runs it and changes</h2>
        <ul className="geo-note">
          <li>
            Afterbook is operated by an individual and is not a registered company at this time, so there is no company standing behind it.
          </li>
          <li>
            These terms may change; the date at the top shows the latest version, and using Afterbook after a change means you accept it. The
            versions are listed below, and every change to this page, wording fixes included, is in the{' '}
            <a className="emph-link" href="https://github.com/Hryhorii77/afterbook/commits/main/app/(light)/terms/page.tsx" target="_blank" rel="noopener noreferrer">
              page&apos;s history on GitHub&nbsp;<span className="ext-arrow">↗</span>
            </a>{' '}
            (changes before 16 December 2026 are in its{' '}
            <a className="emph-link" href="https://github.com/Hryhorii77/afterbook/commits/main/app/terms/page.tsx" target="_blank" rel="noopener noreferrer">
              earlier history&nbsp;<span className="ext-arrow">↗</span>
            </a>
            , from before the file moved).
          </li>
          <li>
            Legal, privacy and abuse requests:{' '}
            <a className="emph-link" href={`mailto:${CONTACT_EMAIL}`}>
              {CONTACT_EMAIL}
            </a>
            . Other questions:{' '}
            <a className="emph-link" href="https://x.com/afterbookapp" target="_blank" rel="noopener noreferrer">
              @afterbookapp on X&nbsp;<span className="ext-arrow">↗</span>
            </a>{' '}
            or{' '}
            <a className="emph-link" href="https://github.com/Hryhorii77/afterbook/issues" target="_blank" rel="noopener noreferrer">
              GitHub issues&nbsp;<span className="ext-arrow">↗</span>
            </a>
            .
          </li>
        </ul>
      </section>

      <section className="panel">
        <h2>Versions</h2>
        <ul className="geo-note">
          {TERMS_VERSIONS.map((v) => (
            <li key={`${v.date}-${v.what}`}>
              {v.date}: {v.what}
            </li>
          ))}
        </ul>
      </section>

      <p className="geo-note">
        <Link prefetch={false} href="/more" className="page-link">
          <span className="arrow arrow-back">←</span>Back to More
        </Link>
      </p>
    </main>
  );
}
