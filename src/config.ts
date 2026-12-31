import {planById} from "./plans";
export interface Env {
  FREE_WEB_BROWSER_MINUTES?:string;
  FREE_WEB_ECONOMY_MINUTES?:string;
  WEB_BROWSER_ECONOMY?:string;
  STORE_TEST_VISITORS?:string;
  STORE_ENABLED?:string;
  STORE_STARS?:string;
  SITE_AUTH_SECRET?:string;
  STORE_PRODUCTS?:string;
  STORE_PAUSE?:string;
  STORE_LIMITS?:string;
  DB: D1Database;
  /** Номер счётчика Яндекс Метрики (pr88); пусто - счётчика нет */
  YANDEX_METRIKA_ID?: string;
  /** pr94: блоки РСЯ (R-A-…): основной на месте заглушки и боковые колонки на широких экранах */
  YANDEX_RTB_MAIN?: string;
  YANDEX_RTB_LEFT?: string;
  YANDEX_RTB_RIGHT?: string;
  /** pr111: баннеры Adsterra (ключи из кода баннера); пусто - места нет. Хост скрипта - ADSTERRA_HOST */
  AADS_MAIN?: string;
  AADS_LEFT?: string;
  AADS_RIGHT?: string;
  ADSTERRA_HOST?: string;
  ADSTERRA_728X90?: string;
  ADSTERRA_320X50?: string;
  ADSTERRA_160X600?: string;
  ADSTERRA_300X250?: string;
  BROWSER: import("@cloudflare/playwright").BrowserWorker;
  UPDATES: Queue<import("./telegram").TelegramUpdate>;
  TELEGRAM_TOKEN: string;
  CRYPTO_BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
  ADMIN_IDS?: string;
  STATS_EXCLUDE_IDS?: string;
  BASE_URL?: string;
  VERSION?: string;
  /** Ключ IndexNow (необязательно; по умолчанию встроенный, он публичный по протоколу) */
  INDEXNOW_KEY?: string;
  ADMIN_PASSWORD?: string;
  /** Запасной логин/пароль страницы /stats, если в админке доступ не настроен */
  STATS_LOGIN?: string;
  STATS_PASSWORD?: string;
  /** Секрет платёжного вебхука /result.php (передаётся в ссылке колбэка ?key=... или заголовке X-Webhook-Secret) */
  PAYMENT_WEBHOOK_SECRET?: string;
  /** Токен магазина RuKassa (только через секреты Cloudflare, не в коде) */
  RUKASSA_TOKEN?: string;
  /** Касса RollyPay: API-ключ (секрет, wrangler secret put ROLLYPAY_API_KEY) */
  ROLLYPAY_API_KEY?: string;
  /** Касса RollyPay: секрет подписи вебхуков (секрет, wrangler secret put ROLLYPAY_SIGNING_SECRET) */
  ROLLYPAY_SIGNING_SECRET?: string;
  /** UUID кассы RollyPay (не секрет) */
  ROLLYPAY_TERMINAL_ID?: string;
  /** Адрес API RollyPay, если отличается от стандартного */
  ROLLYPAY_API_BASE?: string;
  /** "1" - тестовые (sandbox) платежи без реальных денег */
  ROLLYPAY_TEST?: string;
  BOT_USERNAME?: string;
  SITE_URL?: string;
  SITE_DOMAIN?: string;
  SPONSOR_RU_URL?: string;
  SPONSOR_RU_TITLE?: string;
  SPONSOR_RU_DESC?: string;
  SPONSOR_EN_URL?: string;
  SPONSOR_EN_TITLE?: string;
  SPONSOR_EN_DESC?: string;
  /** Как часто прогревать каждый аккаунт, чтобы Meta продлевала sessionid (часы). */
  KEEPALIVE_HOURS?: string;
  /** "0" - профили всегда через браузер; по умолчанию сначала пробуем публичную страницу без браузера (pr105) */
  HTTP_FIRST?: string;
  /** Эксперимент устранения одновременных запросов комментариев: только "1" включает. */
  COMMENTS_SINGLEFLIGHT?: string;
  /** Эксперимент D1-кеша комментариев; TTL в секундах, 0 выключает отдельный тип. */
  COMMENTS_CACHE_V2?: string;
  /** Интервал принудительного обновления: 0 (по умолчанию) либо 120 секунд. */
  COMMENTS_REFRESH_COOLDOWN_SECONDS?: string;
  /** Раннее окончание ожидания только после достижения числа ожидаемых ответов. */
  COMMENTS_WAIT_READY?: string;
  /** Максимальный экспериментальный бюджет сбора комментариев в секундах: 1..120; отсутствие выключает. */
  COMMENTS_DEADLINE_SECONDS?: string;
  COMMENTS_TTL_COMPLETE_SECONDS?: string;
  COMMENTS_TTL_PARTIAL_SECONDS?: string;
  COMMENTS_TTL_EXPECTED_EMPTY_SECONDS?: string;
  COMMENTS_TTL_CONFIRMED_EMPTY_SECONDS?: string;
  /** Порог HTTP только для первого экрана сайта: 5 или 10, по умолчанию 10. */
  WEB_HTTP_FIRST_MIN_POSTS?: string;
  /** TTL свежей копии профиля только сайта, допустимы 30 (по умолчанию) и 90 минут. */
  WEB_PROFILE_CACHE_MINUTES?: string;
  /** Временная диагностика жизненного цикла браузера: только "1" включает. */
  BROWSER_LIFECYCLE_METRICS?: string;
  /** Дополнительный обезличенный итог каждого запроса web API (1 = включено). */
  EXPERIMENT_REQUEST_METRICS?: string;
}

