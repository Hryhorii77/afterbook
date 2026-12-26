import { formatNextOpen } from '../format';
import { NO_MARKET_LABEL } from '../market/liquidity';
import type { SessionState } from '../market/marketClock';

// Every English text of the translated parts of the site. lib/i18n/uk.ts must have the same keys (its type is this
// object's), so a text added here without its translation doesn't build. Texts with a value in them are functions.
// Not here yet: the swap form, the legal tick box, toasts and every page but the home page (isTranslated in lang.ts).

/** What the real stock's price is, from the row's data (cashPriceType), never from the clock alone. */
export type StockPriceKind = 'live' | 'close' | 'pre-market' | 'after-hours';

const session: Record<Exclude<SessionState, 'open'>, string> = {
  'closed-weekend': 'weekend — cash market closed',
  'closed-holiday': 'market holiday — cash market closed',
  'closed-overnight': 'overnight — cash market closed',
  'pre-market': 'pre-market',
  'after-hours': 'after-hours',
};
const priceKind: Record<StockPriceKind, string> = {
  live: 'Real stock',
  close: 'Real stock, last close',
  'pre-market': 'Real stock, pre-market',
  'after-hours': 'Real stock, after-hours',
};

export const en = {
  lang: {
    /** The switch shows the language it changes to. */
    switchTo: 'УК',
    switchLabel: 'Перемкнути на українську',
    pageInEnglish: '',
  },
  header: {
    home: 'Afterbook home',
    main: 'Main',
    trade: 'Trade',
    markets: 'Markets',
    borrow: 'Borrow',
    portfolio: 'Portfolio',
    more: 'More',
    toLight: 'Switch to light mode',
    toDark: 'Switch to dark mode',
  },
  mode: { label: 'Simple or Pro', simple: 'Simple', pro: 'Pro' },
  simple: {
    loading: 'Loading…',
    title: 'You’re in. Buying here is on its way',
    body: 'Your money, your stocks and a Buy button will be here. Until then, everything works in Pro: switch above.',
    /** The first screen, with no wallet connected. */
    start: {
      title: 'Invest in NVIDIA from $5',
      body: 'Buy stock tokens of real companies day or night, even on weekends. They stay in your own wallet.',
      create: {
        faceId: 'Create account with Face ID',
        fingerprint: 'Create account with your fingerprint',
        passkey: 'Create account with a passkey',
      },
      haveWallet: 'I have a wallet',
      how: 'The first button opens Base Account, Coinbase’s wallet. No password or secret phrase to write down: you confirm with your face, fingerprint or device PIN. If you already have one, sign in there.',
      waiting: 'Finish in the Base Account window. If you don’t see it, tap the first button again.',
      closed: 'The window was closed, so you’re not signed in. You can try again.',
      failed: 'The Base Account window couldn’t open or finish. Allow pop-ups for this site and try again, or use a wallet you have.',
      risk: 'These are tokens, not company shares. Prices can fall.',
    },
  },
  wallet: {
    connect: 'Connect wallet',
    opening: 'Opening…',
    optional: 'Wallet optional: connect to see your lots or trade',
    wallet: 'Wallet',
    wrongNetwork: 'Wrong network',
    connected: 'Connected wallet',
    close: 'Close',
    copy: 'Copy address',
    copied: 'Copied',
    network: 'Network',
    otherNetwork: 'Your wallet is on another network. Afterbook reads and transacts on Base only.',
    checkWallet: 'Check your wallet…',
    switchToBase: 'Switch to Base',
    switchFailed: 'Couldn’t switch. Change the network in your wallet.',
    disconnect: 'Disconnect',
    thisSiteOnly: 'This site only',
  },
  bell: {
    title: 'Notifications',
    button: (on: boolean) => `Notifications, live alerts ${on ? 'on' : 'off'}`,
    close: 'Close',
    sub: 'Choose what interrupts your browsing.',
    live: 'Live market alerts',
    liveBody: 'Popups when a gap passes 100 bp, or the cash market opens or closes.',
    yours: 'Your transactions',
    yoursBody: 'Confirmations and important notices still appear.',
    always: 'Always on',
    recent: 'Recent',
    foot: 'Saved in this browser. Alerts only appear while Afterbook is open.',
    ago: (min: number) => (min < 1 ? 'just now' : min < 60 ? `${min} min ago` : `${Math.round(min / 60)} h ago`),
  },
  home: {
    title: 'Buy, borrow and earn with tokenized stocks on Base 24/7',
    intro: (others: number) =>
      `Apple, Nvidia, Google and ${others} more, priced next to the real stock market. Trade from your own wallet; Afterbook never holds your funds.`,
    marketOpen: (nyTime: string) => `US stock market: open · ${nyTime} ET`,
    marketShut: (state: Exclude<SessionState, 'open'>, nextOpenIso: string) => `US stock market: ${session[state]} · opens ${formatNextOpen(nextOpenIso)}`,
    topTitle: 'Top stocks on Base',
    topNote: 'Biggest pools first',
    stock: 'Stock',
    onBase: 'On Base',
    realStock: 'Real stock',
    priceKind,
    gap: 'Gap',
    buy: 'Buy',
    buyStock: (ticker: string) => `Buy ${ticker}`,
    settling: 'Settling',
    gapNote: 'Gap: how far the price on Base is from the real stock\'s. Green: the token costs more; red: less.',
    settlingNote: '“Settling”: the amount in its pool still changes a lot, so check the cost before you buy.',
    seeAll: (n: number) => `See all ${n}`,
    planTitle: 'Plan before you buy',
    planNote: 'Afterbook\'s code checks and sizes each planned buy; Claude explains it. You sign each one.',
    planTrade: 'Plan a trade',
    planTradeBody: 'Pick stocks and your limits. Each one is checked for its gap, earnings and cost, then sized.',
    basket: 'Describe a basket',
    basketBody: 'Choose a theme, such as AI chips. Afterbook picks 2 to 4 stocks with deep pools and splits your budget.',
    rules: 'Stock rules',
    rulesBody: 'Repeat a buy weekly or monthly, or keep a basket at its target weights. Each run is checked again.',
    cardLabel: 'Swap, borrow or lend',
    tabsLabel: 'What to do',
    swap: 'Swap',
    borrow: 'Borrow',
    lend: 'Lend',
    deepPools: 'Deep pools',
    smallPools: 'Smaller pools',
    biggestGap: 'Today\'s biggest gap. Pick any stock above, or Buy one from the table.',
    noMarket: NO_MARKET_LABEL,
    /** Shown above the tick box and the swap form, which stay in English for now. */
    formInEnglish: '',
    tickBox: (ticker: string, sellOnly: boolean) => `Tick the box above to ${sellOnly ? 'sell' : 'buy or sell'} ${ticker}.`,
    offUs: 'Trading is off in the United States: Coinbase\'s stock tokens aren\'t offered there. Prices and everything else still work.',
    offUnknown:
      'Trading is off because we couldn\'t tell which country you\'re in (a VPN or privacy setting can hide it). Prices and everything else still work.',
    swapFoot: 'Signed in your own wallet. The swap goes through KyberSwap\'s router, and Afterbook checks it before your wallet sees it.',
    details: (ticker: string) => `${ticker} details`,
    borrowTitle: 'Borrow USDC against your stock tokens',
    borrowBody:
      'Keep your stocks and borrow dollars against them on Aave, right here from your own wallet. See the health of the loan and the fall that would liquidate it before you sign.',
    checkLoan: 'Check a loan',
    borrowFoot:
      'In-app loans use Aave\'s Equities pool, which has the USDC to lend; Morpho\'s stock markets are on its own site. If the stock\'s price falls far enough, the loan is liquidated and you lose part of the stock.',
    openMorpho: 'Open on Morpho',
    lendTitle: 'Earn on idle USDC',
    lendBody:
      'Lend USDC to people who borrow against stock tokens, and earn their interest. It goes into Aave\'s Equities pool on Base (not Aave\'s main USDC market), from your own wallet.',
    lendRate: (pct: string) => `Lenders earn about ${pct}% a year right now; it changes with how much is borrowed.`,
    lendNoRate: 'You see the current rate before you deposit.',
    openAave: 'Open on Aave',
    lendFoot:
      'It is not risk-free: withdrawals can wait while borrowers use most of the pool, and if a loan\'s stock can\'t be sold fast enough when its price falls, lenders can lose money.',
    howLabel: 'How Afterbook works',
    step1: 'See the price.',
    step1Body: 'Each stock\'s price on Base, next to the real stock\'s.',
    step2: 'Connect a wallet.',
    step2Body: 'Base Account works with a passkey, no seed phrase.',
    step3: 'Trade, borrow or lend.',
    step3Body: 'Every transaction is signed by you. No sign-up.',
    terms: 'Terms',
    legal: 'Not investment advice. Not for US persons or sanctioned places.',
    logos: 'Company logos are the token icons published by Coinbase and belong to their owners. Afterbook is not affiliated with them.',
  },
};

export type Strings = typeof en;
