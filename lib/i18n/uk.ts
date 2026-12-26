import type { SessionState } from '../market/marketClock';
import type { StockPriceKind, Strings } from './en';

// Ukrainian, on "ти" like the screens in the plan. Same keys as en.ts, checked by the build.

/** 1 акція, 2 акції, 5 акцій, 11 акцій, 21 акція. */
export function ukPlural(n: number, one: string, few: string, many: string): string {
  const d = Math.abs(n) % 100;
  if (d > 10 && d < 20) return many;
  return d % 10 === 1 ? one : d % 10 >= 2 && d % 10 <= 4 ? few : many;
}

const DAYS: Record<string, string> = { Mon: 'пн', Tue: 'вт', Wed: 'ср', Thu: 'чт', Fri: 'пт', Sat: 'сб', Sun: 'нд' };
/** "пн, 09:30 за Нью-Йорком". Built from the English parts: a server's and a browser's Ukrainian dates can differ by a
 *  comma, which React would report as a mismatch. */
export function ukNextOpen(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${DAYS[get('weekday')]}, ${get('hour')}:${get('minute')} за Нью-Йорком`;
}

const session: Record<Exclude<SessionState, 'open'>, string> = {
  'closed-weekend': 'вихідні, біржа закрита',
  'closed-holiday': 'свято, біржа закрита',
  'closed-overnight': 'ніч, біржа закрита',
  'pre-market': 'торги перед відкриттям',
  'after-hours': 'торги після закриття',
};
const priceKind: Record<StockPriceKind, string> = {
  live: 'Справжня акція',
  close: 'Справжня акція, останнє закриття',
  'pre-market': 'Справжня акція, перед відкриттям',
  'after-hours': 'Справжня акція, після закриття',
};

export const uk: Strings = {
  lang: {
    switchTo: 'EN',
    switchLabel: 'Switch to English',
    pageInEnglish: 'Ця сторінка поки що англійською.',
  },
  header: {
    home: 'Головна сторінка Afterbook',
    main: 'Головне меню',
    trade: 'Торгівля',
    markets: 'Ринки',
    borrow: 'Позики',
    portfolio: 'Портфель',
    more: 'Ще',
    toLight: 'Увімкнути світлу тему',
    toDark: 'Увімкнути темну тему',
  },
  mode: { label: 'Простий режим або Pro', simple: 'Простий', pro: 'Pro' },
  simple: {
    loading: 'Завантаження…',
    title: 'Вхід виконано. Купівля тут ще готується',
    body: 'Тут будуть твої гроші, твої акції та кнопка «Купити». А поки все працює в режимі Pro: перемикач угорі.',
    start: {
      title: 'Інвестуй у NVIDIA від $5',
      body: 'Купуй токени акцій справжніх компаній удень і вночі, навіть у вихідні. Вони зберігаються у твоєму власному гаманці.',
      create: {
        faceId: 'Створити акаунт з Face ID',
        fingerprint: 'Створити акаунт з відбитком пальця',
        passkey: 'Створити акаунт з ключем доступу',
      },
      haveWallet: 'У мене є гаманець',
      how: 'Перша кнопка відкриває Base Account, гаманець від Coinbase. Не треба ні пароля, ні секретної фрази: ти підтверджуєш обличчям, відбитком пальця або PIN-кодом пристрою. Якщо акаунт уже є, увійди там само.',
      waiting: 'Заверши у вікні Base Account. Якщо його не видно, натисни першу кнопку ще раз.',
      closed: 'Вікно закрито, тож вхід не виконано. Можна спробувати ще раз.',
      failed: 'Вікно Base Account не відкрилося або не завершило роботу. Дозволь спливні вікна для цього сайту та спробуй ще раз або підключи свій гаманець.',
      risk: 'Це токени, а не акції компаній. Ціни можуть падати.',
    },
  },
  wallet: {
    connect: 'Підключити',
    opening: 'Відкриваю…',
    optional: 'Підключити гаманець, щоб бачити свої акції або торгувати. Це не обов’язково',
    wallet: 'Гаманець',
    wrongNetwork: 'Інша мережа',
    connected: 'Гаманець підключено',
    close: 'Закрити',
    copy: 'Копіювати',
    copied: 'Скопійовано',
    network: 'Мережа',
    otherNetwork: 'Твій гаманець в іншій мережі. Afterbook працює лише в мережі Base.',
    checkWallet: 'Перевір гаманець…',
    switchToBase: 'Перейти на Base',
    switchFailed: 'Не вдалося перейти. Зміни мережу у своєму гаманці.',
    disconnect: 'Відключити',
    thisSiteOnly: 'Лише на цьому сайті',
  },
  bell: {
    title: 'Сповіщення',
    button: (on) => `Сповіщення, зміни на ринку ${on ? 'увімкнено' : 'вимкнено'}`,
    close: 'Закрити',
    sub: 'Обери, що показувати під час перегляду.',
    live: 'Сповіщення ринку',
    liveBody: 'Повідомлення, коли різниця в ціні перевищує 1% або біржа відкривається чи закривається.',
    yours: 'Твої операції',
    yoursBody: 'Підтвердження та важливі повідомлення з’являються завжди.',
    always: 'Завжди',
    recent: 'Останні',
    foot: 'Зберігається в цьому браузері. Сповіщення з’являються, лише поки Afterbook відкрито.',
    ago: (min) => (min < 1 ? 'щойно' : min < 60 ? `${min} хв тому` : `${Math.round(min / 60)} год тому`),
  },
  home: {
    title: 'Купуй, позичай і заробляй з токенізованими акціями на Base 24/7',
    intro: (others) =>
      `Apple, Nvidia, Google і ще ${others} ${ukPlural(others, 'акція', 'акції', 'акцій')}. Поруч ціна на справжній біржі. Торгуй зі свого гаманця: Afterbook ніколи не тримає твої кошти.`,
    marketOpen: (nyTime) => `Біржа США: відкрита · ${nyTime} за Нью-Йорком`,
    marketShut: (state, nextOpenIso) => `Біржа США: ${session[state]} · відкриття ${ukNextOpen(nextOpenIso)}`,
    topTitle: 'Головні акції на Base',
    topNote: 'Спочатку найбільші пули',
    stock: 'Акція',
    onBase: 'На Base',
    realStock: 'Справжня акція',
    priceKind,
    gap: 'Різниця',
    buy: 'Купити',
    buyStock: (ticker) => `Купити ${ticker}`,
    settling: 'Мінлива',
    gapNote: 'Різниця: наскільки ціна на Base відрізняється від ціни справжньої акції. Зелена: токен дорожчий, червона: дешевший.',
    settlingNote: '«Мінлива»: сума в пулі цієї акції досі сильно змінюється, тож перевір витрати на угоду перед купівлею.',
    seeAll: (n) => `Показати всі ${n}`,
    planTitle: 'Сплануй перед купівлею',
    planNote: 'Код Afterbook перевіряє кожну заплановану купівлю та рахує її суму, а Claude пояснює. Кожну підписуєш ти.',
    planTrade: 'Спланувати купівлю',
    planTradeBody: 'Обери акції та свої обмеження. Для кожної перевіримо різницю в ціні, дату звіту й витрати, а потім порахуємо суму.',
    basket: 'Описати кошик',
    basketBody: 'Обери тему, наприклад чипи для ШІ. Afterbook підбере від 2 до 4 акцій з великими пулами та поділить твій бюджет.',
    rules: 'Правила купівлі',
    rulesBody: 'Повторюй купівлю щотижня чи щомісяця або тримай кошик у потрібних частках. Кожен запуск перевіряється знову.',
    cardLabel: 'Обміняти, позичити або заробити',
    tabsLabel: 'Що зробити',
    swap: 'Обмін',
    borrow: 'Позичити',
    lend: 'Заробити',
    deepPools: 'Великі пули',
    smallPools: 'Менші пули',
    biggestGap: 'Найбільша різниця сьогодні. Обери будь-яку акцію вище або натисни «Купити» в таблиці.',
    noMarket: 'Справжнього ринку ще немає',
    formInEnglish: 'Підтвердження та форма купівлі поки що англійською.',
    tickBox: (ticker, sellOnly) => `Постав позначку вище, щоб ${sellOnly ? 'продати' : 'купити або продати'} ${ticker}.`,
    offUs: 'У США торгівлю вимкнено: Coinbase не пропонує там токени акцій. Ціни та все інше працюють.',
    offUnknown: 'Торгівлю вимкнено, бо ми не змогли визначити твою країну (її може приховувати VPN або налаштування приватності). Ціни та все інше працюють.',
    swapFoot: 'Ти підписуєш усе у своєму гаманці. Обмін іде через роутер KyberSwap, а Afterbook перевіряє його, перш ніж показати гаманцю.',
    details: (ticker) => `Докладніше про ${ticker}`,
    borrowTitle: 'Позич USDC під свої токени акцій',
    borrowBody:
      'Залиш акції собі та позич під них долари на Aave, просто тут, зі свого гаманця. Перед підписом побачиш, наскільки позика безпечна і яке падіння ціни призведе до ліквідації.',
    checkLoan: 'Перевірити позику',
    borrowFoot:
      'Позики тут видає пул Equities на Aave, де є USDC. Ринки акцій Morpho працюють на його власному сайті. Якщо ціна акції впаде достатньо сильно, позику буде ліквідовано і ти втратиш частину акцій.',
    openMorpho: 'Відкрити на Morpho',
    lendTitle: 'Заробляй на вільних USDC',
    lendBody:
      'Позичай USDC людям, які беруть позики під токени акцій, і отримуй їхні відсотки. Гроші йдуть з твого гаманця в пул Equities на Aave в мережі Base (це не основний ринок USDC на Aave).',
    lendRate: (pct) => `Зараз це приблизно ${pct}% на рік; ставка залежить від того, скільки позичають.`,
    lendNoRate: 'Поточну ставку побачиш перед внесенням.',
    openAave: 'Відкрити на Aave',
    lendFoot:
      'Ризик є: можливо, доведеться почекати на виведення, поки позичальники використовують більшу частину пулу. А якщо ціна акції впаде і її не встигнуть продати, ті, хто дав гроші, можуть їх втратити.',
    howLabel: 'Як працює Afterbook',
    step1: 'Подивися ціну.',
    step1Body: 'Ціна кожної акції на Base поруч із ціною справжньої акції.',
    step2: 'Підключи гаманець.',
    step2Body: 'Base Account працює з ключем доступу (passkey), без секретної фрази.',
    step3: 'Торгуй, позичай або заробляй.',
    step3Body: 'Кожну операцію підписуєш ти. Без реєстрації.',
    terms: 'Умови',
    legal: 'Це не інвестиційна порада. Не для осіб США (US persons) і не для місць під санкціями.',
    logos: 'Логотипи компаній — це іконки токенів, які публікує Coinbase; вони належать своїм власникам. Afterbook з ними не пов’язаний.',
  },
};
