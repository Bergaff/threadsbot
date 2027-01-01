import {COMMERCE_POLICY} from "./commerceCatalog";
import {browserMode,claimEconomyMore,economyMoreUsed,BudgetReached,reserveBrowser,settleBrowser} from "./browserBudget";
import { isProfileContent } from "./profileContent";
import { CommentDeadlineError, beforeCommentDeadline, commentDeadlineMs } from "./commentDeadline";
import { waitForCommentTarget } from "./commentWait";
import { postCodeOf, postCodeFromUrl } from "./postCode";
import type { BrowserContext, Page } from "@cloudflare/playwright";
import { LIMITS, type Env } from "./config";
import { diagnoseAccountCookies, playwrightCookies, snapshotHasSession } from "./cookies";
import { syncMaintenance } from "./maintenance";
import { FeedCollector, ReplyCollector, mergeDomWithFeed, sortPostsNewestFirst } from "./threadsFeed";
import { buildPaginationBody, describeReplayFailure, graphqlFriendlyName, replaySummary, templateFromRequest } from "./feedReplay";
import { mergePostLists, isAccountBlockedUrl, isLoginUrl, isProfileUrl, isThreadsHost, isUserNotFoundPage } from "./profile";
import { cleanPostText } from "./i18n";

export {
  diagnoseAccountCookies,
  earliestCookieExpiry,
  hasKeyCookies,
  normalizeCookiesJson,
  parseThreadsUsername,
  sessionCookieExpiry,
  validateCookiesJson,
} from "./cookies";
export type { AccountDiagnosis } from "./cookies";

export interface Post {
  id?: string;
  text: string;
  has_image: boolean;
  has_video: boolean;
  videoUrl?: string;
  image?: Uint8Array;
  imageUrl?: string;
  images?: string[];
  postUrl?: string;
  likes?: string;
  replies?: string;
  date?: string;
  author?: string;
  authorAvatar?: string;
}

export interface ProfileMeta {
  username: string;
  displayName: string;
  bio: string;
  avatar: string;
  followers: string;
  verified: boolean;
}

export interface ProfileData {
  profile: ProfileMeta;
  posts: Post[];
  /** Данные собраны из публичной HTML-разметки, а не через браузер. Постов может быть меньше. */
  partial?: boolean;
  /** Источник данных - для логов и отладки. */
  source?: "browser" | "http";
  /** Threads сам подтвердил (page_info.has_next_page=false), что лента автора закончилась. */
  endReached?: boolean;
}

export interface Comment { author: string; text: string; avatar?: string; top?: number }
// A public post can quote the notice. Only classify a page without post cards.
export function privateProfileNotice(body: string, hasPost: boolean): boolean {
  return !hasPost && /(?:^|\s)(?:this (?:profile|account) is private|это закрытый (?:профиль|аккаунт)|этот (?:профиль|аккаунт) закрыт)[.!]?(?=\s|$)/i.test(body);
}

export type ThreadsStatus = "web_manual" | "web_budget" | "ok" | "user_not_found" | "session_expired" | "no_posts" | "post_not_found" | "access_restricted" | "all_dead" | "browser_busy" | "service_error";
type Account = { name: string; cookies: string; hourly_requests: number; hourly_reset: string };
export type BrowserPurpose = "profile" | "more" | "bot_posts" | "comments" | "bot_comments" | "diagnostics" | "account_check" | "keepalive" | "tracking";
type CommentPhase = {accountAttempt:number; gotoMs?:number; selectorMs?:number; initialWaitMs?:number; collectMs?:number; retryWaitMs?:number; recollectMs?:number; added?:number; accountAdded?:number; retryReason?:"logout"|"empty_page"|"incomplete"|"timeout"|"other"; willRetry?:boolean};
type Opened = { reservation?:Awaited<ReturnType<typeof reserveBrowser>>; browser: any; context: BrowserContext; page: Page; startedAt: number; purpose: BrowserPurpose; launchAttempt: number; commentPhase?:CommentPhase };

const FREE_BROWSER_INTERVAL_MS = 3_000;
/** Эталонный публичный профиль для проверки живости сессии аккаунта-скрапера. */
const PROBE_USERNAME = "zuck";
const BASE = (env: Env) => env.BASE_URL || "https://www.threads.com";
const iso = () => new Date().toISOString();
export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

class BrowserBusyError extends Error {}

/** Детерминированный хеш FNV-1a. Нужен для стабильного фингерпринта аккаунта. */
function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

type Fingerprint = {
  userAgent: string;
  viewport: { width: number; height: number };
  locale: string;
  timezoneId: string;
};

const FP_OS = [
  "Windows NT 10.0; Win64; x64",
  "Windows NT 11.0; Win64; x64",
  "Macintosh; Intel Mac OS X 10_15_7",
  "Macintosh; Intel Mac OS X 13_5",
];
const FP_CHROME = [122, 124, 126, 128, 130];
/** Только те локали, для которых в детекторах есть и русские, и английские маркеры. */
const FP_LOCALE_TZ: Array<[string, string]> = [
  ["en-US", "America/New_York"],
  ["en-GB", "Europe/London"],
  ["ru-RU", "Europe/Moscow"],
  ["en-US", "Europe/Berlin"],
  ["en-US", "Asia/Singapore"],
];

/**
 * Стабильный фингерпринт на аккаунт.
 *
 * Одинаковый при каждом запуске для одного имени - иначе это выглядит как ферма ботов.
 * Разный между аккаунтами - иначе Meta связывает их в одну группу и после первого же
 * checkpoint банит пакетом. Раньше все аккаунты ходили с идентичным UA, viewport,
 * локалью и таймзоной, то есть совпадали по всем параметрам кроме куки.
 */
function fingerprintFor(name: string): Fingerprint {
  const h = fnv1a(name || "account");
  const os = FP_OS[h % FP_OS.length];
  const chrome = FP_CHROME[(h >>> 3) % FP_CHROME.length];
  const [locale, timezoneId] = FP_LOCALE_TZ[(h >>> 6) % FP_LOCALE_TZ.length];
  const width = 640 + ((h >>> 9) % 9) * 20;
  const height = 860 + ((h >>> 13) % 8) * 20;
  return {
    userAgent: `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome}.0.0.0 Safari/537.36`,
    viewport: { width, height },
    locale,
    timezoneId,
  };
}

// ============================
// BROWSER
// ============================

function cookieList(raw: string): any[] {
  return playwrightCookies(raw);
}

async function addAccountCookies(context: BrowserContext, raw: string) {
  const cookies = cookieList(raw) as Parameters<BrowserContext["addCookies"]>[0];
  try {
    await context.addCookies(cookies);
    return;
  } catch (first) {
    let added = 0;
    for (const cookie of cookies) {
      try { await context.addCookies([cookie]); added++; } catch { /* skip one bad cookie */ }
    }
    if (!added) throw first;
  }
}

function keepSessionCookies(raw: string): string | null {
  return snapshotHasSession(raw) ? raw : null;
}

export async function logSystem(env: Env, level: "info" | "warn" | "error", category: string, message: string) {
  try {
    if (!env.DB?.prepare) return;
    const data = `[${level.toUpperCase()}][${category}] ${message}`;
    await env.DB.prepare(
      "INSERT INTO user_events(user_id, event_type, event_data, timestamp) VALUES(0, 'system_log', ?, ?)"
    ).bind(data, iso()).run();
  } catch (e) {
    console.error("Failed to write system log:", e);
  }
}

async function logBrowser(env: Env, type: string, data = "") {
  if (!env.DB?.prepare) return;
  await env.DB.prepare("INSERT INTO user_events(user_id,event_type,event_data,timestamp) VALUES(0,?,?,?)").bind(type, data, iso()).run().catch(() => {});
}

/** Одна агрегированная запись на завершённую попытку, без идентификаторов и содержимого. */
async function logBrowserLifecycle(env: Env, details: { purpose: BrowserPurpose; outcome: string; launchAttempt: number; seconds: number; reason?: string; close?: string; phase?: CommentPhase }) {
  if (env.BROWSER_LIFECYCLE_METRICS !== "1") return;
  const version = String(env.VERSION || "unknown").slice(0, 80);
  await logBrowser(env, "browser_lifecycle_v1", JSON.stringify({ v: version, p: details.purpose || "unlabelled", o: details.outcome,
    a: details.launchAttempt, s: Math.max(0, Math.round(details.seconds * 1000) / 1000), r: details.reason || "", c: details.close || "", ...(details.phase ? {t:details.phase} : {}) })).catch(() => {});
}

async function waitForBrowserSlot(env: Env) {
  const row = await env.DB.prepare("SELECT value FROM bot_state WHERE scope='system' AND state_key='browser_next_launch'").first<{ value: string }>();
  const wait = Math.min(Math.max(0, Number(row?.value || 0) - Date.now()), 4_000);
  if (wait > 0) await sleep(wait);
  const next = String(Date.now() + FREE_BROWSER_INTERVAL_MS);
  await env.DB.prepare("INSERT INTO bot_state(scope,state_key,value,updated_at) VALUES('system','browser_next_launch',?,?) ON CONFLICT(scope,state_key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(next, iso()).run();
}

function isBrowserRateLimit(error: unknown) {
  const value = error instanceof Error ? error.message : String(error);
  // 429 - лимит запусков; 503 «No browser available» - все браузеры Cloudflare заняты (лимит параллельных сессий)
  // «reading 'accept'» - биндинг браузера не выдал websocket (response.webSocket === null внутри @cloudflare/playwright)
  return value.includes("429") || /rate limit|too many requests|no browser available|unable to create new browser|reading 'accept'/i.test(value);
}

class MoreAlreadyUsed extends BudgetReached {}
async function openBrowser(env: Env, account: Account, purpose: BrowserPurpose, signal?: AbortSignal, free=false, economyAuthor?:string): Promise<Opened> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) throw new CommentDeadlineError();
    await waitForBrowserSlot(env);
    if (signal?.aborted) throw new CommentDeadlineError();
    const reservation=await reserveBrowser(env,free);
    let browser: any;
    let startedAt = 0;
    try {
      const { launch } = await import("@cloudflare/playwright");
      if(signal?.aborted)throw new CommentDeadlineError();
      // Charge the author slot only after global budget reservation and browser setup.
      if(economyAuthor && !await claimEconomyMore(env,economyAuthor))throw new MoreAlreadyUsed();
      await logBrowser(env,"browser_launch",purpose);
      browser = await launch(env.BROWSER);
      startedAt = Date.now();
      if (signal?.aborted) throw new CommentDeadlineError();
      const fp = fingerprintFor(account.name);
      const context = await browser.newContext({
        userAgent: fp.userAgent,
        viewport: fp.viewport,
        locale: fp.locale,
        timezoneId: fp.timezoneId,
      });
      if (signal?.aborted) throw new CommentDeadlineError();
      await addAccountCookies(context, account.cookies);
      if (signal?.aborted) throw new CommentDeadlineError();
      const page = await context.newPage();
      if (signal?.aborted) throw new CommentDeadlineError();
      return { reservation, browser, context, page, startedAt, purpose, launchAttempt: attempt + 1 };
    } catch (error) {
      let closeResult = browser ? "ok" : "not_opened";
      if (browser) await browser.close().catch(() => { closeResult = "error"; });
      const elapsed=startedAt ? Date.now()-startedAt : 0;
      await settleBrowser(env,reservation,elapsed);
      if(error instanceof MoreAlreadyUsed)throw error;
      if(browser)await recordDuration(env,purpose,elapsed/1000);
      await logBrowserLifecycle(env, { purpose, outcome: browser ? "init_error" : "launch_error", launchAttempt: attempt + 1,
        seconds: elapsed/1000, reason: isBrowserRateLimit(error) ? "rate_limit" : "other", close: closeResult });
      if (!isBrowserRateLimit(error)) throw error;
      await logBrowser(env, "browser_429");
      if (economyAuthor || attempt === 1) throw new BrowserBusyError("Cloudflare Browser Run занят (лимит одновременных браузеров)");
      // Браузеры заняты другими запросами - ждём дольше, чем при обычном лимите запусков
      await sleep(/no browser available|unable to create/i.test(String((error as any)?.message || error)) ? 6_000 : FREE_BROWSER_INTERVAL_MS);
    }
  }
  throw new BrowserBusyError("Cloudflare Browser Run is busy");
}

async function recordDuration(env:Env,purpose:BrowserPurpose,duration:number){
  const seconds=String(duration);
  if (!env.DB?.prepare) return;
  const ts = iso();
  // Один INSERT: общая метрика и разбивка относятся к одному запуску.
  await env.DB.prepare("INSERT INTO user_events(user_id,event_type,event_data,timestamp) VALUES(0,'browser_seconds',?,?),(0,'browser_purpose',?,?)")
    .bind(seconds, ts, `${purpose}|${seconds}`, ts).run().catch(() => {});
}

async function closeBrowser(env: Env, opened?: Opened) {
  if (!opened) return;
  let closeResult = "ok";
  await opened.browser.close().catch(() => { closeResult = "error"; });
  const elapsed=Date.now()-opened.startedAt;
  const seconds=elapsed/1000;
  await Promise.all([settleBrowser(env,opened.reservation,elapsed),recordDuration(env,opened.purpose,seconds)]);
  await logBrowserLifecycle(env, { purpose: opened.purpose, outcome: "opened", launchAttempt: opened.launchAttempt,
    seconds: Number(seconds), close: closeResult, phase: opened.commentPhase });
}

// Доступ к жизненному циклу только для изолированных тестов с mock Playwright.
export { openBrowser as _openBrowserForTest, closeBrowser as _closeBrowserForTest };

// ============================
// СБОР ПОСТОВ И КОММЕНТАРИЕВ
// ============================

