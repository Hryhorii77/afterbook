// The site's languages and where the choice is kept. English is the default for everyone; Ukrainian only when picked
// (owner, 2026-12-26: "English first and the language switcher for Ukrainian"), never guessed from the browser or IP.
// To add one: a line here, and its texts in `STRINGS` (app/components/layout/Lang.tsx; the build asks for them).
/** `name`: in the language itself, as the header's list shows it. `locale`: how its dates and times are written. */
export const LANG_INFO = {
  en: { name: 'English', locale: 'en-GB' },
  uk: { name: 'Українська', locale: 'uk-UA' },
} as const;
export type Lang = keyof typeof LANG_INFO;
export const LANGS = Object.keys(LANG_INFO) as Lang[];

/** A cookie, not localStorage: the server reads it, so the page arrives in the right language with no flash of the other. */
export const LANG_COOKIE = 'afterbook-lang';

export const parseLang = (value: string | null | undefined): Lang => LANGS.find((l) => l === value) ?? 'en';

export const langCookie = (lang: Lang, secure: boolean) => `${LANG_COOKIE}=${lang}; path=/; max-age=31536000; samesite=lax${secure ? '; secure' : ''}`;

/** Pages whose own text is translated. Everywhere else, someone reading in Ukrainian is told the page is still in English. */
export const isTranslated = (path: string) => path === '/' || path === '/history' || path.startsWith('/simple/');