export const LIMITS = {
  // Цены тарифов живут в src/plans.ts (PLANS). Здесь - только совместимость со старым кодом.
  priceStarsMonth: planById('month')!.stars,
  priceStarsWeek: 49,
  priceCryptoUsdMonth: 1.49,
  priceCryptoUsdWeek: 1.0,
  priceStars: planById('month')!.stars,
  priceCryptoUsd: 1.49,
  subscriptionDays: 30,
  subscriptionDaysWeek: 7,
  subscriptionDaysQuarter: 90,
  subscriptionDaysYear: 365,
  priceRubMonth: 129,
  priceRubQuarter: 299,
  priceRubYear: 890,
  priceUsdMonth: 1.49,
  priceUsdQuarter: 3.49,
  priceUsdYear: 9.99,
  freeMonthly: 60,
  freeDaily: 5,
  perMinute: 3,
  perHour: 15,
  perDay: 50,
  cacheMinutes: 15,
  /** pr105: свежая копия профиля (после - «Сохранённая копия» + фоновое обновление). Было 15 мин */
  profileCacheMinutes: 30,
  /** pr105: комментарии к посту (только через браузер). Было 15 мин */
  commentsCacheMinutes: 60,
  accountHourly: 20,
  /** Как часто проверять cookies-файлы аккаунтов (в секундах) — 6ч */
  diagnoseIntervalSec: 21_600,
  /** За сколько дней до истечения cookies предупреждать */
  cookieWarnDays: 7,
} as const;

/** Ключевые cookies, без которых сессия Threads не работает */
export const KEY_COOKIES = new Set(["sessionid", "session_id", "ds_user_id", "ig_did"]);

export const adminIds = (env: Env): number[] =>
  (env.ADMIN_IDS || "369330135,657708753").split(",").map(Number).filter(Number.isFinite);
export const excludedIds = (env: Env): number[] =>
  (env.STATS_EXCLUDE_IDS || env.ADMIN_IDS || "").split(",").map(Number).filter(Number.isFinite);
export const isAdmin = (env: Env, uid: number): boolean => adminIds(env).includes(uid);
export const adminPassword = (env: Env): string => env.ADMIN_PASSWORD || "admin";
export const botUsername = (env: Env): string => env.BOT_USERNAME || "threadsreaderbot";
export const siteUrl = (env: Env): string => env.SITE_URL || "https://threadsviewer.online";
export const siteDomain = (env: Env): string => env.SITE_DOMAIN || "threadsviewer.online";
/** Сколько минут копия в таблице cache считается свежей (pr105: у профилей и комментариев дольше) */
export function cacheTtlMinutes(mode: string): number {
  if (mode === "web_profile") return LIMITS.profileCacheMinutes;
  if (mode === "comments") return LIMITS.commentsCacheMinutes;
  return LIMITS.cacheMinutes;
}