/** Прокрутка ленты: колесо мыши (на него реагирует IntersectionObserver ленты) + scroll как запасной путь. */
async function scrollFeed(page: Page, stall: number): Promise<void> {
  // Подгрузку следующей порции Threads запускает, когда в кадр попадает конец ленты. Лента может
  // прокручиваться не окном, а внутренним блоком - поэтому крутим и последний пост в кадр, и прокручиваемых предков.
  await page.evaluate(() => {
    const cards = document.querySelectorAll('div[data-pressable-container="true"]');
    const last = cards[cards.length - 1] as HTMLElement | undefined;
    if (!last) return;
    last.scrollIntoView({ block: "end" });
    let el: HTMLElement | null = last.parentElement;
    while (el && el !== document.body) {
      const st = getComputedStyle(el);
      if (/(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 10) el.scrollTop = el.scrollHeight;
      el = el.parentElement;
    }
  }).catch(() => {});
  try {
    const vp = (page as any).viewportSize?.() as { width: number; height: number } | null;
    await (page as any).mouse.move(Math.round((vp?.width || 800) / 2), Math.round((vp?.height || 1000) * 0.6));
  } catch {}
  try { await (page as any).mouse.wheel(0, stall === 0 ? 1600 : 3200); } catch {}
  if (stall >= 2) { try { await (page as any).keyboard.press("End"); } catch {} }
  if (stall === 0) {
    await page.evaluate(() => window.scrollBy(0, 600)).catch(() => {});
  } else {
    // Небольшой откат вверх и снова вниз - «будит» подгрузку, если наблюдатель уже сработал
    await page.evaluate(() => window.scrollBy(0, -400)).catch(() => {});
    await sleep(250);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
  }
}

/**
 * Подписывает страницу на сетевые ответы Threads (GraphQL), чтобы собирать посты
 * и page_info ленты автора. Вызывать ДО навигации на профиль.
 */
export function attachFeedCollector(page: Page, username: string): FeedCollector {
  const feed = new FeedCollector(username);
  page.on("response", (resp: any) => {
    try {
      const u: string = resp.url();
      if (!/\/(?:api\/)?graphql/i.test(u)) return;
      const ct = String(resp.headers()["content-type"] || "");
      if (ct && !/json|javascript|text/i.test(ct)) return;
      let body: string | null = null;
      let headers: Record<string, string> = {};
      try { const req = resp.request(); body = req.postData(); headers = req.headers() || {}; } catch {}
      if (body && feed.replayBodies.has(body)) return; // наш повтор - его ответ разбирает replayNextPage
      const name = graphqlFriendlyName(headers, body);
      feed.queriesSeen[name] = (feed.queriesSeen[name] || 0) + 1;
      const knownCursors = feed.cursors.slice();
      Promise.resolve(resp.text()).then((t: string) => {
        const before = feed.pageInfoUpdates;
        feed.ingestText(t);
        // Ответ принёс ленту ЭТОГО автора с page_info - значит, это запрос следующей порции: запоминаем шаблон
        if (feed.pageInfoUpdates > before && !feed.template) {
          const r = templateFromRequest(u, headers, body, knownCursors);
          if (r.template) feed.template = r.template;
          else feed.captureNote = `${name}: ${r.reason}`;
        }
      }).catch(() => {});
    } catch {}
  });
  return feed;
}

/**
 * Следующая порция ленты повтором перехваченного запроса (fetch внутри страницы, с cookies аккаунта).
 * Возвращает число новых постов; -1 - повтор недоступен (нет шаблона/курсора, отключён, лента кончилась).
 * При ошибке или пустом ответе отключает повтор до конца сбора - дальше работает прокрутка.
 */
export async function replayNextPage(page: Page, feed: FeedCollector): Promise<number> {
  const t = feed.template;
  if (!t || feed.replay.disabled || !feed.endCursor || feed.hasNextPage === false) return -1;
  const cursor = feed.endCursor;
  const body = buildPaginationBody(t, cursor);
  if (!body) {
    feed.replay.disabled = true;
    feed.replay.errors.push("не удалось подставить курсор в шаблон");
    return 0;
  }
  feed.replayBodies.add(body);
  feed.replay.attempts++;
  let path = t.url;
  try { const u = new URL(t.url); path = u.pathname + u.search; } catch {}
  const timeout = new Promise<{ status: number; text: string; error?: string }>((resolve) => setTimeout(() => resolve({ status: 0, text: "", error: "нет ответа за 15 с" }), 15_000));
  const r = await Promise.race([
    page.evaluate(async (a: { path: string; headers: Record<string, string>; body: string }) => {
      try {
        const res = await fetch(a.path, { method: "POST", headers: a.headers, body: a.body, credentials: "include" });
        const text = await res.text();
        return { status: res.status, text: text.length > 4_000_000 ? text.slice(0, 4_000_000) : text };
      } catch (e) {
        return { status: 0, text: "", error: String(e) };
      }
    }, { path, headers: t.headers, body }).catch((e: any) => ({ status: 0, text: "", error: String(e?.message || e) })),
    timeout,
  ]) as { status: number; text: string; error?: string };
  const before = feed.posts.length;
  if (r.text) feed.ingestText(r.text);
  const added = feed.posts.length - before;
  if (added > 0) {
    feed.replay.ok++;
    feed.replay.added += added;
    return added;
  }
  feed.replay.disabled = true;
  const why = r.error ? `сбой fetch: ${r.error.slice(0, 120)}` : describeReplayFailure(r.status, r.text);
  feed.replay.errors.push(`${why}${feed.endCursor === cursor && (feed.hasNextPage as boolean | null) !== false ? " (курсор не сдвинулся)" : ""}`);
  return 0;
}

/** Подписка страницы поста на GraphQL-ответы: ответы на пост приходят при прокрутке. Вызывать ДО навигации. */
function attachReplyCollector(page: Page, mainCode: string, mainAuthor = ""): ReplyCollector {
  const rc = new ReplyCollector(mainCode, mainAuthor);
  page.on("response", (resp: any) => {
    try {
      const u: string = resp.url();
      // Не только /graphql: ответы могут приходить и через /api/v1/..., /ajax/... (раньше их не слушали)
      if (!/\/(?:api\/)?graphql|\/api\/v\d|\/ajax\//i.test(u)) return;
      let host = "";
      try { host = new URL(u).hostname; } catch {}
      if (host && !/threads\.(net|com)$|instagram\.com$/i.test(host)) return;
      const ct = String(resp.headers()["content-type"] || "");
      if (ct && !/json|javascript|text/i.test(ct)) return;
      let path = "?";
      try { path = new URL(u).pathname.replace(/\d{5,}/g, "N").slice(0, 40); } catch {}
      rc.endpoints[path] = (rc.endpoints[path] || 0) + 1;
      Promise.resolve(resp.text()).then((t: string) => { rc.ingestText(t); }).catch(() => {});
    } catch {}
  });
  return rc;
}

/**
 * Комментарии к открытой странице поста: JSON (надёжно) + DOM (запасной вариант).
 * При пустом результате возвращает диагностику - что именно было на странице.
 */
/**
 * Собрано подозрительно мало: меньше трети от счётчика (в пределах лимита amount), при счётчике от 6.
 * Счётчик включает скрытые/удалённые ответы, поэтому порог мягкий.
 */
export function isFewComments(got: number, expected: number, amount = 30): boolean {
  if (!(expected >= 6)) return false;
  const want = Math.min(expected, amount);
  return got * 3 < want;
}

/** Объединяем два снимка одной страницы: при виртуализации верхние ответы могут исчезнуть из DOM. */
export function mergeCommentSnapshots(first: Comment[], next: Comment[], amount: number): Comment[] {
  const out: Comment[] = [];
  const seen = new Set<string>();
  for (const comment of [...first, ...next]) {
    const key = (comment.author + "|" + comment.text.slice(0, 80)).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(comment);
    if (out.length >= amount) break;
  }
  return amount > 0 ? out : [];
}

async function collectCommentsFull(page: Page, rc: ReplyCollector, amount: number, code: string, expectedFromList = 0): Promise<{ data: Comment[]; diag: string; pageText: string; expected: number }> {
  // Встроенный JSON: не только блоки с thread_items, но и любые с кодом поста или полями постов Threads
  const needles = ["thread_items", code, "reply_to_author"];
  await ingestPreloadedJson(page, rc, needles);
  const dom = await collectComments(page, amount, code).catch(() => [] as Comment[]);
  // Повторно - то, что догрузилось при прокрутке внутри collectComments
  await ingestPreloadedJson(page, rc, needles);
  // Второй DOM-способ: по ссылкам-датам ответов (не зависит от data-pressable-container)
  const byTime = await collectRepliesByTimeLinks(page, code).catch(() => [] as Comment[]);
  // Счётчик самого поста со страницы поста точнее числа из ленты (у цитат лента брала счётчик цитируемого поста)
  const expected = expectedOf(rc, expectedFromList);
  const out: Comment[] = [];
  const seen = new Set<string>();
  const key = (c: { author: string; text: string }) => (c.author + "|" + c.text.slice(0, 80)).toLowerCase();
  for (const r of rc.bestReplies) {
    if (!r.text) continue;
    const c: Comment = { author: r.author, text: cleanPostText(r.text), avatar: r.avatar };
    if (!seen.has(key(c))) { seen.add(key(c)); out.push(c); }
  }
  for (const c of [...dom, ...byTime]) {
    if (!seen.has(key(c))) { seen.add(key(c)); out.push(c); }
  }
  let diag = "";
  let pageText = "";
  if (!out.length || isFewComments(out.length, expected, amount)) {
    const snap = await page.evaluate((mainCode: string) => {
      const cont = document.querySelectorAll('div[data-pressable-container="true"]');
      return {
        url: location.href,
        containers: cont.length,
        articles: document.querySelectorAll('article,div[role="article"]').length,
        mainInDom: Boolean(document.querySelector(`a[href*="/post/${mainCode}"]`)),
        timeLinks: Array.from(document.querySelectorAll('a[href*="/post/"]')).filter((a) => a.querySelector("time")).length,
        unavailable: /post not available|post unavailable|пост недоступен|публикация недоступна/i.test(document.body?.innerText || ""),
        repliesOff: /replies (are )?(turned off|limited|disabled)|can'?t reply|only (people|profiles) .{0,40} can reply|some replies (are )?hidden|ответы (отключены|ограничены|скрыты)|отвечать могут только/i.test(document.body?.innerText || ""),
        jsonBlobs: Array.from(document.querySelectorAll('script[type="application/json"]')).filter((e) => (e.textContent || "").includes("thread_items")).length,
        blobsWithCode: Array.from(document.querySelectorAll('script[type="application/json"]')).filter((e) => (e.textContent || "").includes(mainCode)).length,
        htmlHasCode: (document.documentElement?.outerHTML || "").split(mainCode).length - 1,
        title: (document.title || "").slice(0, 60),
        body: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 320),
        long: (document.body?.innerText || "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 6000),
      };
    }, code).catch(() => null);
    pageText = snap?.long || "";
    let path = "";
    try { const u = new URL(snap?.url || ""); path = u.pathname + (u.search ? u.search.slice(0, 40) : ""); } catch { path = snap?.url || ""; }
    // Порядок: сначала то, что объясняет причину (видно и в обрезанной строке Telegram)
    const got = `собрано ${out.length}${expected ? ` из ~${expected} по счётчику` : ""} (JSON ${rc.bestReplies.length}, DOM ${dom.length}, по датам ${byTime.length})`;
    diag = snap
      ? `${got}; стр. ${path}${path.includes(`/post/${code}`) ? "" : " (НЕ страница поста)"}; пост в DOM ${snap.mainInDom ? "да" : "нет"}${snap.unavailable ? ", «Post not available»" : ""}${snap.repliesOff ? ", ответы ограничены автором" : ""}; DOM: контейнеров ${snap.containers}, ссылок-дат ${snap.timeLinks}; ` +
        `${rc.shape()}; JSON: ${rc.stats()}, блоков с thread_items ${snap.jsonBlobs}, с кодом поста ${snap.blobsWithCode}, код в HTML ${snap.htmlHasCode}×; title "${snap.title}"; текст: "${snap.body.slice(0, 200)}"`
      : `${got}; ${rc.shape()}; JSON: ${rc.stats()}; DOM недоступен`;
  }
  return { data: out.slice(0, amount), diag, pageText, expected };
}

/** Ожидаемое число ответов: счётчик самого поста из JSON его страницы, иначе - число из ленты (pr101) */
export function expectedOf(rc: { mainReplyCount: number | null }, fromList: number): number {
  return rc.mainReplyCount !== null ? rc.mainReplyCount : fromList;
}

/**
 * Ответы по ссылкам-датам: у каждого поста в Threads есть <a href="/@user/post/CODE"><time>..</time></a>.
 * Для каждой такой ссылки (кроме самого поста) берём самый большой блок-предок, в котором нет ДРУГИХ
 * ссылок-дат, - это карточка ответа. Автор - из href, текст - самый длинный span[dir=auto] без служебных слов.
 * Всё, что в документе выше ссылки-даты самого поста, - цепочка-предок, а не комментарии.
 */
export async function collectRepliesByTimeLinks(page: Page, mainCode: string): Promise<Comment[]> {
  const raw = await page.evaluate((mainCode: string) => {
    const NOISE = /^(Follow|Подписаться|Translate|Перевести|See translation|Показать перевод|Reply|Ответ|Ответить|Repost|Share|Send|Like|More|Verified|Author|Автор|Ещё|Нравится|Поделиться|Top|Popular|Популярное|Post not available|View activity|Thread|Ветка|Edited|Изменено)$/i;
    const links = Array.from(document.querySelectorAll('a[href*="/post/"]')).filter((a) => a.querySelector("time")) as HTMLAnchorElement[];
    const parse = (a: Element) => {
      const m = (a.getAttribute("href") || "").match(/\/@([A-Za-z0-9._]+)\/post\/([A-Za-z0-9_-]+)/);
      return m ? { author: m[1].toLowerCase(), code: m[2] } : null;
    };
    const mainLink = links.find((a) => parse(a)?.code === mainCode) || null;
    const out: Array<{ author: string; text: string; avatar: string }> = [];
    const seen = new Set<string>();
    for (const a of links) {
      const info = parse(a);
      if (!info || info.code === mainCode || seen.has(info.code)) continue;
      // Предки поста (выше него в документе) - не комментарии
      if (mainLink && (a.compareDocumentPosition(mainLink) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      let card: Element = a;
      while (card.parentElement && card.parentElement !== document.body) {
        const others = Array.from(card.parentElement.querySelectorAll('a[href*="/post/"]')).filter((x) => x.querySelector("time") && parse(x)?.code !== info.code);
        if (others.length) break;
        card = card.parentElement;
      }
      let text = "";
      card.querySelectorAll('span[dir="auto"]').forEach((s) => {
        if (s.closest("a[href*=\"/post/\"]") === a) return;
        const v = ((s as HTMLElement).innerText || s.textContent || "").trim();
        if (!v || v.toLowerCase() === info.author || NOISE.test(v) || /^[\d.,\s]+[KkMmКкМм]?$/.test(v) || /^\d+\s*(h|m|s|d|w|y|ч|м|с|д|н|г|мин|нед)\.?$/i.test(v) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(v)) return;
        if (v.length > text.length) text = v;
      });
      let avatar = "";
      const img = card.querySelector('img[alt*="profile picture"], img[alt*="Profile picture"], img[alt*="фото профиля"], img[alt*="Фото профиля"]') as HTMLImageElement | null;
      if (img) avatar = img.currentSrc || img.src || "";
      if (!text || !/[\p{L}\p{Extended_Pictographic}]/u.test(text)) continue;
      seen.add(info.code);
      out.push({ author: "@" + info.author, text, avatar });
    }
    return out;
  }, mainCode).catch(() => [] as Array<{ author: string; text: string; avatar: string }>);
  return (raw as Array<{ author: string; text: string; avatar: string }>).map((c) => ({ author: c.author, text: cleanPostText(c.text), avatar: c.avatar || undefined } as Comment));
}

/** Предзагруженный JSON страницы (первая порция ленты и её page_info). */
async function ingestPreloadedJson(page: Page, feed: { ingestText(t: string, src?: string): number }, needles: string[] = ["thread_items"]): Promise<void> {
  const blobs = await page.evaluate((needles: string[]) => {
    const out: string[] = [];
    let total = 0;
    document.querySelectorAll('script[type="application/json"]').forEach((el) => {
      const t = el.textContent || "";
      if (total > 6_000_000 || !needles.some((n) => t.includes(n))) return;
      total += t.length;
      out.push(t);
    });
    return out;
  }, needles).catch(() => [] as string[]);
  for (const b of blobs as string[]) feed.ingestText(b, "html");
}

// Count only posts that survive the same merge used by the pagination endpoint.
export function paginationReady(base: Post[], candidates: Post[], target: number, username: string) {
  const valid = candidates.filter(p => (!p.author || p.author.toLowerCase().replace(/^@/,"") === username) && isProfileContent(p));
  const merged = mergePostLists(base, valid);
  return merged.length >= target && new Set(merged.map(postCodeOf).filter(Boolean)).size >= target;
}

async function collectPosts(page: Page, target = 20, expectedUsername?: string, feed?: FeedCollector, base?: Post[]): Promise<Post[]> {
  const all: Post[] = [], seen = new Set<string>();
  let stall = 0;
  const cleanExpected = expectedUsername ? expectedUsername.toLowerCase().replace(/^@/, '') : '';
  if (feed) await ingestPreloadedJson(page, feed);
  const combined = () => (feed ? mergeDomWithFeed(all, feed.posts as Post[]) : all);
  let lastTotal = 0, extraRounds = 0;
  // Чем больше постов нужно, тем больше раундов прокрутки (≈2-4 новых поста за раунд).
  const maxRounds = Math.min(60, Math.max(10, Math.ceil(target / 2) + 8));
  for (let i = 0; i < maxRounds; i++) {
    const evaluated = await page.evaluate((targetUname: string) => {
      const posts: {
        text: string;
        has_image: boolean;
        has_video: boolean;
        videoUrl?: string;
        imageUrl?: string;
        images?: string[];
        postUrl?: string;
        likes?: string;
        replies?: string;
        date?: string;
        author?: string;
        authorAvatar?: string;
      }[] = [];
      const seen = new Set<string>();

      // Поиск предзагруженного Relay JSON в тегах script для точных метрик и видео
      const relayMap = new Map<string, { likes?: string; replies?: string; videoUrl?: string; imageUrl?: string }>();
      try {
        const jsonScripts = document.querySelectorAll('script[type="application/json"]');
        jsonScripts.forEach(script => {
          const raw = script.textContent || "";
          if (raw.includes("like_count") || raw.includes("video_versions") || raw.includes("direct_reply_count") || raw.includes("text_post_app_info")) {
            try {
              const parsed = JSON.parse(raw);
              function traverse(node: any) {
                if (!node || typeof node !== "object") return;
                if (node.caption && typeof node.caption.text === "string") {
                  const key = node.caption.text.trim().substring(0, 60);
                  const l = node.like_count !== undefined ? String(node.like_count) : "";
                  const r = (node.text_post_app_info && node.text_post_app_info.direct_reply_count !== undefined)
                    ? String(node.text_post_app_info.direct_reply_count)
                    : (node.comment_count !== undefined ? String(node.comment_count) : "");
                  const v = (node.video_versions && node.video_versions.length > 0) ? node.video_versions[0].url : "";
                  const img = node.image_versions2?.candidates?.[0]?.url || "";
                  if (key && !relayMap.has(key)) {
                    relayMap.set(key, { likes: l, replies: r, videoUrl: v, imageUrl: img });
                  }
                }
                if (Array.isArray(node)) {
                  for (let idx = 0; idx < node.length; idx++) traverse(node[idx]);
                } else {
                  for (const k of Object.keys(node)) {
                    if (typeof node[k] === "object") traverse(node[k]);
                  }
                }
              }
              traverse(parsed);
            } catch (e) {}
          }
        });
      } catch (e) {}

      const containers = document.querySelectorAll('div[data-pressable-container="true"],article,div[role="article"]');
      for (let cIdx = 0; cIdx < containers.length; cIdx++) {
        const container = containers[cIdx];
        // Ignore modal controls before expanding to ancestor nodes with feed buttons.
        if (container.closest('[role="dialog"],[aria-modal="true"],dialog') &&
            !container.querySelector('a[href*="/post/"],time')) continue;

        // Находим родительскую карточку поста, чтобы захватить кнопки действий (лайки, ответы)
        let root: HTMLElement = container as HTMLElement;
        let parent = container.parentElement;
        for (let d = 0; d < 3 && parent; d++) {
          if (parent.querySelector('svg[aria-label*="Like" i], svg[aria-label*="Нравится" i], svg[aria-label*="Reply" i], svg[aria-label*="Ответить" i], svg[aria-label*="Repost" i]')) {
            root = parent;
            break;
          }
          parent = parent.parentElement;
        }

        let bestText = "";
        let has_image = false;
        let has_video = false;
        let videoUrl = "";
        const imgList: string[] = [];

        try {
          const imgs = root.querySelectorAll('img[src*="cdninstagram.com"],img[src*="fbcdn.net"]');
          for (let imgIdx = 0; imgIdx < imgs.length; imgIdx++) {
            const node = imgs[imgIdx] as HTMLImageElement;
            const src = node.currentSrc || node.src;
            if ((node.naturalWidth || node.width || 0) > 150 || (src && !src.includes("s150x150") && !src.includes("s50x50") && !node.alt?.includes("profile picture"))) {
              has_image = true;
              if (src && !imgList.includes(src)) imgList.push(src);
            }
          }
        } catch (e) {}

        try {
          const vid = (root.querySelector("video") || container.querySelector("video")) as HTMLVideoElement | null;
          if (vid) {
            has_video = true;
            const vSrc = vid.currentSrc || vid.src || vid.querySelector("source")?.src || vid.getAttribute("data-src") || "";
            if (vSrc && !vSrc.startsWith("blob:")) {
              videoUrl = vSrc;
            }
          }
          if (!has_video) {
            has_video = root.querySelectorAll('video,div[role="button"] svg[aria-label*="video" i],div[role="button"] svg[aria-label="Play" i],svg[aria-label*="видео" i]').length > 0;
          }
        } catch (e) {}

        let postUrl = "";
        try {
          const pLink = (root.querySelector('a[href*="/post/"]') || container.querySelector('a[href*="/post/"]')) as HTMLAnchorElement | null;
          if (pLink) postUrl = pLink.getAttribute("href") || "";
        } catch (e) {}

        let author = "";
        try {
          const authorLink = root.querySelector('a[href^="/@"][role="link"], a[href^="/@"]');
          if (authorLink) {
            const m = (authorLink.getAttribute("href") || "").match(/\/@([A-Za-z0-9._]+)/);
            if (m) author = m[1].toLowerCase();
          }
        } catch (e) {}

        // Если пост принадлежит другому автору и это не репост запрашиваемого автора,
        // то это блок рекомендаций / suggested posts / лента рекомендаций — пропускаем!
        if (targetUname && author && author !== targetUname) {
          const rootText = ((root as HTMLElement).innerText || "").toLowerCase();
          const isRepost = rootText.includes("repost") || rootText.includes("репост");
          if (!isRepost) {
            continue;
          }
        }

        let authorAvatar = "";
        try {
          const imgs = root.querySelectorAll("img");
          for (let aIdx = 0; aIdx < imgs.length; aIdx++) {
            const alt = (imgs[aIdx].getAttribute("alt") || "").toLowerCase();
            const src = imgs[aIdx].currentSrc || imgs[aIdx].src || "";
            if (alt.includes("profile picture") || alt.includes("фото профиля")) {
              authorAvatar = src;
              break;
            }
          }
        } catch (e) {}

        let date = "";
        try {
          const timeEl = root.querySelector("time") || container.querySelector("time");
          if (timeEl) {
            const rawDt = (timeEl.getAttribute("datetime") || timeEl.innerText || "").trim();
            // Убираем букву T и секунды/Z: 2026-09-15T23:01:39.000Z -> 2026-09-15 23:01
            date = rawDt.replace(/T/g, " ").replace(/:\d{2}(?:\.\d+)?Z$/i, "").replace(/Z$/i, "").trim();
          }
        } catch (e) {}

        let likes = "";
        let replies = "";

        // Хелпер извлечения числовых показателей из элементов и спанов
        function extractCount(el: Element | null): string {
          if (!el) return "";
          const list: Element[] = [el, ...Array.from(el.querySelectorAll("span.x1o0tod, span, div"))];
          for (let idx = 0; idx < list.length; idx++) {
            const val = (list[idx].textContent || "").replace(/[\u00a0\s]/g, " ").trim();
            if (/^\d[\d.,\s]*(?:[kkmм]|тыс\.?|млн\.?)?$/i.test(val)) {
              return val;
            }
          }
          return "";
        }

        function findNear(svg: Element): string {
          const btn = svg.closest('div[role="button"], button') || svg.parentElement;
          if (btn) {
            const c = extractCount(btn);
            if (c) return c;
            if (btn.nextElementSibling) {
              const nc = extractCount(btn.nextElementSibling);
              if (nc) return nc;
            }
          }
          let sib = svg.nextElementSibling;
          for (let d = 0; d < 3 && sib; d++) {
            const sc = extractCount(sib);
            if (sc) return sc;
            sib = sib.nextElementSibling;
          }
          return "";
        }

        // Сканирование всех SVG карточки на предмет лайков и ответов (по title, <title>, aria-label и path)
        try {
          const allSvgs = root.querySelectorAll("svg");
          for (let s = 0; s < allSvgs.length; s++) {
            const svg = allSvgs[s];
            const title = (svg.getAttribute("title") || svg.querySelector("title")?.textContent || "").toLowerCase();
            const aria = (svg.getAttribute("aria-label") || "").toLowerCase();
            const pathD = svg.querySelector("path")?.getAttribute("d") || "";

            // Лайки: "Поставить "Нравится"", "Like", или путь сердечка Meta
            const isLike = title.includes("нравится") || title.includes("like") || aria.includes("нравится") || aria.includes("like") || pathD.includes("M16.5 2") || pathD.includes("10.811 13.272") || pathD.includes("12 20.876");
            if (isLike && !likes) {
              const found = findNear(svg);
              if (found) likes = found;
            }

            // Ответы/Комментарии: "Ответ", "Reply", "коммент", или путь реплики Meta
            const isReply = title.includes("ответ") || title.includes("reply") || aria.includes("ответ") || aria.includes("reply") || title.includes("коммент") || aria.includes("коммент") || pathD.includes("M12 3a9 9") || pathD.includes("4.206.752") || pathD.includes("5.312-.95");
            if (isReply && !replies) {
              const found = findNear(svg);
              if (found) replies = found;
            }
          }
        } catch (e) {}

        // 2. Строка активности под постом (например, "15 ответов · 342 отметки «Нравится»")
        const rootText = ((root as HTMLElement).innerText || root.textContent || "").replace(/[\u00a0\s]+/g, " ");

        if (!replies) {
          const rMatch = rootText.match(/(\d[\d.,\s]*(?:[kkmм]|тыс\.?|млн\.?)?)\s*(?:replies|reply|ответов|ответа|ответ\b)/i);
          if (rMatch) replies = rMatch[1].trim();
        }

        if (!likes) {
          const lMatch = rootText.match(/(\d[\d.,\s]*(?:[kkmм]|тыс\.?|млн\.?)?)\s*(?:likes|like|отметок|отметки|отметка|нравится)\b/i);
          if (lMatch) likes = lMatch[1].trim();
        }

        // 3. Ссылки на ветку поста
        if (!replies) {
          try {
            const links = root.querySelectorAll('a[href*="/post/"]');
            for (let l = 0; l < links.length; l++) {
              const txt = (links[l].textContent || "").replace(/[\u00a0\s]+/g, " ").trim();
              const m = txt.match(/(\d[\d.,\s]*(?:[kkmм]|тыс\.?|млн\.?)?)\s*(?:replies|reply|ответов|ответа)/i);
              if (m) { replies = m[1].trim(); break; }
            }
          } catch (e) {}
        }

        try {
          const spans = container.querySelectorAll('span[dir="auto"],div[dir="auto"],span[class*="x1lliihq"]');
          for (let sIdx = 0; sIdx < spans.length; sIdx++) {
            const text = ((spans[sIdx] as HTMLElement).innerText || "").trim();
            if (text.length < 5) continue;
            if (/^(Follow|Подписаться|Translate|Перевести|See translation|See more|Like|Reply|Repost|Share|Verified|Автор|Ещё|Нравится|Поделиться)/i.test(text)) continue;
            if (/^\d+$/.test(text) || /^\d{1,2}\s*[hчдms]$/i.test(text)) continue;
            if (text.length > bestText.length) bestText = text;
          }
        } catch (e) {}

        // Сопоставление с данными Relay
        if (bestText) {
          const rData = relayMap.get(bestText.substring(0, 60));
          if (rData) {
            if (!likes && rData.likes) likes = rData.likes;
            if (!replies && rData.replies) replies = rData.replies;
            if (!videoUrl && rData.videoUrl) { videoUrl = rData.videoUrl; has_video = true; }
            if (!imgList.length && rData.imageUrl) { imgList.push(rData.imageUrl); has_image = true; }
          }
        }

        if (bestText.length > 3 || has_image || has_video) {
          const key = bestText.substring(0, 100) + (has_image ? "_img" : "") + (has_video ? "_vid" : "");
          if (!seen.has(key)) {
            seen.add(key);
            posts.push({
              text: bestText,
              has_image,
              has_video,
              videoUrl: videoUrl || undefined,
              imageUrl: imgList[0],
              images: imgList,
              postUrl,
              author,
              authorAvatar,
              date,
              likes,
              replies,
            });
          }
        }
      }
      return posts;
    }, cleanExpected) as unknown;
    if (!Array.isArray(evaluated)) throw new Error("Threads returned an invalid posts collection");
    const current = evaluated as Post[];
    let added = 0;
    for (const post of current) {
      if (!post || typeof post.text !== "string") continue;
      if (cleanExpected && post.author && post.author.toLowerCase() !== cleanExpected) {
        continue;
      }
      const value = { ...post, text: cleanPostText(post.text) };
      if (!isProfileContent(value)) continue;
      if (value.text.length < 3 && !value.has_image && !value.has_video) continue;
      const key = value.text.slice(0, 120) + (value.has_image ? "_img" : "") + (value.has_video ? "_vid" : "");
      if (!seen.has(key)) { seen.add(key); all.push(value); added++; }
    }
    void added;
    const candidates = combined();
    const total = candidates.length;
    // At most ten extra candidates if duplicates, pinned posts or missing codes reduce the usable tail.
    if (total >= target && (!base || total >= target + 10 || paginationReady(base,candidates,target,cleanExpected) || extraRounds++ >= 2)) break;
    stall = total > lastTotal ? 0 : stall + 1;
    lastTotal = total;
    // Threads сам сообщил, что дальше постов нет - крутить бессмысленно.
    if (feed && feed.hasNextPage === false && stall >= 1) break;
    // Без подтверждения от Threads сдаёмся только после 4 пустых раундов подряд
    // с нарастающим ожиданием: подгрузка порции может занимать несколько секунд.
    // Если Threads подтвердил, что посты ещё есть (has_next_page=true), ждём дольше:
    // по логам сбор сдавался на 10-14 постах при has_next_page=true.
    if (stall >= (feed && feed.hasNextPage === true ? 7 : 4)) break;
    // Есть перехваченный запрос ленты - берём следующую порцию им, а не прокруткой (быстрее и не зависит
    // от того, сработает ли подгрузка при скролле). Не вышло - прокрутка, как раньше.
    if (feed && (await replayNextPage(page, feed)) > 0) {
      await sleep(250);
      continue;
    }
    await scrollFeed(page, stall);
    await sleep(stall === 0 ? 900 : 1200 + stall * 700);
  }
  // От свежего к старому: закреплённые посты и посты, найденные только в сети, иначе шли вразнобой
  const result = sortPostsNewestFirst(combined()).slice(0, base ? target + 10 : target);
  if (feed && result.length < target && feed.hasNextPage !== false) {
    // Лента не догрузилась, хотя Threads не сообщал о конце: запоминаем, как выглядела страница
    const s = await page.evaluate(() => {
      const se = document.scrollingElement || document.documentElement;
      let inner = 0;
      document.querySelectorAll("div").forEach((el) => {
        if (inner < 3 && el.scrollHeight > el.clientHeight + 200 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) inner++;
      });
      return {
        y: Math.round(window.scrollY), h: se.scrollHeight, vh: window.innerHeight, inner,
        cards: document.querySelectorAll('div[data-pressable-container="true"]').length,
        tail: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(-120),
      };
    }).catch(() => null);
    feed.scrollDiag = s
      ? `прокрутка: y=${s.y} из ${s.h} (окно ${s.vh}), внутр. прокручиваемых блоков ${s.inner}, карточек ${s.cards}; конец страницы: "${s.tail}"`
      : "прокрутка: страница недоступна";
  }
  return result;
}

/**
 * Вердикт проверки профиля.
 *
 * "ok"              - страница профиля отрендерилась
 * "session_expired" - сессия аккаунта мертва (редирект на /login или форма входа)
 * "user_not_found"  - ЕСТЬ положительное доказательство, что профиля не существует
 * "inconclusive"    - доказательств нет (таймаут навигации, about:blank, пустой DOM).
 *                     Это НЕ "профиль не найден" - нужно попробовать другой аккаунт.
 */
export type ProfileVerdict = "ok" | "access_restricted" | "user_not_found" | "session_expired" | "inconclusive";

const CONTENT_SELECTOR = 'div[data-pressable-container="true"],article,div[role="article"],header,div[role="banner"],main';

const LOGGED_OUT_MARKERS = [
  "log in with instagram",
  "log in to threads",
  "sign up with instagram",
  "войти через instagram",
  "войти с помощью instagram",
  "войти в threads",
  "зарегистрироваться через instagram",
];

function hasLoggedOutMarkers(text: string): boolean {
  const t = (text || "").toLowerCase();
  return LOGGED_OUT_MARKERS.some(m => t.includes(m));
}

async function checkProfile(page: Page, env: Env, username: string, info?: { detail?: string }): Promise<ProfileVerdict> {
  const cleanUser = username.toLowerCase().replace(/^@/, "");
  const targetUrl = `${BASE(env)}/@${cleanUser}`;

  // Навигация с одной повторной попыткой. ВАЖНО: не глушим ошибку молча -
  // упавшая навигация оставляет about:blank, и раньше это превращалось в ложный user_not_found.
  let response: any = null;
  let navError: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    navError = null;
    try {
      response = await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: attempt === 0 ? 20_000 : 15_000,
      });
      break;
    } catch (e) {
      navError = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    }
  }

  // Даем SPA React смонтироваться, но не дольше необходимого
  await page.waitForSelector(CONTENT_SELECTOR, { timeout: 5_000 }).catch(() => {});

  const currentUrl = page.url();
  let httpStatus = 0;
  try { httpStatus = response ? await response.status() : 0; } catch { httpStatus = 0; }

  // 1. Навигация не удалась и мы не на Threads -> доказательств нет
  if (!isThreadsHost(currentUrl)) {
    await logSystem(env, "warn", "scraper", `Проверка @${cleanUser}: навигация не завершилась (url=${currentUrl || "пусто"}, status=${httpStatus || "нет"}, ошибка=${navError || "нет"}) - вердикт не вынесен`);
    return "inconclusive";
  }

  // 2. Редирект на /login = мертвая сессия аккаунта-скрапера
  if (isLoginUrl(currentUrl)) {
    return "session_expired";
  }

  // 2a. Редирект на /accounts/suspended, /challenge, /checkpoint = Meta заблокировала
  //     САМ технический аккаунт. Раньше это уходило в "inconclusive": аккаунт оставался
  //     «Активен» и на каждом запросе сжигал ~8 секунд браузера перед ротацией.
  if (isAccountBlockedUrl(currentUrl)) {
    await logSystem(env, "warn", "scraper", `Проверка @${cleanUser}: Threads заблокировал технический аккаунт (редирект на ${currentUrl}) - аккаунт выводится из ротации`);
    return "session_expired";
  }

  // 3. Threads сам вернул 404 для URL профиля = сильное доказательство отсутствия
  if (httpStatus === 404) {
    return "user_not_found";
  }
  if (httpStatus >= 500 || httpStatus === 429) {
    await logSystem(env, "warn", "scraper", `Проверка @${cleanUser}: Threads вернул HTTP ${httpStatus} - вердикт не вынесен`);
    return "inconclusive";
  }

  // 4. Считываем DOM один раз
  const snapshot = await page.evaluate(() => {
    const body = document.body ? document.body.innerText : "";
    const q = (sel: string) => Boolean(document.querySelector(sel));
    return {
      body,
      title: document.title || "",
      url: location.href,
      hasPost: q('div[data-pressable-container="true"],article,[role="article"],a[href*="/post/"] time'),
      hasContent: q('div[data-pressable-container="true"],article,div[role="article"],header,div[role="banner"],main'),
      // Признаки АВТОРИЗОВАННОЙ сессии: таких элементов у гостя нет вообще
      authedNav: q(
        '[aria-label="Your profile"],[aria-label="Ваш профиль"],' +
        'a[href="/settings"],[aria-label="Settings"],[aria-label="Настройки"],' +
        '[aria-label="Notifications"],[aria-label="Уведомления"],' +
        '[aria-label="Create post"],[aria-label="Новый пост"],' +
        '[aria-label="Search"],[aria-label="Поиск"]'
      ),
      // Признаки ГОСТЯ: ссылки на вход и регистрацию
      loginLink: q('a[href*="/login"],a[href*="accounts/login"],a[href*="instagram.com/accounts/login"]'),
      signupLink: q('a[href*="signup"],a[href*="/register"]'),
      // Профиль пользователя присутствует в DOM (h1/h2 с handle или ссылка на профиль)
      hasProfileHandle: Boolean(
        Array.from(document.querySelectorAll('a[href^="/@"]')).some((a) => (a.getAttribute("href") || "").length > 2)
      ),
    };
  }).catch(() => null);

  if (!snapshot) {
    await logSystem(env, "warn", "scraper", `Проверка @${cleanUser}: не удалось прочитать DOM - вердикт не вынесен`);
    return "inconclusive";
  }

  // 5. Структурная проверка авторизации. ВАЖНО: она идёт ПЕРЕД любыми выводами
  //    о существовании профиля, потому что гостю Threads показывает совсем другую страницу.
  const loggedOutText = hasLoggedOutMarkers(snapshot.body) || hasLoggedOutMarkers(snapshot.title);
  if (!snapshot.authedNav && (loggedOutText || snapshot.loginLink || snapshot.signupLink)) {
    await logSystem(env, "warn", "scraper", `Проверка @${cleanUser}: аккаунт фактически разлогинен (authedNav=false, loginLink=${snapshot.loginLink}, signupLink=${snapshot.signupLink}, текстВхода=${loggedOutText}) на ${currentUrl}`);
    return "session_expired";
  }

  // 6. Явный текст "страница недоступна / аккаунт не найден" = доказательство отсутствия
  if (isUserNotFoundPage(snapshot.title) || isUserNotFoundPage(snapshot.body)) {
    return "user_not_found";
  }

  // 7. Авторизованная сессия выброшена с URL профиля на ленту/главную.
  //    Именно так Threads ведёт себя с несуществующими профилями.
  const path = (() => {
    try { return new URL(currentUrl).pathname.toLowerCase().replace(/\/+$/, ""); } catch { return ""; }
  })();
  const FEED_PATHS = ["", "/", "/for_you", "/following", "/home", "/explore"];
  if (FEED_PATHS.includes(path)) {
    await logSystem(env, "warn", "scraper", `Проверка @${cleanUser}: Threads увёл сессию с профиля на ленту (${currentUrl})`);
    return "user_not_found";
  }

  // 8. Ушли куда-то ещё (checkpoint, интерстициал, чужой профиль) - доказательств нет
  if (!isProfileUrl(currentUrl, cleanUser)) {
    await logSystem(env, "warn", "scraper", `Проверка @${cleanUser}: Threads увёл сессию на ${currentUrl} - вердикт не вынесен`);
    return "inconclusive";
  }

  if (privateProfileNotice(snapshot.body, snapshot.hasPost)) return "access_restricted";

  // 9. Контент отрендерился - профиль существует
  if (snapshot.hasContent) {
    return "ok";
  }

  // 10. Пустой DOM без единого маркера. Раньше здесь возвращался user_not_found -
  //     это и была причина ложных 404 на существующих профилях.
  const emptyDetail = `страница не отдала контент (title="${(snapshot.title || "").slice(0, 60)}", body=${(snapshot.body || "").length} симв.: "${(snapshot.body || "").replace(/\s+/g, " ").trim().slice(0, 160)}")`;
  if (info) info.detail = emptyDetail;
  await logSystem(env, "warn", "scraper", `Проверка @${cleanUser}: ${emptyDetail.replace("страница", `страница ${snapshot.url}`)} - вердикт не вынесен`);
  return "inconclusive";
}

/** Состояние голосования аккаунтов за вердикт "профиль не найден". */
type VerdictState = {
  notFoundVotes: string[];
  inconclusiveAccounts: string[];
  requiredVotes: number;
  /** Что видели аккаунты, не давшие вердикта (для текста ошибки в админке) */
  details?: string[];
  /** Кеш независимой HTTP-проверки, чтобы не дёргать её на каждом аккаунте */
  httpCheck?: PublicProfileResult | null;
};

async function newVerdictState(env: Env): Promise<VerdictState> {
  let aliveCount = 0;
  try {
    const row = await env.DB
      .prepare("SELECT COUNT(*) AS c FROM threads_accounts WHERE enabled=1 AND is_alive=1")
      .first<{ c: number }>();
    aliveCount = Number(row?.c || 0);
  } catch {
    aliveCount = 0;
  }
  // Отсутствие профиля должны подтвердить минимум два независимых аккаунта,
  // иначе один глючный аккаунт отравляет кеш на всех пользователей.
  return { notFoundVotes: [], inconclusiveAccounts: [], requiredVotes: aliveCount >= 2 ? 2 : 1 };
}

type VerdictOutcome =
  | { action: "proceed" }
  | { action: "rotate" }
  | { action: "http_data"; data: ProfileData }
  | { action: "return"; status: ThreadsStatus; account?: string; error?: string };

/**
 * Единая точка принятия решения по вердикту checkProfile.
 * Ключевой принцип: user_not_found возвращается только при положительном
 * доказательстве, подтверждённом кворумом аккаунтов и не опровергнутом
 * независимой HTTP-проверкой публичной страницы профиля.
 */
async function resolveVerdict(
  env: Env,
  account: Account,
  username: string,
  verdict: ProfileVerdict,
  state: VerdictState
): Promise<VerdictOutcome> {
  if (verdict === "ok") return { action: "proceed" };
  if (verdict === "access_restricted") return {action:"return",status:verdict,account:account.name,error:"Это закрытый профиль."};

  if (verdict === "session_expired") {
    await logSystem(env, "warn", "scraper", `Сессия истекла у аккаунта [${account.name}] при запросе @${username}`);
    await markSessionExpired(env, account.name);
    return { action: "rotate" };
  }

  if (verdict === "inconclusive") {
    state.inconclusiveAccounts.push(account.name);
    await logSystem(env, "warn", "scraper", `Аккаунт [${account.name}] не смог достоверно проверить @${username} - пробуем следующий аккаунт`);
    await markTransientError(env, account.name, new Error("Проверка профиля не дала однозначного результата"));
    return { action: "rotate" };
  }

  // verdict === "user_not_found"
  // ВЕТО: независимая HTTP-проверка публичной страницы профиля без браузера и без куки.
  // Результат кешируется в state, чтобы не дёргать сеть на каждом аккаунте.
  const pub = state.httpCheck ?? (state.httpCheck = await fetchPublicProfile(username));
  const existsPublicly = pub.exists;
  if (existsPublicly === true) {
    state.inconclusiveAccounts.push(account.name);
    // Аккаунт не видит профиль, который заведомо существует. Значит сессия нерабочая -
    // помечаем её мёртвой, чтобы она больше не участвовала в ротации и не тратила время.
    await markSessionExpired(env, account.name);
    await logSystem(env, "warn", "scraper", `Аккаунт [${account.name}] сообщил, что @${username} не найден, но публичная страница Threads подтверждает существование профиля (${pub.detail || "данные получены"}). Аккаунт помечен мёртвым, вердикт отклонён`);

    // Если HTTP-источник уже дал посты - нет смысла жечь оставшиеся запуски браузера.
    if (pub.profile && (pub.posts?.length || 0) > 0) {
      await logSystem(env, "info", "scraper", `@${username}: отдаём данные из публичного HTTP-источника (${pub.posts!.length} постов), остальные аккаунты не опрашиваем`);
      return { action: "http_data", data: { profile: pub.profile, posts: pub.posts!, partial: true, source: "http" } };
    }
    return { action: "rotate" };
  }

  state.notFoundVotes.push(account.name);
  await logSystem(env, "warn", "scraper", `Аккаунт [${account.name}] сообщил, что @${username} не найден (голос ${state.notFoundVotes.length} из ${state.requiredVotes}, HTTP-проверка: ${existsPublicly === false ? "подтверждает 404" : "не дала ответа"})`);

  if (existsPublicly === false || state.notFoundVotes.length >= state.requiredVotes) {
    await logSystem(env, "warn", "scraper", `Отсутствие @${username} подтверждено (${state.notFoundVotes.join(", ")}). Возвращаем user_not_found`);
    return { action: "return", status: "user_not_found", account: state.notFoundVotes.join(", ") };
  }
  return { action: "rotate" };
}

/** Итог, когда доступные аккаунты закончились, а однозначного ответа нет. */
function verdictOnExhaustion(username: string, state: VerdictState, tried: string[]): VerdictOutcome & { action: "return" } {
  if (state.notFoundVotes.length > 0) {
    return { action: "return", status: "user_not_found", account: state.notFoundVotes.join(", ") };
  }
  if (state.inconclusiveAccounts.length > 0) {
    // Ни один аккаунт не дал достоверного ответа.
    // Это НЕ "профиль не найден" - отрицательный кеш писать нельзя.
    return {
      action: "return",
      status: "service_error",
      account: state.inconclusiveAccounts.join(", "),
      error: "Аккаунты-скраперы не смогли достоверно проверить профиль",
    };
  }
  return { action: "return", status: "all_dead", account: tried.join(", ") || undefined };
}

/**
 * Независимая HTTP-проверка существования профиля без браузера.
 * Используется ТОЛЬКО чтобы наложить вето на user_not_found:
 * если публичная страница профиля отвечает 200 и содержит username в title/og:title,
 * значит профиль существует и объявлять его отсутствующим нельзя.
 *
 * Возвращает: true - профиль точно существует, false - точно отсутствует (404), null - неизвестно.
 */
/** Результат независимого HTTP-запроса публичной страницы профиля. */
export type PublicProfileResult = {
  /** true - профиль существует, false - точно отсутствует (404), null - неизвестно */
  exists: boolean | null;
  profile?: ProfileMeta;
  posts?: Post[];
  /** Короткое описание того, что удалось достать - для логов */
  detail?: string;
  /**
   * Посты автора из встроенного JSON ленты (edges -> thread_items), разобранные тем же сборщиком,
   * что и сетевые ответы браузера (pr105): с картинками, видео, лайками и ответами.
   */
  feedPosts?: Post[];
  /** Threads в этом JSON сам сообщил, что лента закончилась (has_next_page=false) */
  feedEnd?: boolean;
};

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      try { return String.fromCodePoint(Number(n)); } catch { return ""; }
    })
    .replace(/\\"/g, '"')
    .replace(/\\u00([0-9a-fA-F]{2})/g, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ""; }
    })
    .trim();
}

