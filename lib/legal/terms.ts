/** The terms of use page and its version (first published 2026-12-09). Bump TERMS_UPDATED and add a TERMS_VERSIONS line
 *  whenever /terms changes. */
export const TERMS_PATH = '/terms';
/** Published on /terms for legal, privacy and abuse requests: Afterbook's own mailbox (owner, 2026-12-11; it replaced
 *  the owner's personal address, which stays in git history and older deploys). */
export const CONTACT_EMAIL = 'afterbook77@gmail.com';
export const TERMS_UPDATED = '2026-12-31';
export const TERMS_VERSIONS: { date: string; what: string }[] = [
  { date: '2026-12-09', what: 'First version.' },
  { date: '2026-12-09', what: 'Every trade, borrow and lend box says the same sentence, covering each condition in “Who may use it”, and links here.' },
  { date: '2026-12-09', what: 'A contact email for legal, privacy and abuse requests.' },
  { date: '2026-12-11', what: 'The contact email and X account are now Afterbook’s own.' },
  { date: '2026-12-18', what: 'Agent trades are noted until Afterbook finds them onchain, and agents’ swaps are listed on /traction with their transactions.' },
  { date: '2026-12-25', what: 'Index funds: Afterbook is not affiliated with their managers either, and a fund’s token is not a share of the fund.' },
  { date: '2026-12-28', what: 'Swap records also hold the number of tokens and can be read by wallet address, for the profit or loss on Simple’s Home; what the site keeps in your browser is listed.' },
  { date: '2026-12-29', what: 'A swap you just sent is kept in your browser, with your address, until it is saved in your history.' },
  { date: '2026-12-30', what: 'You can share a sale from Simple’s History: what is kept for its picture is listed.' },
  { date: '2026-12-30', what: 'Simple is now called Light. Nothing else changed.' },
  { date: '2026-12-31', what: 'Light is now called Lite. Nothing else changed.' },
];
