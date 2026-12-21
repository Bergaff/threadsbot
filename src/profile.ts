import { postCodeOf } from "./postCode";
import { postTimeMs, sortPostsNewestFirst } from "./threadsFeed";
/** Threads кладёт несуществующий профиль на /login. Это не значит, что сессия мертва. */

export function isLoginUrl(url: string): boolean {
  try {
    const path = new URL(url).pathname.toLowerCase();
    return path.includes("/login") || path.includes("/accounts/login");
  } catch {
    return /\/login/i.test(url);
  }
}

/**
 * Threads увёл сессию на служебную страницу блокировки аккаунта-скрапера
 * (/accounts/suspended, /accounts/disabled, /challenge, /checkpoint).
 * Это проблема САМОГО технического аккаунта, а не запрошенного профиля:
 * без ручного вмешательства такой аккаунт больше ничего не откроет.
 */
export function isAccountBlockedUrl(url: string): boolean {
  if (!url) return false;
  try {
    const path = new URL(url).pathname.toLowerCase();
    return (
      path.startsWith("/accounts/suspended") ||
      path.startsWith("/accounts/disabled") ||
      path.startsWith("/challenge") ||
      path.startsWith("/accounts/challenge") ||
      path.startsWith("/checkpoint") ||
      path.startsWith("/accounts/checkpoint")
    );
  } catch {
    return false;
  }
}

const NOT_FOUND_MARKERS = [
  "page not found",
  "страница не найдена",
  "sorry, this page isn't available",
  "this page isn't available",
  "content isn't available",
  "the link you followed may be broken",
  "к сожалению, эта страница недоступна",
  "эта страница недоступна",
  "материал недоступен",
  "профиль не найден",
  "страница удалена",
  "couldn't find this account",
  "could not find this account",
  "user not found",
  "пользователь не найден",
  "this account does not exist",
  "this account doesn't exist",
  "такого аккаунта нет",
  "не удалось найти этот аккаунт",
  "profile isn't available",
  "profile is not available",
  // Новая 404-страница Threads (2026): "Not all who wander are lost, but this page is. The link's not working or the page is gone."
  "the link's not working or the page is gone",
  "the link's not working",
  "not all who wander are lost, but this page is",
  "ссылка не работает или страница удалена",
  "ссылка не работает",
];

export function isUserNotFoundPage(body: string): boolean {
  if (!body) return false;
  // Типографский апостроф (’) Threads использует в «link’s», «isn’t»
  const text = body.toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'");
  return NOT_FOUND_MARKERS.some(marker => text.includes(marker.toLowerCase()));
}

/** URL вообще относится к Threads? about:blank, пустая строка и чужие хосты - нет. */
export function isThreadsHost(url: string): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === "threads.com" || host.endsWith(".threads.com") ||
      host === "threads.net" || host.endsWith(".threads.net")
    );
  } catch {
    return false;
  }
}

/** Мы стоим именно на странице запрошенного профиля (/@username или /@username/post/...)? */
export function isProfileUrl(url: string, username: string): boolean {
  if (!url) return false;
  try {
    const path = new URL(url).pathname.toLowerCase().replace(/\/+$/, "");
    const clean = username.toLowerCase().replace(/^@/, "");
    return path === `/@${clean}` || path.startsWith(`/@${clean}/`);
  } catch {
    return false;
  }
}

export function isHomeRedirect(currentUrl: string, expectedUsername: string): boolean {
  try {
    // ВАЖНО: about:blank / таймаут навигации / чужой хост - это НЕ редирект на главную.
    // Раньше about:blank давал pathname "blank", не содержащий username, и профиль
    // ошибочно объявлялся несуществующим.
    if (!isThreadsHost(currentUrl)) return false;
    const parsed = new URL(currentUrl);
    const path = parsed.pathname.toLowerCase().replace(/\/+$/, "");
    const cleanUser = expectedUsername.toLowerCase().replace(/^@/, "");
    // Если путь /, пустой, /for_you, /following, /home, /explore:
    if (path === "" || path === "/" || path === "/for_you" || path === "/following" || path === "/home" || path === "/explore") {
      return true;
    }
    // Если путь не содержит запрашиваемый username:
    if (!path.includes(cleanUser)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function detectBotType(ua: string): string | null {
  if (!ua) return null;
  const s = ua.toLowerCase();
  if (s.includes("googlebot") || s.includes("google-inspectiontool") || s.includes("google-site-verification")) return "Googlebot";
  if (s.includes("yandexbot") || s.includes("yandeximages") || s.includes("yandexmetrika") || s.includes("yandexwebmaster") || s.includes("yandexdirect")) return "YandexBot";
  if (s.includes("bingbot") || s.includes("msnbot") || s.includes("bingpreview")) return "Bingbot";
  if (s.includes("duckduckbot")) return "DuckDuckBot";
  if (s.includes("baiduspider")) return "Baiduspider";
  if (s.includes("ahrefsbot")) return "AhrefsBot";
  if (s.includes("semrushbot")) return "SemrushBot";
  if (s.includes("dotbot") || s.includes("mj12bot") || s.includes("bytespider") || s.includes("megaindex")) return "SEO-Crawler";
  if (s.includes("crawler") || s.includes("spider") || s.includes("headless") || s.includes("crawl") || s.includes("bot/")) return "Bot";
  return null;
}

/** Ключ поста для дедупликации: ссылка на пост, иначе начало текста + тип медиа. */
function postKey(p: any): string {
  if (p && typeof p.postUrl === "string" && p.postUrl) {
    const m = p.postUrl.match(/\/post\/([A-Za-z0-9_-]+)/);
    if (m) return "u:" + m[1];
  }
  if (postCodeOf(p)) return "u:" + postCodeOf(p);
  return "t:" + String(p?.text || "").slice(0, 120) + (p?.has_image ? "_img" : "") + (p?.has_video ? "_vid" : "");
}

/**
 * Объединяет кеш и свежий скрап. Порядок уже показанных постов не меняется
 * (клиент дорисовывает хвост по индексу), новые посты дописываются в конец - от свежего к старому.
 * Пост новее самого старого из уже показанных в хвост не ставим (иначе «час назад» окажется под
 * «5 дней назад»): он появится сверху при следующем обновлении профиля.
 */
export function mergePostLists(base: any[], fresh: any[]): any[] {
  const out = base.slice();
  const seen = new Set(out.map(postKey));
  let oldest = Infinity;
  for (const p of base) {
    const t = postTimeMs(p?.date);
    if (Number.isFinite(t) && t < oldest) oldest = t;
  }
  const tail: any[] = [];
  for (const p of fresh) {
    const k = postKey(p);
    if (seen.has(k)) continue;
    seen.add(k);
    const t = postTimeMs(p?.date);
    if (Number.isFinite(t) && Number.isFinite(oldest) && t > oldest) continue;
    tail.push(p);
  }
  out.push(...sortPostsNewestFirst(tail));
  return out;
}