// Search only inside a single meta tag. A missing property used to make every
// quote in the following JSON a possible end of the content attribute.
function readMeta(html: string): Map<string,string> {
  const values = new Map<string,string>();
  for (const [tag] of html.matchAll(/<meta\s[^<>]*>/gi)) {
    let property = "", name = "", content = "";
    for (const attr of tag.matchAll(/\s([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      const value = attr[2] ?? attr[3] ?? attr[4];
      switch (attr[1].toLowerCase()) {
        case "property": property = value; break;
        case "name": name = value; break;
        case "content": content = value; break;
      }
    }
    const key = (property || name).toLowerCase();
    if (key && content && !values.has(key)) values.set(key, content);
  }
  return values;
}

export function metaContent(html: string, property: string): string {
  return decodeEntities(readMeta(html).get(property.toLowerCase()) || "");
}

export function jsonLdBlocks(html: string): any[] {
  const out: any[] = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = decodeEntities(m[1]).trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      out.push(parsed);
    } catch {
      // Некоторые блоки содержат несколько объектов подряд - пробуем починить
      try { out.push(JSON.parse(`[${raw.replace(/}\s*{/g, "},{")}]`)); } catch { /* skip */ }
    }
  }
  return out;
}

/**
 * Вытаскивает JSON-объект, начинающийся в позиции start (должна указывать на "{").
 * Учитывает строки и экранирование, чтобы скобки внутри текста поста не ломали разбор.
 */
export function sliceBalancedJson(src: string, start: number, maxLen: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  const end = Math.min(src.length, start + maxLen);
  for (let i = start; i < end; i++) {
    const ch = src[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Все JSON-нагрузки, из которых можно достать посты.
 *
 * 1. Блоки <script type="application/json"> - основной канал Threads для предзагрузки.
 * 2. Обычные <script> без атрибута type: Meta Comet складывает предзагруженные ответы
 *    GraphQL в присваивания вида __bbox = {...} или RelayPrefetchedStreamCache = {...}.
 *    Раньше regex их не видел, из-за чего посты не парсились вообще.
 *    Разбор дорог, поэтому пробуем только кандидатов с маркерами постов и с лимитом размера.
 */
export function jsonScriptBlocks(html: string): any[] {
  const out: any[] = [];
  const re = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1].trim();
    if (!raw || raw.length < 20) continue;
    try { out.push(JSON.parse(raw)); } catch { /* skip */ }
  }

  // Маркеры, по которым стоит вообще пытаться парсить объект: без них это пустая трата CPU.
  const MARKERS = ['"text_post_app_info"', '"thread_items"', '"edges"', '"shortcode"', '"pk"'];
  const scriptRe = /<script(?![^>]*type=["']application\/(?:ld\+)?json["'])[^>]*>([\s\S]*?)<\/script>/gi;
  // Bound rescans of malformed JS wrappers as well as successful candidates.
  let scanBudget = 4_000_000;
  let candidates = 0;
  let sm: RegExpExecArray | null;
  while ((sm = scriptRe.exec(html)) !== null && candidates < 40) {
    const body = sm[1];
    if (!body || body.length < 80) continue;
    if (!MARKERS.some((k) => body.includes(k))) continue;

    // Ищем каждое вхождение "{" и пробуем сбалансированно вырезать объект.
    let idx = body.indexOf("{");
    while (idx !== -1 && candidates < 40 && scanBudget > 0) {
      const start = idx;
      const limit = Math.min(400_000, scanBudget, body.length - start);
      const slice = sliceBalancedJson(body, start, limit);
      scanBudget -= slice?.length ?? limit;
      idx = body.indexOf("{", start + 1);
      if (!slice || slice.length < 60) continue;
      if (!MARKERS.some((k) => slice.includes(k))) continue;
      candidates++;
      try {
        const parsed = JSON.parse(slice);
        if (parsed && typeof parsed === "object") {
          out.push(parsed);
          // Both post collectors already descend into the parsed object.
          idx = body.indexOf("{", start + slice.length);
        }
      } catch { /* skip */ }
    }
  }

  return out;
}

function flattenLdJson(blocks: any[]): any[] {
  const out: any[] = [];
  const walk = (node: any, depth = 0) => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    if (typeof node === "object") {
      out.push(node);
      for (const key of Object.keys(node)) walk(node[key], depth + 1);
    }
  };
  for (const b of blocks) walk(b);
  return out;
}

function looksLikePost(node: any): boolean {
  if (!node || typeof node !== "object") return false;
  const text = node.text || node.text_post_app_info?.headline;
  if (typeof text !== "string" || text.length < 1) return false;
  return Boolean(node.code || node.id || node.pk || node.caption);
}

export function normalizePost(node: any, ownerUsername: string): Post | null {
  if (!looksLikePost(node)) return null;
  const text = String(node.text || node.text_post_app_info?.headline || node.caption || "").trim();
  if (!text || !isProfileContent({text, date: node.taken_at ? String(node.taken_at) : undefined, postUrl: node.code ? "/post/" + node.code : undefined})) return null;
  const code = String(node.code || node.shortcode || node.id || node.pk || "").trim();
  const author = String(node.user?.username || node.owner?.username || node.username || ownerUsername);
  // ВАЖНО: без явных типов здесь срабатывал приоритет операторов -
  // `a ?? b === false ? c : d` парсится как `(a ?? (b === false)) ? c : d`,
  // из-за чего счётчик лайков всегда выходил пустым.
  const likeRaw = node.like_count ?? node.text_post_app_info?.like_count ?? node.like_and_view_count;
  const likes = typeof likeRaw === "number" || typeof likeRaw === "string" ? String(likeRaw) : "";
  const replies = node.replies_count ?? node.comment_count ?? node.text_post_app_info?.direct_reply_count;
  const images: string[] = [];
  // URL из публичного HTML приходят уже с HTML-экранированием (&amp; вместо &).
  // Если их не раскодировать здесь, рендер экранирует их повторно, и тег <img>
  // уезжает в страницу как текст с &amp;amp;amp; в атрибутах.
  // Браузерный путь отдаёт чистые URL, поэтому на них это не влияло.
  const addImage = (v: any) => {
    if (!v) return;
    if (typeof v === "string") {
      const decoded = decodeEntities(v);
      if (decoded.startsWith("http")) images.push(decoded);
      return;
    }
    if (Array.isArray(v)) { for (const x of v) addImage(x); return; }
    if (typeof v === "object") addImage(v.url || v.src || v.candidate_url || v.display_url);
  };
  addImage(node.image_url || node.thumbnail_url || node.carousel_media || node.display_url);

  const ts = node.taken_at || node.taken_at_timestamp || node.caption?.created_at;
  let date = "";
  if (typeof ts === "number") date = new Date(ts < 1e11 ? ts * 1000 : ts).toISOString();
  else if (typeof ts === "string") date = ts;

  return {
    id: code || undefined,
    text,
    has_image: images.length > 0,
    has_video: Boolean(node.video_url || node.video_versions?.length),
    videoUrl: node.video_url ? String(node.video_url) : undefined,
    imageUrl: images[0],
    images: images.length ? images : undefined,
    postUrl: code ? `https://www.threads.com/@${author}/post/${code}` : undefined,
    likes: String(likes || ""),
    replies: replies != null ? String(replies) : "",
    date: date || undefined,
    author: author.toLowerCase(),
  };
}

export function walkForPosts(root: any, ownerUsername: string, seen: Set<string>, out: Post[], depth = 0) {
  // Глубина 24: предзагруженные ответы Meta Comet вложены глубоко
  // (data -> user -> edge_owner_to_timeline_media -> edges -> node -> ...).
  // Прежний лимит 14 обрывал обход до того, как доходил до постов.
  if (!root || depth > 24 || out.length >= 40) return;
  if (Array.isArray(root)) {
    for (const item of root) walkForPosts(item, ownerUsername, seen, out, depth + 1);
    return;
  }
  if (typeof root !== "object") return;
  const post = normalizePost(root, ownerUsername);
  if (post) {
    const key = (post.id || post.text.slice(0, 80)).toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(post);
    }
  }
  for (const key of Object.keys(root)) walkForPosts(root[key], ownerUsername, seen, out, depth + 1);
}

/**
 * Независимый HTTP-запрос публичной страницы профиля.
 * Работает БЕЗ браузера и БЕЗ куки технических аккаунтов - Threads отдаёт
 * публичные профили поисковым краулерам в виде готового HTML с метаданными.
 *
 * Используется и как вето на ложный user_not_found, и как фолбэк-источник данных,
 * когда все аккаунты-скраперы не дали достоверного ответа.
 */
export async function fetchPublicProfile(username: string, opts: { fast?: boolean } = {}): Promise<PublicProfileResult> {
  const clean = username.toLowerCase().replace(/^@/, "");
  const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
  // fast (pr105): одна быстрая попытка для «сначала без браузера» - чтобы неудача почти не задерживала посетителя
  const hosts = opts.fast ? ["https://www.threads.com"] : ["https://www.threads.net", "https://www.threads.com"];
  const uas = opts.fast ? [GOOGLEBOT] : [
    GOOGLEBOT,
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  ];

  for (const host of hosts) {
    for (const ua of uas) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.fast ? 4_000 : 9_000);
      try {
        const res = await fetch(`${host}/@${clean}`, {
          redirect: "follow",
          signal: controller.signal,
          headers: {
            "user-agent": ua,
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-language": "en-US,en;q=0.9",
          },
        });
        if (res.status === 404) return { exists: false, detail: `${host}: HTTP 404` };
        if (!res.ok) continue;
        if (isLoginUrl(res.url || "")) continue;

        const html = await res.text();
        if (!html || html.length < 200) continue;

        const meta = readMeta(html);
        const ogTitle = decodeEntities(meta.get("og:title") || "");
        const ogDesc = decodeEntities(meta.get("og:description") || "");
        const ogImage = decodeEntities(meta.get("og:image") || "");
        const titleTag = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
        const haystack = `${titleTag} ${ogTitle}`.toLowerCase();

        const ldNodes = flattenLdJson(jsonLdBlocks(html));
        const ldProfile = ldNodes.find((n) => {
          const t = String(n["@type"] || "").toLowerCase();
          return t === "profilepage" || t === "person" || t.includes("profile");
        });

        const profileConfirmed = haystack.includes(clean) || Boolean(ldProfile);
        if (!profileConfirmed) {
          if (isUserNotFoundPage(html.slice(0, 30_000))) return { exists: false, detail: `${host}: маркер "не найдено" в HTML` };
          continue;
        }

        // Собираем метаданные профиля
        let displayName = clean;
        const fromOg = ogTitle.match(/^(.*?)\s*\(@/);
        if (fromOg && fromOg[1].trim()) displayName = fromOg[1].trim();
        else if (ldProfile?.name) displayName = String(ldProfile.name);
        else if (ogTitle && !ogTitle.toLowerCase().startsWith("threads")) displayName = ogTitle.split("•")[0].trim() || clean;

        let bio = "";
        if (ldProfile?.description) bio = String(ldProfile.description);
        else if (ogDesc && !ogDesc.toLowerCase().includes("threads")) bio = ogDesc;

        let followers = "";
        const stat = ldProfile?.interactionStatistic || ldProfile?.interaction_count;
        if (Array.isArray(stat)) {
          const follow = stat.find((s: any) => String(s?.interactionType || "").toLowerCase().includes("follow"));
          if (follow && follow.userInteractionCount != null) followers = String(follow.userInteractionCount);
        } else if (typeof stat === "number") {
          followers = String(stat);
        }
        if (!followers) {
          const fm = ogDesc.match(/([\d.,]+\s?[KMB]?)\s*(?:followers|подписчик)/i);
          if (fm) followers = fm[1];
        }

        const profile: ProfileMeta = {
          username: clean,
          displayName,
          bio,
          avatar: ogImage,
          followers,
          verified: /verified|подтверждён/i.test(ogTitle),
        };

        // Пробуем достать посты из встроенных JSON-блоков
        const posts: Post[] = [];
        const seen = new Set<string>();
        const blocks = jsonScriptBlocks(html);
        for (const block of blocks) walkForPosts(block, clean, seen, posts);
        for (const node of ldNodes) {
          if (node?.text && (node.code || node.id)) {
            const p = normalizePost(node, clean);
            if (p) {
              const key = (p.id || p.text.slice(0, 80)).toLowerCase();
              if (!seen.has(key)) { seen.add(key); posts.push(p); }
            }
          }
        }
        posts.splice(0, posts.length, ...sortPostsNewestFirst(posts));

        // Строгий разбор ленты (только посты этого автора, полные медиа) - для «сначала без браузера»
        const fc = new FeedCollector(clean);
        for (const block of blocks) {
          try { fc.ingestJson(block); } catch { /* битый блок - пропускаем */ }
        }
        const feedPosts = sortPostsNewestFirst(fc.posts as Post[]);

        return {
          exists: true,
          profile,
          posts: posts.slice(0, 20),
          feedPosts,
          feedEnd: fc.hasNextPage === false,
          detail: `${host}: имя="${displayName}", bio=${bio.length} симв., avatar=${ogImage ? "есть" : "нет"}, постов=${posts.length}, из ленты=${feedPosts.length}`,
        };
      } catch {
        // таймаут или блок - пробуем следующую комбинацию
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return { exists: null, detail: "ни один хост не дал однозначного ответа" };
}

/**
 * Вето на user_not_found. Возвращает:
 * true - профиль точно существует, false - точно отсутствует (404), null - неизвестно.
 */
async function publicProfileExists(username: string): Promise<boolean | null> {
  const result = await fetchPublicProfile(username);
  return result.exists;
}

async function chooseAccount(env: Env, tried: string[]): Promise<Account | null> {
  const cutoff = new Date(Date.now() - 3_600_000).toISOString();
  await env.DB.prepare("UPDATE threads_accounts SET hourly_requests=0,hourly_reset=? WHERE hourly_reset<?").bind(iso(), cutoff).run();
  const marks = tried.map(() => "?").join(",");
  const query = `SELECT name,cookies,hourly_requests,hourly_reset FROM threads_accounts WHERE enabled=1 AND is_alive=1 AND hourly_requests<?${tried.length ? ` AND name NOT IN (${marks})` : ""} ORDER BY hourly_requests ASC,RANDOM() LIMIT 1`;
  return env.DB.prepare(query).bind(LIMITS.accountHourly, ...tried).first<Account>();
}

async function markSuccess(env: Env, name: string, posts = 0, updatedCookies?: string) {
  await logBrowser(env, "acct", `${name}|ok`);
  await env.DB.prepare("UPDATE threads_accounts SET is_alive=1,last_error=NULL,requests_count=requests_count+1,posts_sent=posts_sent+?,hourly_requests=hourly_requests+1,last_used=?,updated_at=?,cookies=COALESCE(?,cookies) WHERE name=?").bind(posts, iso(), iso(), updatedCookies || null, name).run();
}
async function markSessionExpired(env: Env, name: string) {
  await logBrowser(env, "acct", `${name}|dead`);
  await env.DB.prepare("UPDATE threads_accounts SET is_alive=0,last_error='Session expired',errors_count=errors_count+1,updated_at=? WHERE name=?").bind(iso(), name).run();
  // Умер последний живой аккаунт - сайт уходит на заглушку, админам сообщение в Telegram
  await syncMaintenance(env).catch(() => {});
}
async function markTransientError(env: Env, name: string, error: unknown) {
  // Занятость браузера Cloudflare - не вина аккаунта, ошибку ему не засчитываем
  if (error instanceof BrowserBusyError || isBrowserRateLimit(error)) return;
  await logBrowser(env, "acct", `${name}|err`);
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  await env.DB.prepare("UPDATE threads_accounts SET last_error=?,errors_count=errors_count+1,updated_at=? WHERE name=?").bind(message, iso(), name).run();
}

/**
 * Скриншоты постов [offset, offset+count). Раньше снимались ТОЛЬКО первые 5,
 * и в боте страницы «6–10», «11–15» в режиме скриншотов приходили пустыми.
 */
async function capturePosts(page: Page, posts: Post[], offset = 0, count = 5): Promise<Post[]> {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelectorAll('div[role="dialog"]').forEach(e => e.remove());
    document.querySelectorAll("nav,header").forEach((e: any) => e.style.display = "none");
  }).catch(() => {});
  const result: Post[] = posts.slice(0, offset);
  const targetBatch = posts.slice(offset, offset + count);
  for (const post of targetBatch) {
    try {
      const handle = await page.evaluateHandle(({ search, code }: { search: string; code: string }) => {
        let nodes = Array.from(document.querySelectorAll('article,div[role="article"]'));
        if (!nodes.length) nodes = Array.from(document.querySelectorAll('div[data-pressable-container="true"]'));
        // Сначала по ссылке на пост (надёжно), потом по началу текста. Пустой текст не ищем:
        // пустая строка совпадала с первым постом ленты.
        if (code) {
          const byCode = nodes.find(node => node.querySelector(`a[href*="/post/${code}"]`));
          if (byCode) return byCode;
        }
        if (!search.trim()) return null;
        return nodes.find(node => Array.from(node.querySelectorAll('span[dir="auto"],div[dir="auto"]')).some((b: any) => (b.innerText || "").trim().startsWith(search))) || null;
      }, { search: post.text.slice(0, 50), code: postCodeFromUrl(post.postUrl) || "" });
      const element = handle.asElement();
      if (element) {
        await element.scrollIntoViewIfNeeded().catch(() => {});
        const shot = await element.screenshot({ type: "png", timeout: 4000 }).catch(() => null);
        if (shot) {
          result.push({ ...post, image: new Uint8Array(shot) });
        } else {
          result.push(post);
        }
      } else {
        result.push(post);
      }
      await handle.dispose().catch(() => {});
    } catch {
      result.push(post);
    }
  }
  for (let i = result.length; i < posts.length; i++) {
    result.push(posts[i]);
  }
  return result;
}

async function collectProfileHeader(page: Page, fallbackUsername: string): Promise<ProfileMeta> {
  return await page.evaluate((uname) => {
    let displayName = uname;
    let bio = "";
    let avatar = "";
    let followers = "";
    let verified = false;

    // Avatar
    try {
      const imgs = document.querySelectorAll("header img, main img, img");
      for (let i = 0; i < imgs.length; i++) {
        const el = imgs[i] as HTMLImageElement;
        const alt = (el.getAttribute("alt") || "").toLowerCase();
        const src = el.currentSrc || el.src || "";
        if (src && !src.includes("data:") && (alt.includes("profile picture") || alt.includes("фото профиля") || alt.includes(uname.toLowerCase()) || el.closest('header, main header'))) {
          if (!src.includes("s150x150") && !src.includes("s50x50")) {
            avatar = src;
            break;
          }
        }
      }
    } catch (e) {}

    // Display Name
    try {
      const h1 = document.querySelector('header h1, h1, header h2');
      if (h1 && (h1 as HTMLElement).innerText.trim()) {
        displayName = (h1 as HTMLElement).innerText.trim();
      }
    } catch (e) {}

    // Bio
    try {
      const bioCandidate = document.querySelector('header span[dir="auto"], header div[dir="auto"]');
      if (bioCandidate) {
        bio = (bioCandidate as HTMLElement).innerText.trim();
      }
    } catch (e) {}

    // Followers
    try {
      const headers = document.querySelectorAll('header span, header div');
      for (let i = 0; i < headers.length; i++) {
        const t = ((headers[i] as HTMLElement).innerText || "").trim();
        if (/(\d+[\d.,]*\s*(тыс\.|млн|k|m|followers|подписчик|seguidore))/i.test(t)) {
          followers = t;
          break;
        }
      }
    } catch (e) {}

    // Verified badge
    try {
      const svgs = document.querySelectorAll('header svg');
      for (let i = 0; i < svgs.length; i++) {
        const label = (svgs[i].getAttribute("aria-label") || "").toLowerCase();
        if (label.includes("verified") || label.includes("подтверждено")) {
          verified = true;
          break;
        }
      }
    } catch (e) {}

    return {
      username: uname,
      displayName,
      bio,
      avatar,
      followers,
      verified,
    };
  }, fallbackUsername);
}

/** Сколько постов нужно из публичной страницы, чтобы не запускать браузер (pr105) */
export function httpFirstEnough(feedCount: number, amount: number, minPosts = HTTP_FIRST_MIN_POSTS): boolean {
  if (amount > 20) return false; // «Загрузить ещё»: публичная страница не листает ленту
  return feedCount >= Math.min(amount, minPosts);
}
/** Не меняет настройки бота, мониторинга или догрузки. */
export function webHttpFirstMinimum(value?: string): 1 | 5 | 10 {
  if(value==="1")return 1;
  return value === "5" ? 5 : 10;
}
export const HTTP_FIRST_MIN_POSTS = 10;

/** Выключатель: HTTP_FIRST = "0" в wrangler.toml - всегда через браузер, как до pr105 */
export function httpFirstEnabled(env: Pick<Env, "HTTP_FIRST">): boolean {
  return String(env.HTTP_FIRST ?? "1").trim() !== "0";
}

/**
 * Если публичная страница несколько раз подряд не дала ленту (Threads поменял разметку),
 * перестаём тратить на неё время посетителей на 30 минут. Счётчик - в памяти сервера.
 */
const httpFirstHealth = { fails: 0, pausedUntil: 0 };
export function _resetHttpFirstHealth(): void { httpFirstHealth.fails = 0; httpFirstHealth.pausedUntil = 0; }

export type HttpFirstObservation = {reason:"success"|"disabled"|"pagination"|"paused"|"exception"|"few_posts"|"unavailable"; count:number; pausedAfter?:boolean};
async function tryHttpFirst(env: Env, username: string, amount: number, minPosts = HTTP_FIRST_MIN_POSTS, observe?: (o:HttpFirstObservation)=>void): Promise<{ data: ProfileData | null; pub?: PublicProfileResult }> {
  if (!httpFirstEnabled(env)) { observe?.({reason:"disabled",count:0}); return {data:null}; }
  if (amount > 20) { observe?.({reason:"pagination",count:0}); return {data:null}; }
  if (!(env.WEB_BROWSER_ECONOMY === "1" && minPosts === 1) && Date.now() < httpFirstHealth.pausedUntil) { observe?.({reason:"paused",count:0}); return {data:null}; }
  const t0 = Date.now();
  let pub: PublicProfileResult;
  try {
    pub = await fetchPublicProfile(username, { fast: true });
  } catch {
    observe?.({reason:"exception",count:0});
    return { data: null };
  }
  const feed = pub.feedPosts || [];
  if (pub.exists === true && pub.profile && httpFirstEnough(feed.length, amount, minPosts)) {
    observe?.({reason:"success",count:feed.length});
    httpFirstHealth.fails = 0;
    await logSystem(env, "info", "scraper", `Успешно загружен профиль @${username}: ${Math.min(feed.length, amount)} постов без браузера (публичная страница, ${Date.now() - t0} мс)`);
    return { data: { profile: pub.profile, posts: feed.slice(0, Math.max(amount, 20)), source: "http" }, pub };
    // endReached не ставим (pr106): гостевая страница Threads отдаёт только первую порцию ленты и пишет
    // has_next_page=false даже у авторов с сотнями постов. Из-за этого пропадала «Загрузить ещё».
  }
  // Профиль существует, но постов мало (новый/пустой автор) - это не поломка, счётчик не трогаем
  let pausedAfter = false;
  if (pub.exists !== true || !pub.profile) {
    if (++httpFirstHealth.fails >= 3) { httpFirstHealth.pausedUntil = Date.now() + 30 * 60_000; httpFirstHealth.fails = 0; pausedAfter = true; }
  }
  observe?.({reason:pub.exists === true && pub.profile ? "few_posts" : "unavailable",count:feed.length,pausedAfter});
  await logSystem(env, "info", "scraper", `@${username}: без браузера не хватило данных (${pub.detail || "нет ответа"}), запускаем браузер`);
  // 404 не кешируем как httpCheck: окончательный вердикт «не найден» по-прежнему выносят аккаунты + полная проверка
  return { data: null, pub: pub.exists === true ? pub : undefined };
}

export function economyMoreTarget(have:number,requested:number){
  return Math.min(have+10,requested,COMMERCE_POLICY.freePosts);
}

export async function fetchProfileWithPosts(
  env: Env,
  username: string,
  amount = 20,
  opts: { manual?:boolean; freeWeb?:boolean; paginationBase?: Post[]; paginationHave?:number; browserOnly?: boolean; browserPurpose?: BrowserPurpose; webFirstScreen?: boolean; onHttpFirst?: (observation:HttpFirstObservation)=>void } = {}
): Promise<{ data: ProfileData | null; status: ThreadsStatus; account?: string; error?: string; moreLimit?:number; budgetReason?:"more" }> {
  const tried: string[] = [];
  const state = await newVerdictState(env);

  // СНАЧАЛА БЕЗ БРАУЗЕРА (pr105). Публичная страница профиля отдаёт ленту автора готовым JSON
  // примерно за секунду. Если постов достаточно - браузер (платные часы Browser Run) не запускаем,
  // а посетитель получает ответ быстрее. Иначе - обычный путь через аккаунты, как раньше.
  const freeMore=!!opts.freeWeb && opts.browserPurpose==="more";
  const base=opts.paginationBase||[];
  const have=Math.max(base.length,opts.paginationHave||0);
  // Public HTML contains only the head of the feed. A successful response is
  // useful only if it extends the actual list beyond the reader's offset.
  if(freeMore && have<COMMERCE_POLICY.freePosts && !opts.browserOnly && httpFirstEnabled(env)){
    const pub=await fetchPublicProfile(username,{fast:true}).catch(()=>null);
    if(pub?.exists && pub.profile){
      state.httpCheck=pub;
      const posts=(pub.feedPosts||[]).filter(p=>(!p.author||p.author.toLowerCase().replace(/^@/,"")===username)&&isProfileContent(p));
      if(mergePostLists(base,posts).length>have){
        return {status:"ok",account:"public-http",moreLimit:COMMERCE_POLICY.freePosts,
          data:{profile:pub.profile,posts,source:"http"}};
      }
    }
  }
  const httpFirst = opts.browserOnly || freeMore ? { data: null } as { data: null; pub?: PublicProfileResult } : await tryHttpFirst(env, username, amount, opts.webFirstScreen && amount === 20 ? webHttpFirstMinimum(env.WEB_HTTP_FIRST_MIN_POSTS) : HTTP_FIRST_MIN_POSTS, opts.onHttpFirst);
  if (httpFirst.data) {
    // Keep the entire free preview in cache, including cards beyond the first 20.
    if(opts.freeWeb && opts.webFirstScreen && httpFirst.pub?.feedPosts)
      httpFirst.data.posts=httpFirst.pub.feedPosts.slice(0,COMMERCE_POLICY.freePosts);
    return { data: httpFirst.data, status: "ok", account: "public-http" };
  }
  if (httpFirst.pub) state.httpCheck = httpFirst.pub;
  const mode=await browserMode(env,!!opts.freeWeb);
  if(mode==="blocked")return {data:null,status:"web_budget"};
  if(mode==="economy"){
    if(opts.webFirstScreen&&!opts.manual)return {data:null,status:"web_manual"};
    if(freeMore){
      amount=economyMoreTarget(have,amount);
      if(amount<=have || await economyMoreUsed(env,username))return {data:null,status:"web_budget",budgetReason:"more"};
    }else amount=Math.min(amount,10);
  }

  if(freeMore&&!env.BROWSER)return {data:null,status:"service_error"};
  while (true) {
    if(mode==="economy"&&tried.length)return {data:null,status:"service_error"};
    const account = await chooseAccount(env, tried);
    if (!account) {
      // Аккаунты закончились. Финальная консультация с независимым HTTP-источником.
      const outcome = verdictOnExhaustion(username, state, tried);
      await logSystem(
        env,
        outcome.status === "user_not_found" ? "warn" : "error",
        "scraper",
        `@${username}: аккаунты исчерпаны (проверено: ${tried.join(", ") || "нет доступных"}). ` +
        `Голосов за отсутствие: ${state.notFoundVotes.length}/${state.requiredVotes}, ` +
        `недостоверных: ${state.inconclusiveAccounts.length}. Предварительный итог: ${outcome.status}`
      );

      const pub = state.httpCheck ?? (state.httpCheck = await fetchPublicProfile(username));
      await logSystem(env, "info", "scraper", `@${username}: HTTP-фолбэк публичной страницы -> exists=${pub.exists === null ? "неизвестно" : pub.exists}${pub.detail ? `, ${pub.detail}` : ""}`);

      if (pub.exists === true && pub.profile) {
        // Профиль существует и данные получены без браузера. Возвращаем их,
        // а не ошибку: для пользователя это рабочий ответ.
        const posts = pub.posts || [];
        await logSystem(env, "info", "scraper", `@${username}: профиль собран через публичный HTTP-источник (${posts.length} постов) - браузерные аккаунты не понадобились`);
        return {
          data: { profile: pub.profile, posts, partial: true, source: "http" },
          status: "ok",
          account: "public-http",
        };
      }

      if (pub.exists === false) {
        await logSystem(env, "warn", "scraper", `@${username}: отсутствие профиля подтверждено независимым HTTP-запросом (404). Возвращаем user_not_found`);
        return { data: null, status: "user_not_found", account: outcome.account, error: outcome.error };
      }

      // HTTP тоже не дал ответа. Если браузерных голосов за отсутствие нет -
      // это временная проблема, отрицательный кеш писать нельзя.
      if (state.notFoundVotes.length === 0 && state.inconclusiveAccounts.length > 0) {
        const seen = state.details?.length ? `: ${state.details[0]}${state.details.length > 1 ? ` (и ещё ${state.details.length - 1} акк. - то же самое)` : ""}` : "";
        return {
          data: null,
          status: "service_error",
          account: state.inconclusiveAccounts.join(", "),
          error: `Аккаунты-скраперы не смогли достоверно проверить профиль${seen}`,
        };
      }
      return { data: null, status: outcome.status, account: outcome.account, error: outcome.error };
    }
    tried.push(account.name);
    let opened: Opened | undefined;
    try {
      await logSystem(env, "info", "scraper", `Запуск сбора @${username} через аккаунт [${account.name}]`);
      opened = await openBrowser(env, account, opts.browserPurpose || "profile",undefined,opts.freeWeb,mode==="economy"&&freeMore?username:undefined);

      const capturedVideos: string[] = [];
      opened.page.on("response", (resp) => {
        try {
          const u = resp.url();
          const ct = resp.headers()["content-type"] || "";
          if ((ct.startsWith("video/") || u.includes(".mp4")) && (u.includes("cdninstagram.com") || u.includes("fbcdn.net"))) {
            if (!capturedVideos.includes(u)) capturedVideos.push(u);
          }
        } catch {}
      });

      const feed = attachFeedCollector(opened.page, username);
      const checkInfo: { detail?: string } = {};
      const verdict = await checkProfile(opened.page, env, username, checkInfo);
      if (verdict === "inconclusive" && checkInfo.detail) (state.details ||= []).push(`[${account.name}] ${checkInfo.detail}`);
      const outcome = await resolveVerdict(env, account, username, verdict, state);
      if (outcome.action === "rotate") continue;
      if (outcome.action === "http_data") {
        return { data: outcome.data, status: "ok", account: "public-http" };
      }
      if (outcome.action === "return") {
        return { data: null, status: outcome.status, account: outcome.account, error: outcome.error };
      }

      const profile = await collectProfileHeader(opened.page, username);
      const posts = await collectPosts(opened.page, amount, username, feed, opts.paginationBase);
      const endReached = feed.hasNextPage === false && posts.length < amount;
      let vIdx = 0;
      for (const p of posts) {
        if (p.has_video && !p.videoUrl && vIdx < capturedVideos.length) {
          p.videoUrl = capturedVideos[vIdx++];
        }
      }
      let updated: string | null = null;
      try {
        const rawCookies = await opened.context.cookies();
        updated = keepSessionCookies(JSON.stringify(rawCookies));
      } catch {
        // Safe: never fail if browser or context closed right after scraping
      }
      await markSuccess(env, account.name, posts.length, updated || undefined);
      await logSystem(env, "info", "scraper", `Успешно загружен профиль @${username}: ${posts.length} постов через [${account.name}] (цель ${amount}; из сети ${feed.posts.length}, JSON-ответов ${feed.responses}, has_next_page=${feed.hasNextPage === null ? "нет данных" : feed.hasNextPage}; ${replaySummary(feed.template, feed.replay, feed.captureNote, feed.queriesSeen)})${feed.scrollDiag ? `. Не догрузилось - ${feed.scrollDiag}` : ""}`);
      return { data: { profile, posts, source: "browser", endReached }, status: "ok", account: account.name,
        ...(mode==="economy"&&freeMore?{moreLimit:amount}:{}) };
    } catch (error) {
      if(error instanceof MoreAlreadyUsed)return {data:null,status:"web_budget",budgetReason:"more"};
      if(error instanceof BudgetReached)return {data:null,status:"web_budget"};
      const errMsg = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      await logSystem(env, "error", "scraper", `Ошибка сбора @${username} (аккаунт: ${account.name}): ${errMsg}`);
      await markTransientError(env, account.name, error);
      if (error instanceof BrowserBusyError || isBrowserRateLimit(error)) return { data: null, status: "browser_busy", account: account.name };
      if (/target page|context or browser has been closed|browser has been closed|session closed|ws connection closed/i.test(errMsg) && tried.length < 2) {
        continue;
      }
      return { data: null, status: "service_error", account: account.name, error: errMsg };
    } finally {
      await closeBrowser(env, opened);
    }
  }
}

export async function fetchPosts(env: Env, username: string, mode: "text" | "img", amount = 20, captureFrom = 0): Promise<{ data: Post[] | null; status: ThreadsStatus; account?: string; error?: string }> {
  const tried: string[] = [];
  const state = await newVerdictState(env);
  while (true) {
    const account = await chooseAccount(env, tried);
    if (!account) {
      const outcome = verdictOnExhaustion(username, state, tried);
      return { data: null, status: outcome.status, account: outcome.account, error: outcome.error };
    }
    tried.push(account.name);
    let opened: Opened | undefined;
    try {
      opened = await openBrowser(env, account, "bot_posts");
      // pr92: как на сайте - посты и из DOM, и из JSON-ответов ленты (GraphQL + повтор запроса).
      // Раньше бот брал только видимые в DOM посты, и в Telegram их бывало 2-3 вместо 20.
      const feed = attachFeedCollector(opened.page, username);
      const verdict = await checkProfile(opened.page, env, username);
      const outcome = await resolveVerdict(env, account, username, verdict, state);
      if (outcome.action === "rotate") continue;
      if (outcome.action === "http_data") {
        return { data: outcome.data.posts, status: "ok", account: "public-http" };
      }
      if (outcome.action === "return") return { data: null, status: outcome.status, account: outcome.account, error: outcome.error };
      let data = await collectPosts(opened.page, amount, username, feed);
      if (!data.length) return { data: null, status: "no_posts", account: account.name };
      if (mode === "img") data = await capturePosts(opened.page, data, captureFrom, 5);
      let updated: string | null = null;
      try {
        const rawCookies = await opened.context.cookies();
        updated = keepSessionCookies(JSON.stringify(rawCookies));
      } catch {
        // Safe: never fail if browser or context closed right after scraping
      }
      await markSuccess(env, account.name, data.length, updated || undefined);
      return { data, status: "ok", account: account.name };
    } catch (error) {
      const errMsg = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      await markTransientError(env, account.name, error);
      if (error instanceof BrowserBusyError || isBrowserRateLimit(error)) return { data: null, status: "browser_busy", account: account.name };
      if (/target page|context or browser has been closed|browser has been closed|session closed|ws connection closed/i.test(errMsg) && tried.length < 2) {
        continue;
      }
      return { data: null, status: "service_error", account: account.name, error: errMsg };
    } finally {
      await closeBrowser(env, opened);
    }
  }
}

async function collectComments(page: Page, target = 20, mainCode?: string | null): Promise<Comment[]> {
  const result: Comment[] = [], seen = new Set<string>();
  let stall = 0;
  await sleep(1500);
  for (let attempt = 0; attempt < 8; attempt++) {
    const evaluated = await page.evaluate((mainCode: string) => {
      const out: any[] = [];
      const containers = document.querySelectorAll('div[data-pressable-container="true"]');
      const codeOf = (el: Element) => {
        const links = el.querySelectorAll('a[href*="/post/"]');
        for (let i = 0; i < links.length; i++) {
          const m = (links[i].getAttribute("href") || "").match(/\/post\/([A-Za-z0-9_-]+)/);
          if (m) return m[1];
        }
        return "";
      };
      // Сам пост (и цепочка над ним, если это ответ) - не комментарии.
      // Ищем контейнер с кодом поста и берём только то, что ниже него.
      let mainTop: number | null = null;
      if (mainCode) {
        for (let i = 0; i < containers.length; i++) {
          if (codeOf(containers[i]) === mainCode) {
            mainTop = (containers[i] as HTMLElement).getBoundingClientRect().top + window.scrollY;
            break;
          }
        }
      }
      for (let cIdx = 0; cIdx < containers.length; cIdx++) {
        const container = containers[cIdx];
        const top = (container as HTMLElement).getBoundingClientRect().top + window.scrollY;
        if (mainTop !== null && (top <= mainTop || codeOf(container) === mainCode)) continue;
        let author = "—";
        try {
          const link = container.querySelector('a[href^="/@"]');
          const match = (link?.getAttribute("href") || "").match(/\/@([A-Za-z0-9._]+)/);
          if (match) author = "@" + match[1].toLowerCase();
        } catch (e) {}

        let avatar = "";
        try {
          const imgs = container.querySelectorAll("img");
          for (let i = 0; i < imgs.length; i++) {
            const alt = (imgs[i].getAttribute("alt") || "").toLowerCase();
            const src = imgs[i].currentSrc || imgs[i].src || "";
            if (alt.includes("profile picture") || alt.includes("фото профиля") || src.includes("cdninstagram.com")) {
              avatar = src;
              break;
            }
          }
        } catch (e) {}

        let text = "";
        try {
          const spans = container.querySelectorAll('span[dir="auto"]');
          for (let sIdx = 0; sIdx < spans.length; sIdx++) {
            const span = spans[sIdx];
            const value = ((span as HTMLElement).innerText || span.textContent || "").trim();
            if (!value || value.toLowerCase() === author.replace("@", "") || /^(Follow|Подписаться|Translate|Перевести|Reply|Ответ|Ответить|Repost|Share|Send|Like|More|Verified|See translation|Показать перевод|Автор|Author|Ещё|Нравится|Поделиться|Top|Popular|Популярное)$/i.test(value) || /^[\d.,\s]+[KkMmКкМм]?$/.test(value) || /^\d+\s*(h|m|s|d|w|y|ч|м|с|д|н|г|мин|нед)\.?$/i.test(value)) continue;
            if (value.length > text.length) text = value;
          }
        } catch (e) {}

        // Любой язык (арабский, корейский, хинди...) и комментарии из одних эмодзи
        if (text && /[\p{L}\p{Extended_Pictographic}]/u.test(text)) {
          out.push({ author, text, avatar, top });
        }
      }
      out.sort((a, b) => a.top - b.top);
      // Без кода поста (старый путь) - первым идёт сам пост
      return mainTop === null ? out.slice(1) : out;
    }, mainCode || "") as unknown;
    if (!Array.isArray(evaluated)) throw new Error("Threads returned an invalid comments collection");
    let added = 0;
    for (const comment of evaluated as Comment[]) {
      if (!comment || typeof comment.text !== "string") continue;
      comment.text = cleanPostText(comment.text);
      const key = (comment.author + "|" + comment.text.slice(0, 120)).toLowerCase();
      if (!seen.has(key)) { seen.add(key); result.push(comment); added++; }
    }
    result.sort((a, b) => (a.top || 0) - (b.top || 0));
    if (result.length >= target) break;
    stall = added ? 0 : stall + 1;
    if (stall >= 2) break;
    await page.evaluate(() => window.scrollBy(0, 800));
    await sleep(1000);
  }
  return result.slice(0, target);
}

export async function fetchComments(env: Env, username: string, index: number, amount = 20, purpose: "comments" | "bot_comments" = "comments", freeWeb=false): Promise<{ data: Comment[] | null; status: ThreadsStatus; account?: string; error?: string }> {
  const tried: string[] = [];
  const state = await newVerdictState(env);
  while (true) {
    if(freeWeb&&tried.length)return {data:null,status:"service_error",error:"Повторная попытка не выполнялась"};
    const account = await chooseAccount(env, tried);
    if (!account) {
      const outcome = verdictOnExhaustion(username, state, tried);
      return { data: null, status: outcome.status, account: outcome.account, error: outcome.error };
    }
    tried.push(account.name);
    let opened: Opened | undefined;
    try {
      opened = await openBrowser(env, account, purpose,undefined,freeWeb);
      const verdict = await checkProfile(opened.page, env, username);
      const outcome = await resolveVerdict(env, account, username, verdict, state);
      // Комментарии доступны только через браузер: HTTP-фолбэк их не отдаёт,
      // поэтому просто пробуем следующий аккаунт.
      if (outcome.action === "rotate" || outcome.action === "http_data") continue;
      if (outcome.action === "return") return { data: null, status: outcome.status, account: outcome.account, error: outcome.error };
      const posts = await collectPosts(opened.page, index + 3, username);
      if (index >= posts.length) return { data: null, status: "post_not_found", account: account.name };
      const search = posts[index].text.slice(0, 50);
      // Ссылка поста уже есть в собранных данных. Поиск по тексту - только запасной вариант:
      // у постов без текста (фото/видео) пустая строка совпадала с ПЕРВЫМ постом ленты.
      const href = posts[index].postUrl || (!search.trim() ? null : await opened.page.evaluate((value: string) => {
        const nodes = Array.from(document.querySelectorAll('article,div[role="article"],div[data-pressable-container="true"]'));
        for (const post of nodes) {
          if (Array.from(post.querySelectorAll('span[dir="auto"],div[dir="auto"]')).some((b: any) => (b.innerText || "").trim().startsWith(value))) {
            return post.querySelector('a[href*="/post/"]')?.getAttribute("href") || null;
          }
        }
        return null;
      }, search));
      if (!href) return { data: null, status: "post_not_found", account: account.name };
      const hrefCode = postCodeFromUrl(href) || "";
      const rc = attachReplyCollector(opened.page, hrefCode, username);
      await opened.page.goto(href.startsWith("/") ? BASE(env) + href : href, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await opened.page.waitForSelector('div[data-pressable-container="true"]', { timeout: 15_000 }).catch(() => {});
      await sleep(2500);
      await opened.page.evaluate(() => window.scrollBy(0, 800));
      const data = hrefCode ? (await collectCommentsFull(opened.page, rc, amount, hrefCode)).data : await collectComments(opened.page, amount, null);
      let updated: string | null = null;
      try {
        const rawCookies = await opened.context.cookies();
        updated = keepSessionCookies(JSON.stringify(rawCookies));
      } catch {
        // Safe: never fail if browser or context closed right after scraping
      }
      await markSuccess(env, account.name, data.length, updated || undefined);
      return { data, status: "ok", account: account.name };
    } catch (error) {
      if(error instanceof BudgetReached)return {data:null,status:"web_budget"};
      const errMsg = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      await markTransientError(env, account.name, error);
      if (error instanceof BrowserBusyError || isBrowserRateLimit(error)) return { data: null, status: "browser_busy", account: account.name };
      if (/target page|context or browser has been closed|browser has been closed|session closed|ws connection closed/i.test(errMsg) && tried.length < 2) {
        continue;
      }
      return { data: null, status: "service_error", account: account.name, error: errMsg };
    } finally {
      await closeBrowser(env, opened);
    }
  }
}
/**
 * Комментарии по коду поста: сразу открываем https://www.threads.com/@user/post/CODE.
 * Не нужно заново собирать профиль и угадывать пост по номеру - раньше из-за этого
 * открывался не тот пост (закреплённые, репосты, посты без текста) и показывалось «Комментариев нет».
 */
export type CommentsDump = { code: string; username: string; account: string; expected: number; got: number; diag: string; pageText: string; samples: Array<{ src: string; score: number; text: string }> };
export function repliesUnavailable(text: string): boolean {
  if (/some additional replies (?:aren['’]t|are not) available[.]?\s+learn more\s+©/i.test(text)) return true;
  return /(?:^|\n)\s*(?:some (?:additional )?replies (?:aren['’]t|are not) available|некоторые (?:дополнительные )?ответы недоступны)[.!]?(?:\s*(?:learn more|подробнее))?\s*(?:$|\n)/im.test(text);
}

export type CommentsResult = {
  repliesUnavailable?: boolean;
  data: Comment[] | null;
  status: ThreadsStatus;
  account?: string;
  /** Счётчик ответов самого поста со страницы поста (pr101), если удалось прочитать */
  expected?: number;
  /** Счётчик прочитан на странице самого поста, а не взят из параметра запроса. */
  expectedConfirmed?: boolean;
  /** Ноль подтверждён счётчиком страницы и отсутствием маркеров ограниченного доступа. */
  confirmedZero?: boolean;
  error?: string;
  /** Собрано заметно меньше, чем показывает счётчик (pr86) */
  partial?: boolean;
  /** Сырые данные для разбора пустого/неполного результата (уходят админу файлом) */
  dump?: CommentsDump;
};

/**
 * expected - число ответов по счётчику поста (true = «есть, число неизвестно»).
 * Если собрано пусто или заметно меньше счётчика, пробуем второй аккаунт и отдаём лучший результат.
 */
export async function fetchCommentsByCode(env: Env, username: string, code: string, amount = 30, expected: number | boolean = 0, purpose: "comments" | "bot_comments" | "diagnostics" = "comments", strictAccess = false, freeWeb=false): Promise<CommentsResult> {
  const cleanUser = username.toLowerCase().replace(/^@/, "");
  const budget = purpose === "diagnostics" ? 0 : commentDeadlineMs(env.COMMENTS_DEADLINE_SECONDS);
  const deadline = budget ? Date.now() + budget : 0;
  const expectedList = typeof expected === "number" ? Math.max(0, Math.floor(expected) || 0) : expected ? 1 : 0;
  /** Уточняется по странице поста (pr101): счётчик самого поста, а не число из ленты */
  let expectedN = expectedList;
  const tried: string[] = [];
  let lastError = "";
  /** Пустой/неполный результат при ненулевом счётчике: диагностика предыдущих аккаунтов */
  const emptyDiags: string[] = [];
  /** Лучший (самый полный) из неполных результатов по аккаунтам */
  let best: { data: Comment[]; account: string; dump?: CommentsDump } | null = null;
  const finishBest = (extra = ""): CommentsResult => {
    const data = best?.data || [];
    return {
      data,
      status: "ok",
      account: best?.account || tried.join(", "),
      error: (emptyDiags.join(" || ") + extra) || undefined,
      partial: data.length > 0 && isFewComments(data.length, expectedN, amount),
      dump: best?.dump,
      expected: expectedN,
    };
  };
  while (true) {
    if(freeWeb&&tried.length)return {data:null,status:"service_error",error:"Повторная попытка не выполнялась"};
    let account: Account | null;
    try { account = await beforeCommentDeadline(chooseAccount(env, tried), deadline); }
    catch (e) { if (!(e instanceof CommentDeadlineError)) throw e; return best?.data.length ? {...finishBest(" || deadline"),partial:true} : {data:null,status:"service_error",error:"Время сбора истекло"}; }
    if (!account) {
      if (emptyDiags.length) return finishBest();
      return tried.length
        ? { data: null, status: "service_error", account: tried.join(", "), error: lastError || "Ни один аккаунт не открыл страницу поста" }
        : { data: null, status: "all_dead", error: "Нет живых аккаунтов-скраперов" };
    }
    tried.push(account.name);
    let opened: Opened | undefined;
    let observed: Comment[] = [];
    const abort = new AbortController();
    try {
      opened = await beforeCommentDeadline(openBrowser(env, account, purpose, abort.signal,freeWeb), deadline, () => abort.abort(), late => { void closeBrowser(env, late); });
      const phase: CommentPhase | undefined = env.BROWSER_LIFECYCLE_METRICS === "1" ? (opened.commentPhase = {accountAttempt: tried.length}) : undefined;
      let phaseStart = Date.now();
      const rc = attachReplyCollector(opened.page, code, cleanUser);
      const url = `${BASE(env)}/@${cleanUser}/post/${code}`;
      const resp = await beforeCommentDeadline(opened.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }), deadline);
      if (phase) phase.gotoMs = Date.now() - phaseStart;
      const http = resp?.status?.() || 0;
      if (http === 404) return { data: null, status: "post_not_found", account: account.name, error: "Threads ответил 404 на страницу поста" };
      phaseStart = Date.now();
      await beforeCommentDeadline(opened.page.waitForSelector('div[data-pressable-container="true"]', { timeout: 15_000 }).catch(() => {}), deadline);
      if (phase) phase.selectorMs = Date.now() - phaseStart;
      const snap = await beforeCommentDeadline(opened.page.evaluate(() => ({
        body: document.body ? document.body.innerText : "",
        title: document.title || "",
        n: document.querySelectorAll('div[data-pressable-container="true"]').length,
        loginLink: Boolean(document.querySelector('a[href*="/login"]')),
        authed: Boolean(document.querySelector(
          '[aria-label="Your profile"],[aria-label="Ваш профиль"],[aria-label="Notifications"],[aria-label="Уведомления"],' +
          '[aria-label="Create post"],[aria-label="Новый пост"],[aria-label="Search"],[aria-label="Поиск"],a[href="/settings"]'
        )),
      })), deadline) as { body: string; title: string; n: number; loginLink: boolean; authed: boolean };
      if (strictAccess && /post not available|post unavailable|пост недоступен|публикация недоступна/i.test(snap.body)) {
        return { data:null, status:"post_not_found", account:account.name, error:"Страница поста недоступна" };
      }
      if (strictAccess && /replies (are )?(turned off|limited|disabled)|can'?t reply|only (people|profiles) .{0,40} can reply|some replies (are )?hidden|ответы (отключены|ограничены|скрыты)|отвечать могут только/i.test(snap.body)) {
        return { data:null, status:"access_restricted", account:account.name, error:"Ответы ограничены автором" };
      }
      if (!snap.n) {
        if (privateProfileNotice(snap.body, false)) {
          return {data:null,status:"access_restricted",account:account.name,error:"Это закрытый профиль."};
        }
        if (isUserNotFoundPage(snap.title) || isUserNotFoundPage(snap.body)) {
          return { data: null, status: "post_not_found", account: account.name, error: "Страница поста недоступна (удалён или скрыт)" };
        }
        if (!snap.authed && (snap.loginLink || hasLoggedOutMarkers(snap.body))) {
          await markSessionExpired(env, account.name);
          lastError = `[${account.name}] сессия истекла`;
          if (phase) { phase.retryReason = "logout"; phase.willRetry = true; }
          await logSystem(env, "warn", "scraper", `Комментарии @${cleanUser}/${code}: ${lastError}, пробуем следующий аккаунт`);
          continue;
        }
        const snippet = (snap.body || "").replace(/\s+/g, " ").trim().slice(0, 160);
        lastError = `[${account.name}] страница поста пустая (title="${snap.title.slice(0, 60)}", body=${snap.body.length} симв.: "${snippet}")`;
        await markTransientError(env, account.name, new Error(lastError));
        await logSystem(env, "warn", "scraper", `Комментарии @${cleanUser}/${code}: ${lastError}`);
        if (phase) { phase.retryReason = "empty_page"; phase.willRetry = tried.length < (freeWeb ? 1 : 2); }
        if (tried.length >= (freeWeb ? 1 : 2)) return emptyDiags.length ? finishBest(` || ${lastError}`) : { data: null, status: "service_error", account: account.name, error: lastError };
        continue;
      }
      const waitReplies = (delay: number) => env.COMMENTS_WAIT_READY === "1"
        ? waitForCommentTarget(delay, () => ({count: rc.bestReplies.length, expected: rc.mainReplyCount}), amount, sleep)
        : sleep(delay);
      phaseStart = Date.now();
      await beforeCommentDeadline(waitReplies(2500), deadline);
      await beforeCommentDeadline(opened.page.evaluate(() => window.scrollBy(0, 800)).catch(() => {}), deadline);
      if (phase) phase.initialWaitMs = Date.now() - phaseStart;
      expectedN = expectedList;
      phaseStart = Date.now();
      let { data, diag, pageText, expected: realExpected } = await beforeCommentDeadline(collectCommentsFull(opened.page, rc, amount, code, expectedList), deadline);
      observed = data;
      if (phase) phase.collectMs = Date.now() - phaseStart;
      expectedN = realExpected;
      const short = () => (!data.length && expectedN > 0) || isFewComments(data.length, expectedN, amount);
      const hidden = () => repliesUnavailable(pageText) || repliesUnavailable(snap.body);
      if (short() && !hidden()) {
        // Ответы иногда догружаются позже самого поста или по мере прокрутки: ещё прокручиваем и ждём
        phaseStart = Date.now();
        const beforeCount = data.length;
        const attempts = data.length ? 3 : 1;
        for (let i = 0; i < attempts; i++) {
          await beforeCommentDeadline(opened.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {}), deadline);
          await beforeCommentDeadline(waitReplies(i ? 2000 : 3000), deadline);
          // Save visible replies before scrolling back can evict them from the virtual list.
          const visible = await beforeCommentDeadline(collectRepliesByTimeLinks(opened.page, code).catch(() => [] as Comment[]), deadline);
          data = mergeCommentSnapshots(data, visible, amount);
          observed = data;
          if (data.length >= Math.min(amount, expectedN)) break;
          await beforeCommentDeadline(opened.page.evaluate(() => window.scrollBy(0, -300)).catch(() => {}), deadline);
          await beforeCommentDeadline(waitReplies(1200), deadline);
          if (env.COMMENTS_WAIT_READY === "1" && rc.mainReplyCount !== null && rc.mainReplyCount > 0 && rc.bestReplies.length >= Math.min(rc.mainReplyCount, amount)) break;
        }
        if (phase) phase.retryWaitMs = Date.now() - phaseStart;
        phaseStart = Date.now();
        const again = await beforeCommentDeadline(collectCommentsFull(opened.page, rc, amount, code, expectedList), deadline);
        if (phase) phase.recollectMs = Date.now() - phaseStart;
        expectedN = again.expected;
        // DOM виртуализирован: снимки могут содержать разные ответы, даже если их размеры одинаковы.
        data = mergeCommentSnapshots(data, again.data, amount);
        observed = data;
        if (phase) phase.added = Math.max(0, data.length - beforeCount);
        diag = (again.diag || diag) + `; после объединения снимков ${data.length}`;
        pageText = again.pageText || pageText;
      }
      let updated: string | null = null;
      try {
        updated = keepSessionCookies(JSON.stringify(await beforeCommentDeadline(opened.context.cookies(), deadline)));
      } catch (e) { if (e instanceof CommentDeadlineError) throw e; }
      await beforeCommentDeadline(markSuccess(env, account.name, data.length, updated || undefined), deadline);
      await beforeCommentDeadline(logSystem(env, data.length ? "info" : "warn", "scraper", `Комментарии @${cleanUser}/${code}: ${data.length} шт. через [${account.name}]${diag ? `. Диагностика: ${diag}` : ""}`), deadline);
      if (short() && hidden()) {
        const visible = best && best.data.length > data.length ? best.data : data;
        return {status:"ok", account:account.name, data:visible, expected:expectedN,
          partial:visible.length>0, repliesUnavailable:true, error:"Threads сообщает, что часть ответов недоступна."};
      }
      if (short()) {
        if (phase) { phase.retryReason = "incomplete"; phase.willRetry = tried.length < (freeWeb ? 1 : 2); }
        if (diag) emptyDiags.push(`[${account.name}] ${diag}`);
        if (!best || data.length > best.data.length || (!best.dump && data.length === best.data.length)) {
          if (phase && best) phase.accountAdded = Math.max(0, mergeCommentSnapshots(best.data, data, amount).length - best.data.length);
          best = {
            data,
            account: account.name,
            dump: { code, username: cleanUser, account: account.name, expected: expectedN, got: data.length, diag, pageText, samples: rc.samples.slice() },
          };
        }
        // Аккаунт мог видеть пост урезанно (ограничения автора, «Post not available», мало ответов) - пробуем ещё один
        if (tried.length < (freeWeb ? 1 : 2)) continue;
        return finishBest();
      }
      if (phase && best) phase.accountAdded = Math.max(0, mergeCommentSnapshots(best.data, data, amount).length - best.data.length);
      const expectedConfirmed = rc.mainReplyCount !== null;
      const confirmedZero = expectedConfirmed && rc.mainReplyCount === 0 && data.length === 0 &&
        diag.includes("пост в DOM да") && !diag.includes("Post not available") && !diag.includes("ответы ограничены автором");
      return { data, status: "ok", account: account.name, expected: expectedN, expectedConfirmed, confirmedZero,
        error: emptyDiags.length ? emptyDiags.join(" || ") : diag ? `[${account.name}] ${diag}` : undefined };
    } catch (error) {
      if(error instanceof BudgetReached)return {data:null,status:"web_budget"};
      if (error instanceof CommentDeadlineError) {
        abort.abort();
        if (opened?.commentPhase) opened.commentPhase.retryReason = "timeout";
        // Не выдаём непросмотренный сетевой сырой снимок: сохраняем только уже завершённый сбор.
        const current = observed;
        const chosen = best && best.data.length > current.length ? best.data : current;
        return chosen.length ? {data:chosen,status:"ok",partial:true,expected:expectedN,error:"Время сбора истекло; показан частичный результат"}
          : {data:null,status:"service_error",error:"Время сбора истекло"};
      }
      const errMsg = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      await markTransientError(env, account.name, error);
      // Первый аккаунт честно открыл пост и собрал 0 - сбой повторной попытки не превращаем в ошибку
      if (emptyDiags.length) return finishBest(` || [${account.name}] повтор не удался: ${errMsg.slice(0, 120)}`);
      if (error instanceof BrowserBusyError || isBrowserRateLimit(error)) return { data: null, status: "browser_busy", account: account.name, error: errMsg };
      lastError = `[${account.name}] ${errMsg}`;
      if (/target page|context or browser has been closed|browser has been closed|session closed|ws connection closed|timeout/i.test(errMsg) && tried.length < (freeWeb ? 1 : 2)) {
        if (opened?.commentPhase) { opened.commentPhase.retryReason = /timeout/i.test(errMsg) ? "timeout" : "other"; opened.commentPhase.willRetry = true; }
        continue;
      }
      return { data: null, status: "service_error", account: account.name, error: errMsg };
    } finally {
      if (deadline) await beforeCommentDeadline(closeBrowser(env, opened), Date.now()+2000).catch(() => {});
      else await closeBrowser(env, opened);
    }
  }
}

/** Сброс всех аккаунтов в alive=1 */
export async function resetAccountStatuses(env: Env) {
  const result = await env.DB.prepare("UPDATE threads_accounts SET is_alive=1,last_error=NULL,updated_at=? WHERE enabled=1").bind(iso()).run();
  const count = Number(result.meta.changes || 0);
  await logSystem(env, "info", "admin", `Сброшены статусы всех аккаунтов в Alive. Обновлено аккаунтов: ${count}`);
  return count;
}

/** Проверка одного аккаунта */
export async function probeAccount(env: Env, name: string): Promise<{ name: string; ok: boolean; message: string }> {
  const account = await env.DB.prepare("SELECT name,cookies,hourly_requests,hourly_reset FROM threads_accounts WHERE name=? AND enabled=1").bind(name).first<Account>();
  if (!account) {
    await logSystem(env, "warn", "probe", `Тест [${name}]: аккаунт отключен или отсутствует в базе`);
    return { name, ok: false, message: "Аккаунт отключен или отсутствует в базе" };
  }
  let opened: Opened | undefined;
  try {
    await logSystem(env, "info", "probe", `Запуск теста сессии для [${name}] в браузере Threads...`);
    opened = await openBrowser(env, account, "account_check");

    // Тестируем на эталонном публичном профиле, который гарантированно существует.
    // Используем ту же логику вердиктов, что и боевой скрапер, чтобы тест не расходился с реальностью.
    const verdict = await checkProfile(opened.page, env, PROBE_USERNAME);

    if (verdict === "session_expired") {
      await markSessionExpired(env, name);
      await logSystem(env, "error", "probe", `Тест [${name}] провален: сессия истекла (требуется вход в аккаунт)`);
      return { name, ok: false, message: "Сессия истекла в Threads (требуется вход в аккаунт)" };
    }

    if (verdict === "inconclusive") {
      // Эталонный профиль не открылся, но и явных признаков мертвой сессии нет.
      // Не помечаем аккаунт живым - иначе тест будет врать, как раньше.
      await markTransientError(env, name, new Error("Probe: эталонный профиль не открылся"));
      await logSystem(env, "warn", "probe", `Тест [${name}] не дал однозначного результата: страница @${PROBE_USERNAME} не открылась (таймаут или пустой DOM)`);
      return { name, ok: false, message: `Не удалось открыть эталонный профиль @${PROBE_USERNAME} (таймаут или пустая страница)` };
    }

    if (verdict === "user_not_found") {
      // @zuck существует всегда и публично. Если аккаунт его "не видит" и Threads уводит
      // сессию на ленту, это значит ровно одно: аккаунт разлогинен. Формулировка
      // "профиль не найден" здесь сбивала с толку, потому что профиль найден прекрасно.
      await markSessionExpired(env, name);
      await logSystem(env, "error", "probe", `Тест [${name}] провален: Threads не показал эталонный профиль @${PROBE_USERNAME} и увёл на ленту. Значит аккаунт разлогинен, сессию нужно пересоздать вручную`);
      return { name, ok: false, message: "Аккаунт разлогинен в Threads. Нужен свежий экспорт cookies, автопродление не поможет" };
    }
    let updated: string | null = null;
    try {
      const rawCookies = await opened.context.cookies();
      updated = keepSessionCookies(JSON.stringify(rawCookies));
    } catch {}
    if (updated) {
      await env.DB.prepare("UPDATE threads_accounts SET is_alive=1,last_error=NULL,cookies=?,updated_at=? WHERE name=?").bind(updated, iso(), name).run();
    } else {
      await env.DB.prepare("UPDATE threads_accounts SET is_alive=1,last_error=NULL,updated_at=? WHERE name=?").bind(iso(), name).run();
    }
    await logSystem(env, "info", "probe", `Тест [${name}] успешен: сессия действительна и активна`);
    return { name, ok: true, message: "Сессия валидна и активна" };
  } catch (error) {
    const errMsg = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    await logSystem(env, "error", "probe", `Тест [${name}] ошибка: ${errMsg}`);
    await markTransientError(env, name, error);
    return { name, ok: false, message: error instanceof BrowserBusyError ? "Browser Run занят, повторите позже" : errMsg };
  } finally {
    await closeBrowser(env, opened);
  }
}

/** Автообновление cookies: открывает Threads, триггерит продление сессии в Meta и сохраняет свежие cookies в D1 */
export async function refreshAccountCookies(
  env: Env,
  name: string
): Promise<{ name: string; ok: boolean; message: string; expiry?: string; cookieCount?: number }> {
  const account = await env.DB.prepare(
    "SELECT name,cookies,hourly_requests,hourly_reset FROM threads_accounts WHERE name=? AND enabled=1"
  ).bind(name).first<Account>();
  if (!account) return { name, ok: false, message: "Аккаунт не найден или отключен" };

  let opened: Opened | undefined;
  try {
    opened = await openBrowser(env, account, "keepalive");

    // Проверяем сессию тем же структурным способом, что и боевой скрапер.
    // Раньше здесь был только isLoginUrl(page.url()) после захода на главную, но
    // Threads НЕ редиректит гостя с главной на /login - он просто показывает ленту.
    // Из-за этого Keep-Alive рапортовал об успехе на полностью мёртвой сессии.
    const verdict = await checkProfile(opened.page, env, PROBE_USERNAME);

    if (verdict === "session_expired") {
      await markSessionExpired(env, name);
      await logSystem(env, "warn", "keepalive", `Keep-Alive [${name}]: сессия мертва, требуется свежий логин`);
      return { name, ok: false, message: "Сессия уже истекла в Threads, требуется свежий логин" };
    }

    if (verdict === "inconclusive" || verdict === "user_not_found") {
      // Эталонный профиль не открылся. Продлевать нечего, но и утверждать,
      // что сессия мертва, оснований нет - помечаем как временную ошибку.
      await markTransientError(env, name, new Error(`Keep-Alive: эталонный профиль недоступен (${verdict})`));
      await logSystem(env, "warn", "keepalive", `Keep-Alive [${name}]: не удалось открыть эталонный профиль @${PROBE_USERNAME} (${verdict}) - сессия не продлена`);
      return { name, ok: false, message: `Не удалось открыть эталонный профиль @${PROBE_USERNAME}, сессия не продлена` };
    }

    await opened.page.evaluate(() => window.scrollBy(0, 600)).catch(() => {});
    await sleep(1000);

    let rawCookies: any[] = [];
    try {
      rawCookies = await opened.context.cookies();
    } catch {}
    const updated = keepSessionCookies(JSON.stringify(rawCookies));
    if (!updated) {
      await markSessionExpired(env, name);
      return { name, ok: false, message: "Не удалось сохранить сессионные cookies" };
    }

    await env.DB.prepare(
      "UPDATE threads_accounts SET is_alive=1,last_error=NULL,cookies=?,updated_at=? WHERE name=?"
    ).bind(updated, iso(), name).run();

    const diagnosis = diagnoseAccountCookies(name, true, updated);
    return {
      name,
      ok: true,
      message: "Сессия проверена и активна в Meta, куки синхронизированы в D1",
      cookieCount: diagnosis.cookieCount,
      expiry: diagnosis.expiresAt ? new Date(diagnosis.expiresAt).toLocaleDateString("ru-RU") : undefined,
    };
  } catch (error) {
    await markTransientError(env, name, error);
    return {
      name,
      ok: false,
      message: error instanceof BrowserBusyError ? "Browser Run занят, повторите позже" : (error instanceof Error ? error.message : String(error)).slice(0, 200),
    };
  } finally {
    await closeBrowser(env, opened);
  }
}
