import {collectBehavior} from "./behavior";
import {invoiceQrScript} from "./invoiceQrAsset";
import {browserMode,budgetResponse,moscowDay} from "./browserBudget";
import {markStoreAuthorRestricted, clearStoreAuthorRestriction} from "./storeRestrictions";
import {starUpdate} from "./storeStars";
import {account, storeApi, rights, limitedComments, offers, json as storeJson} from "./store";
import { adFree, readExtras, linkedSubscription } from "./storeReading";
import { COMMERCE_POLICY, profileFetchTarget } from "./commerceCatalog";
import {runStore, cleanStore} from "./storeWatch";
import {isolateStoreRequest} from "./cache";
import { makeRequestMetric, writeRequestMetric, markJoined, markHttpFirst, markCommentRepeat } from "./experimentMetrics";
import { classifyCommentCache, commentCacheUsable, commentCacheBody, commentCacheTtl, commentRefreshScope, commentToken, type CommentCacheEntry } from "./commentCache";
import { RequestFlights, CommentFlights, commentFlightKey } from "./commentFlights";
import { diagDue, lastCronAt, parseHistory, runDiagnostics, sendDiagToAdmins } from "./diagnostics";
import { isPostCode } from "./postCode";
import { handleAdminRoute, verifyAdmin } from "./admin";
import { handleStatsRoute } from "./statsPage";
import { FAVICON_SVG, FAVICON_ICO_BASE64, FAVICON_DATA_URL } from "./assets";
import { matchEdgeCache, putEdgeCache } from "./cache";
import { Bot } from "./bot";
import { adminIds, type Env } from "./config";
import { Database, STALE_PROFILE_MS } from "./db";
import { diagnoseAccountCookies } from "./cookies";
import { isChatUnavailable, Telegram, type TelegramUpdate } from "./telegram";
import { indexNowKeyFileResponse, notifyAfterDeploy, notifyProfileUpdated } from "./indexnow";
import { fetchPublicProfile, fetchComments, fetchCommentsByCode, type CommentsDump, fetchProfileWithPosts, logSystem, probeAccount, refreshAccountCookies, sleep, type ProfileData, type Comment } from "./threads";

/** Сколько аккаунтов прогревать за один запуск cron, чтобы не выбирать лимит Browser Rendering. */
const KEEPALIVE_BATCH = 3;
import { verifyAuthToken } from "./auth";
import { metrikaId, withMetrika } from "./metrika";
import { canonicalHostRedirect } from "./canonicalHost";
import { rtbEnabled } from "./rtb";
import { getMaintenance, isMaintenanceGated, maintenanceApiResponse, renderMaintenancePage, syncMaintenance } from "./maintenance";
import { detectBotType, mergePostLists } from "./profile";
import { bulkTraffic, visitorId, classifyTraffic, trackJsBeacon, trackRequest, trackScrape, trackUsage, trackUsageVisit, type PageKind, type TrafficClass } from "./analytics";
import {
  detectLanguage,
  esc,
  handleImageProxy,
  POPULAR_CREATORS,
  renderHomePage,
  renderNotFoundPage,
  renderPrivacyPage,
  renderProfilePage,
  renderRobotsTxt,
  renderSitemap,
  renderTermsPage,
  renderFallbackScript,
  renderDonatePage,
  renderDonateCardStubPage,
  renderDonateResultPage,
  renderAdsPayPage,
  renderAdsPayResultPage,
} from "./web";
import { createRollyPayment, createRollyPaymentEur, makeOrderId, rollypayConfigured } from "./rollypay";
import { handleRollyWebhook } from "./rollypayWebhook";
import { adsterraEnabled } from "./adsterra";
import { aadsEnabled } from "./aads";
import { ADS_PATH, adsErrorText, cleanAdsField, parseAdsAmount, parseAdsCur } from "./adsPay";
import { DEFAULT_DONATION, botDonateLink, donationByRub, planByDays } from "./plans";

/** Сравнение секретов без утечки по времени. */
function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
import { createJhpayPayment } from "./payment";

/**
 * Быстрые апдейты обрабатываются прямо в fetch() (через ctx.waitUntil, чтобы Telegram
 * получил 200 моментально). Всё, что требует браузера (посты/скрины/комментарии),
 * уходит в Queue — там строгая последовательность (max_concurrency=1),
 * чтобы аккаунты не пересекались.
 */
function fromIdOf(update: TelegramUpdate): number {
  return Number(update.message?.from?.id || update.callback_query?.from?.id || 0);
}

function needsBrowser(update: TelegramUpdate): boolean {
  // Только реплай на сообщение бота = запрос комментариев (нужен браузер).
  if (update.message?.reply_to_message?.from?.is_bot) return true;

  // Кнопки: text:/img: (посты) и cmt: (комментарии) — браузерная работа.
  // adm:probe:<name> тоже вызывает браузер для проверки одного аккаунта.
  const data = update.callback_query?.data || "";
  if (!data) return false;
  if (data.startsWith("text:") || data.startsWith("img:")) return true;
  if (data.startsWith("cmt:")) return true;
  if (data.startsWith("adm:probe:")) return true;
  return false;
}

function chatIdOf(update: TelegramUpdate): number | undefined {
  return update.callback_query?.message?.chat.id ?? update.message?.chat.id;
}

const ipScraperLimits = new Map<string, { count: number; resetAt: number }>();
/** Сколько живёт межсерверная блокировка загрузки профиля (дольше самой долгой загрузки) */
const SCRAPE_LOCK_TTL_MS = 90_000;

/**
 * Ждём, пока другой сервер положит профиль в D1-кеш. Выходим раньше, если блокировка снята без результата
 * (у другого сервера загрузка не удалась) - тогда вызывающий качает сам.
 */
async function waitForSharedProfile(db: Database, username: string, lockScope: string, maxMs = 60_000): Promise<any | null> {
  const started = Date.now();
  while (Date.now() - started < maxMs) {
    await sleep(1500);
    const cached = await db.cache<any>(username, "web_profile").catch(() => null);
    if (cached) return cached;
    const lock = await db.state(lockScope, "scrape_lock").catch(() => null);
    if (!lock) {
      // Блокировка снимается, когда загрузка закончилась, а в кеш результат пишется чуть позже
      for (let i = 0; i < 3; i++) {
        await sleep(1000);
        const late = await db.cache<any>(username, "web_profile").catch(() => null);
        if (late) return late;
      }
      return null;
    }
  }
  return null;
}

// Изолят Worker: не глобальная блокировка, не кеш и не общий пул между сайтами.
const commentsFlights = new WeakMap<object, CommentFlights<Awaited<ReturnType<typeof fetchCommentsByCode>>>>();
function commentsFlightsFor(env: Env) {
  let flights = commentsFlights.get(env.DB);
  if (!flights) { flights = new CommentFlights(); commentsFlights.set(env.DB, flights); }
  return flights;
}
const inFlightProfileFetches = new RequestFlights<Awaited<ReturnType<typeof fetchProfileWithPosts>>>();

function isValidThreadsUsername(u: string): boolean {
  if (!u || u.length < 1 || u.length > 30) return false;
  if (!/^[A-Za-z0-9._]+$/.test(u)) return false;
  if (u.includes("..") || u.startsWith(".") || u.endsWith(".")) return false;
  if (/\.(php|html|xml|txt|json|env|asp|aspx|jsp|js|css)$/i.test(u)) return false;
  return true;
}

function checkScraperRateLimit(ip: string, limit = 20, windowMs = 300_000): { allowed: boolean; remaining: number; retryAfter: number } {
  const now = Date.now();
  if (ipScraperLimits.size > 2000) {
    for (const [k, v] of ipScraperLimits.entries()) {
      if (now > v.resetAt) ipScraperLimits.delete(k);
    }
  }
  const entry = ipScraperLimits.get(ip);
  if (!entry || now > entry.resetAt) {
    ipScraperLimits.set(ip, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limit - 1, retryAfter: 0 };
  }
  if (entry.count >= limit) {
    const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
    return { allowed: false, remaining: 0, retryAfter };
  }
  entry.count++;
  return { allowed: true, remaining: limit - entry.count, retryAfter: 0 };
}

/**
 * Пользователь заблокировал бота / удалил аккаунт: не алертим админам (раньше одна такая ошибка давала
 * до 5 одинаковых ALERT из-за повторов очереди) - только записываем событие для статистики.
 */
async function handleChatUnavailable(env: Env, update: TelegramUpdate | null, error: unknown): Promise<boolean> {
  if (!isChatUnavailable(error)) return false;
  const uid = update ? chatIdOf(update) : null;
  console.warn("chat unavailable", uid, String(error));
  if (uid && env.DB) {
    const reason = /blocked/i.test(String(error)) ? "blocked" : /deactivated/i.test(String(error)) ? "deactivated" : "unavailable";
    await new Database(env).logEvent(uid, "bot_blocked", reason).catch(() => {});
  }
  return true;
}

async function notifyError(env: Env, error: unknown) {
  if (isChatUnavailable(error)) { console.warn(String(error)); return; }
  console.error(error);
  const telegram = new Telegram(env.TELEGRAM_TOKEN);
  const value = `🚨 <b>ALERT</b>\n\nBot error: ${String(error).slice(0, 500)}`;
  await Promise.all(
    adminIds(env).map(id => telegram.sendMessage(id, value).catch(() => {})),
  );
}

const SEARCH_ENGINES_NO_LIMIT = new Set(["Googlebot", "YandexBot", "Bingbot", "DuckDuckBot", "Baiduspider"]);
const MORE_POSTS_STEP = 20;
const MORE_POSTS_MAX = 100;

/** Сохранённая копия профиля для страницы: помечена stale, чтобы клиент обновил её в фоне. */
async function staleProfile(db: Database, username: string): Promise<ProfileData | null> {
  try {
    const hit = await db.cacheStale<any>(username, "web_profile", STALE_PROFILE_MS);
    if (!hit) return null;
    const d = hit.data;
    if (!d || (!d.profile && !(Array.isArray(d.posts) && d.posts.length))) return null;
    if (Array.isArray(d.posts)) d.posts = d.posts.filter((p: any) => !p?.author || String(p.author).toLowerCase().replace(/^@/,"") === username);
    return { ...d, stale: true, staleAt: hit.cachedAt } as ProfileData;
  } catch {
    return null;
  }
}

const cacheOnlyMiss=()=>Response.json({ok:false,status:"cache_miss"},{status:503,headers:{"cache-control":"no-store","retry-after":"900"}});

async function freeWebRequest(request:Request,env:Env,privileged:boolean,author:string,comments=false) {
  if(privileged||env.WEB_BROWSER_ECONOMY!=="1")return false;
  const owner=env.STORE_ENABLED==="1"?await account(request,env.DB):null;
  if(!owner)return true;
  const paid=await env.DB.prepare(`SELECT 1 FROM store_active WHERE owner_id=? AND
    (product IN ('day','premium') OR (?=0 AND product='history' AND (author_id IS NULL OR author_id=?))) LIMIT 1`)
    .bind(owner,comments?1:0,author).first();
  return !paid && !(await linkedSubscription(env.DB,owner));
}

// Separate cache page keeps a confirmed private profile out of public snapshots.
async function rememberPrivate(db:Database,username:string){
  await db.deleteCache(username,"web_profile");
  await db.setCache(username,"web_profile",{private:true},-1);
}
const privateResponse=()=>Response.json({ok:false,status:"access_restricted",error:"Это закрытый профиль."},{status:403,headers:{"cache-control":"no-store"}});

const limitedProfiles=new WeakMap<Request,number>();
async function handleFetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const reqStart = Date.now();
    const url = new URL(request.url);
    const lowerPath = url.pathname.toLowerCase();

    // ==========================================
    // ВЕРИФИКАЦИЯ МЕРЧАНТА / КАССЫ / MITGO (ФАЙЛОВАЯ)
    // ==========================================
    if (
      lowerPath === "/7d97667a3e056acab9aaf653807b4a03" ||
      lowerPath === "/7d97667a3e056acab9aaf653807b4a03.txt" ||
      lowerPath === "/7d97667a3e056acab9aaf653807b4a03.html"
    ) {
      return new Response("7d97667a3e056acab9aaf653807b4a03", {
        status: 200,
        headers: { "content-type": "text/plain; charset=UTF-8" },
      });
    }

    if (
      lowerPath === "/29cab922-c980-4a1e-befe-778cda341cad" ||
      lowerPath === "/29cab922-c980-4a1e-befe-778cda341cad.txt" ||
      lowerPath === "/29cab922-c980-4a1e-befe-778cda341cad.html"
    ) {
      return new Response("29cab922-c980-4a1e-befe-778cda341cad", {
        status: 200,
        headers: { "content-type": "text/plain; charset=UTF-8" },
      });
    }

    // ==========================================
    // ВЕРИФИКАЦИЯ OCTOCLICK (ФАЙЛОВАЯ)
    // Ссылка проверки у OctoClick с двойным слэшем: https://threadsviewer.online//606e...html,
    // поэтому сравниваем путь без ведущих слэшей.
    // ==========================================
    const bareLowerPath = lowerPath.replace(/^\/+/, "");
    if (
      bareLowerPath === "606e95d69781b66aad762b85526bb4eb.html" ||
      bareLowerPath === "606e95d69781b66aad762b85526bb4eb.txt" ||
      bareLowerPath === "606e95d69781b66aad762b85526bb4eb"
    ) {
      return new Response("606e95d69781b66aad762b85526bb4eb", {
        status: 200,
        headers: { "content-type": "text/html; charset=UTF-8", "cache-control": "no-store" },
      });
    }

    // ==========================================
    // FALLBACK-СКРИПТ РЕКЛАМНОЙ СЕТИ
    // Сеть подгружает его, когда ей нечего показать. Отдаём безобидную заглушку.
    // Стоит в самом начале: до аналитики, антибот-фильтра и профильных роутов.
    // ==========================================
    if (lowerPath === "/assets/invoice-qr-v1.js") {
      return new Response(invoiceQrScript,{headers:{
        "Content-Type":"application/javascript; charset=utf-8",
        "X-Content-Type-Options":"nosniff",
        "Cache-Control":"public, max-age=31536000, immutable"
      }});
    }
    if (lowerPath === "/fallback.js") {
      return renderFallbackScript(request);
    }

    // ==========================================
    // ПЛАТЕЖНЫЕ ОПОВЕЩЕНИЯ (Kassa / Webhook / result.php)
    // ==========================================
    // Касса RollyPay (карта/СБП): подписанный вебхук о смене статуса платежа
    if (lowerPath === "/api/payment/rollypay" || lowerPath === "/webhooks/rollypay") {
      return handleRollyWebhook(request, env);
    }

    if (lowerPath === "/result.php" || lowerPath === "/api/payment/callback") {
      try {
        const clientIp = request.headers.get("cf-connecting-ip") || "";
        const params: Record<string, any> = {};
        for (const [k, v] of url.searchParams.entries()) {
          params[k.toLowerCase()] = v;
        }

        if (request.method === "POST") {
          const contentType = request.headers.get("content-type") || "";
          if (contentType.includes("application/json")) {
            const json = await request.json<Record<string, any>>().catch(() => ({}));
            if (json && typeof json === "object") {
              for (const [k, v] of Object.entries(json)) {
                params[k.toLowerCase()] = v;
              }
            }
          } else if (
            contentType.includes("application/x-www-form-urlencoded") ||
            contentType.includes("multipart/form-data")
          ) {
            const formData = await request.formData().catch(() => null);
            if (formData) {
              for (const [k, v] of formData.entries()) {
                params[k.toLowerCase()] = typeof v === "string" ? v : v.name;
              }
            }
          } else {
            const text = await request.text().catch(() => "");
            if (text) {
              try {
                const json = JSON.parse(text) as Record<string, any>;
                if (json && typeof json === "object") {
                  for (const [k, v] of Object.entries(json)) {
                    params[k.toLowerCase()] = v;
                  }
                }
              } catch {
                const searchParams = new URLSearchParams(text);
                for (const [k, v] of searchParams.entries()) {
                  params[k.toLowerCase()] = v;
                }
              }
            }
          }
        }

        console.log("[Payment Webhook]", request.method);

        // Если передан идентификатор пользователя (uid) через data или order_id
        const rawData = String(params.data || params.custom || "");
        const rawOrder = String(params.order_id || params.orderid || "");
        const amount = Number(params.amount || params.in_amount || 0);

        let uid = 0;
        let days = 30;

        try {
          const cleanJson = rawData.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
          const parsed = JSON.parse(cleanJson);
          if (parsed && typeof parsed === "object") {
            if (parsed.uid) uid = parseInt(parsed.uid, 10);
            if (parsed.days) days = parseInt(parsed.days, 10);
          }
        } catch {
          // Fallback parsing below
        }

        if (!uid) {
          const uidMatch = rawData.match(/["']?uid["']?[:_]?(\d+)/i) || rawOrder.match(/^(\d+)(?:_(\d+))?$/);
          if (uidMatch) {
            uid = parseInt(uidMatch[1], 10);
            if (uidMatch[2]) days = parseInt(uidMatch[2], 10);
          }
        }

        // Активация ТОЛЬКО для подлинного уведомления: секрет из PAYMENT_WEBHOOK_SECRET должен прийти
        // в ссылке колбэка (?key=...) или в заголовке X-Webhook-Secret. Без секрета вебхук ничего не активирует
        // (раньше любой мог прислать uid/days и получить подписку бесплатно).
        const webhookSecret = String((env as any).PAYMENT_WEBHOOK_SECRET || "");
        const providedSecret = url.searchParams.get("key") || request.headers.get("x-webhook-secret") || "";
        const authentic = webhookSecret.length >= 16 && timingSafeEqualStr(providedSecret, webhookSecret);
        const plan = planByDays(days);
        const currency = String(params.currency || "RUB").toUpperCase();
        const amountOk = plan ? (currency === "USD" ? amount >= plan.usd : amount >= plan.rub) : false;
        const status = String(params.status || "").toUpperCase();
        const statusOk = !status || status === "PAID" || status === "SUCCESS" || status === "SUCCEEDED";

        if (!authentic) {
          console.warn(`[Payment Webhook] REJECTED: no/invalid secret (uid=${uid}, days=${days}, amount=${amount})`);
        } else if (uid > 0 && plan && amountOk && statusOk && env.DB && typeof env.DB.prepare === "function") {
          const db = new Database(env);
          const orderKey = `order:${rawOrder || params.id || ""}`;
          if (rawOrder && (await db.state(orderKey, "paid_order").catch(() => null))) {
            console.log(`[Payment Webhook] Duplicate order ${rawOrder} ignored`);
            return new Response("OK", { status: 200, headers: { "content-type": "text/plain; charset=UTF-8" } });
          }
          if (rawOrder) await db.setState(orderKey, "paid_order", String(uid)).catch(() => {});
          await db.activate(uid, "kassa", amount, plan.days);
          console.log(`[Payment Webhook] Activated subscription for user ${uid}, days: ${plan.days}, amount: ${amount}`);
          if (env.TELEGRAM_TOKEN) {
            try {
              const tg = new Telegram(env.TELEGRAM_TOKEN);
              await tg.sendMessage(uid, `🎉 <b>Оплата успешно получена!</b>\n\nПодписка активирована на ${plan.days} дн. Сайт без рекламы: команда /web`);
            } catch (e) {
              console.error("[Payment Webhook] Failed to notify user:", e);
            }
          }
        } else {
          console.warn(`[Payment Webhook] Not activated: uid=${uid}, days=${days}, amount=${amount} ${currency}, status=${status}`);
        }

        return new Response("OK", {
          status: 200,
          headers: { "content-type": "text/plain; charset=UTF-8" },
        });
      } catch (err) {
        console.error("[Payment Webhook] Error processing result.php:", err);
        return new Response("OK", { status: 200, headers: { "content-type": "text/plain; charset=UTF-8" } });
      }
    }

    // ==========================================
    // ФИЛЬТРАЦИЯ БОТ-СКАНЕРОВ (WordPress, PHP, .env и т.д.)
    // ==========================================
    if (
      (lowerPath.endsWith(".php") && lowerPath !== "/result.php") ||
      lowerPath.endsWith(".asp") ||
      lowerPath.endsWith(".aspx") ||
      lowerPath.endsWith(".jsp") ||
      lowerPath.endsWith(".env") ||
      lowerPath.startsWith("/wp-") ||
      lowerPath === "/xmlrpc" ||
      lowerPath === "/feed" ||
      lowerPath === "/rss" ||
      lowerPath === "/atom" ||
      lowerPath === "/actuator" ||
      lowerPath === "/ads.txt"
    ) {
      return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=UTF-8" } });
    }

    // ==========================================
    // ВЕБ-АДМИНКА (СТАТУС БОТОВ, АККАУНТЫ, ПАРОЛЬ)
    // ==========================================
    if (url.pathname.startsWith("/admin")) {
      const adminRes = await handleAdminRoute(request, env);
      // Загрузка cookies / сброс статусов / удаление аккаунта: сразу пересчитываем заглушку (и пишем в Telegram)
      if (request.method === "POST" && url.pathname.startsWith("/admin/api/")) ctx.waitUntil(syncMaintenance(env).catch(() => {}));
      return adminRes;
    }

    // Страница статистики для рекламодателей (отдельный логин/пароль, не считается в статистике)
    if (lowerPath === "/stats" || lowerPath.startsWith("/stats/")) {
      return handleStatsRoute(request, env);
    }

    // ==========================================
    // ДОБРОВОЛЬНЫЕ ПОЖЕРТВОВАНИЯ (/donate)
    // Сайт бесплатный, пожертвование ничего не открывает.
    // Карта/СБП - касса RollyPay (если задан ROLLYPAY_API_KEY, иначе заглушка), Stars/USDT - deep-link в бота со счётом.
    // Старые адреса тарифов (/pricing, /pay, /buy, /order) ведут сюда.
    // ==========================================
    if (["/pricing", "/prices", "/tariffs", "/pay", "/pay/confirm", "/buy", "/order"].includes(lowerPath)) {
      const q = url.searchParams.get("lang");
      return new Response(null, {
        status: 301,
        headers: { Location: `/donate${q === "en" || q === "ru" ? `?lang=${q}` : ""}`, "cache-control": "public, max-age=3600" },
      });
    }
    // ==========================================
    // pr108: СКРЫТАЯ ОПЛАТА РЕКЛАМЫ (/ads/pay) - на сайте ссылок нет, ссылку отправляют рекламодателю вручную.
    // ==========================================
    if (lowerPath === ADS_PATH || lowerPath === `${ADS_PATH}/thanks` || lowerPath === `${ADS_PATH}/fail`) {
      const form = request.method === "POST" ? await request.formData().catch(() => null) : null;
      const param = (name: string) => String(form?.get(name) ?? url.searchParams.get(name) ?? "");
      const adsLang = param("lang") === "en" ? "en" : "ru";
      const cur = parseAdsCur(param("cur"));
      const amount = parseAdsAmount(param("amount"), cur);
      const curQ = cur === "eur" ? "&cur=eur" : "";
      if (lowerPath !== ADS_PATH) {
        return renderAdsPayResultPage(env, adsLang, url.origin, amount, lowerPath.endsWith("/thanks") ? "thanks" : "fail", cur);
      }
      const purpose = cleanAdsField(param("for"), 120);
      const contact = cleanAdsField(param("contact"), 64);
      const cardReady = rollypayConfigured(env);
      if (request.method !== "POST") return renderAdsPayPage(env, adsLang, url.origin, { amount, cur, purpose, contact }, cardReady);
      if (!amount) return renderAdsPayPage(env, adsLang, url.origin, { amount: null, cur, purpose, contact, error: adsErrorText(adsLang, "amount", cur) }, cardReady, 400);
      if (!contact) return renderAdsPayPage(env, adsLang, url.origin, { amount, cur, purpose, contact, error: adsErrorText(adsLang, "contact") }, cardReady, 400);
      if (!cardReady) return renderAdsPayResultPage(env, adsLang, url.origin, amount, "error", cur);
      const site = (env.SITE_URL || url.origin).replace(/\/+$/, "");
      const adsInput = {
        amount,
        orderId: makeOrderId("ads", amount),
        description: `${adsLang === "en" ? "Advertising on threadsviewer.online" : "Реклама на threadsviewer.online"}${purpose ? `: ${purpose}` : ""}`,
        successUrl: `${site}${ADS_PATH}/thanks?amount=${amount}&lang=${adsLang}${curQ}`,
        failUrl: `${site}${ADS_PATH}/fail?amount=${amount}&lang=${adsLang}${curQ}`,
        metadata: { kind: "ads", for: purpose, contact, lang: adsLang } as Record<string, string>,
      };
      // pr110: в евро - только иностранная карта; для рекламы без молчаливого перехода в рубли (сумма согласована в евро)
      const result = cur === "eur"
        ? await createRollyPayment(env, { ...adsInput, currency: "EUR", method: "intl_card" })
        : await createRollyPayment(env, adsInput);
      if (result.ok && result.payUrl) {
        return new Response(null, { status: 303, headers: { Location: result.payUrl, "cache-control": "no-store" } });
      }
      console.error(`[RollyPay] Не удалось создать платёж за рекламу на ${amount} ${cur}: ${result.error}`);
      await logSystem(env, "error", "payment", `RollyPay: не удалось создать платёж за рекламу на ${amount} ${cur}: ${result.error}`).catch(() => {});
      return renderAdsPayResultPage(env, adsLang, url.origin, amount, "error", cur);
    }

    if (lowerPath === "/donate" || lowerPath === "/donate/confirm" || lowerPath === "/donate/thanks" || lowerPath === "/donate/fail") {
      // Форма оплаты отправляется POST-ом (создание платежа не должно срабатывать от GET-переходов и предзагрузки)
      const form = request.method === "POST" ? await request.formData().catch(() => null) : null;
      const param = (name: string) => String(form?.get(name) ?? url.searchParams.get(name) ?? "");
      const q = param("lang");
      const shopLang = q === "en" ? "en" : (q === "ru" ? "ru" : detectLanguage(request));
      let donation = donationByRub(param("amount")) || donationByRub(DEFAULT_DONATION)!;
      // pr110: в английской версии суммы в евро; 50 ₽ меньше минимума 1 EUR - берём сумму по умолчанию
      if (shopLang === "en" && !donation.eur) donation = donationByRub(DEFAULT_DONATION)!;
      if (lowerPath === "/donate/thanks" || lowerPath === "/donate/fail") {
        return renderDonateResultPage(env, shopLang, url.origin, donation, lowerPath === "/donate/thanks" ? "thanks" : "fail");
      }
      if (lowerPath === "/donate/confirm") {
        const method = param("method");
        if (method === "stars" || method === "crypto") {
          return new Response(null, {
            status: request.method === "POST" ? 303 : 302,
            headers: { Location: botDonateLink(env.BOT_USERNAME || "threadsreaderbot", donation, method), "cache-control": "no-store" },
          });
        }
        if (!rollypayConfigured(env)) return renderDonateCardStubPage(env, shopLang, url.origin, donation);
        if (request.method !== "POST") {
          return new Response(null, { status: 303, headers: { Location: `/donate?amount=${donation.rub}&lang=${shopLang}`, "cache-control": "no-store" } });
        }
        const site = (env.SITE_URL || url.origin).replace(/\/+$/, "");
        const donInput = {
          amount: donation.rub,
          orderId: makeOrderId("don", donation.rub),
          description: shopLang === "en" ? "Voluntary donation to Threads Viewer" : "Добровольное пожертвование Threads Viewer",
          successUrl: `${site}/donate/thanks?amount=${donation.rub}&lang=${shopLang}`,
          failUrl: `${site}/donate/fail?amount=${donation.rub}&lang=${shopLang}`,
          metadata: { kind: "donation", lang: shopLang } as Record<string, string>,
        };
        // pr110: англоязычным - иностранная карта в евро (если способ не подключён - рубли с выбором на форме)
        const result = shopLang === "en" && donation.eur
          ? await createRollyPaymentEur(env, { ...donInput, amount: donation.eur, rubFallback: donation.rub })
          : await createRollyPayment(env, donInput);
        if ((result as any).fallback) {
          await logSystem(env, "warn", "payment", `RollyPay: оплата в EUR (intl_card) не создана, ушли в рубли: ${(result as any).eurError}`).catch(() => {});
        }
        if (result.ok && result.payUrl) {
          return new Response(null, { status: 303, headers: { Location: result.payUrl, "cache-control": "no-store" } });
        }
        console.error(`[RollyPay] Не удалось создать платёж на ${donation.rub} ₽: ${result.error}`);
        await logSystem(env, "error", "payment", `RollyPay: не удалось создать платёж на ${donation.rub} ₽: ${result.error}`).catch(() => {});
        return renderDonateResultPage(env, shopLang, url.origin, donation, "error");
      }
      const { isPremium } = await checkPremiumUser(request, env);
      return renderDonatePage(env, shopLang, url.origin, donation, isPremium);
    }

    // ==========================================
    // ТЕЛЕГРАМ БОТ И СИСТЕМНЫЕ ЭНДПОИНТЫ
    // ==========================================
    if (url.pathname === "/health") {
      const accounts = await new Database(env).accountCounts();
      return Response.json({
        ok: true,
        version: env.VERSION || "unknown",
        accounts,
        queue: Boolean(env.UPDATES),
        browser: Boolean(env.BROWSER),
      });
    }

    if (url.pathname === "/setup-webhook") {
      const auth = request.headers.get("authorization");
      const secretParam = url.searchParams.get("secret");
      const isAuth = !!env.WEBHOOK_SECRET && (auth === `Bearer ${env.WEBHOOK_SECRET}` || (env.STORE_ENABLED!=="1" && secretParam === env.WEBHOOK_SECRET));
      if (!isAuth) {
        return Response.json({
          ok: false,
          error: "Unauthorized. Pass ?secret=YOUR_WEBHOOK_SECRET in URL or Authorization: Bearer <secret>"
        }, { status: 401 });
      }
      const dropPending = url.searchParams.get("drop_pending") === "1" || url.searchParams.get("drop") === "true";
      const webhook = `${url.origin}/telegram/${env.WEBHOOK_SECRET}`;
      const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/setWebhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: webhook,
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ["message", "callback_query", "pre_checkout_query"],
          drop_pending_updates: dropPending,
        }),
      });
      const data = await response.json<any>();
      return Response.json({
        ok: Boolean(data.ok),
        registered_url: url.origin+"/telegram/…",
        drop_pending_updates: dropPending,
        telegram_response: data
      });
    }

    if (url.pathname.startsWith("/telegram/")) {
      const pathSecret = url.pathname.slice("/telegram/".length).replace(/\/$/, "");
      const headerSecret = request.headers.get("x-telegram-bot-api-secret-token");
      const isAuthorized = !!env.WEBHOOK_SECRET && (headerSecret === env.WEBHOOK_SECRET || (env.STORE_ENABLED!=="1" && pathSecret === env.WEBHOOK_SECRET));
      if (!isAuthorized) {
        return new Response("Forbidden", { status: 403 });
      }
      if (request.method !== "POST") {
        return new Response("Method not allowed", { status: 405 });
      }

      const update = await request.json<TelegramUpdate>();

      if(await starUpdate(env,update,new Telegram(env.TELEGRAM_TOKEN)))return Response.json({ok:true});
      if (needsBrowser(update)) {
        ctx.waitUntil((async () => {
          const tg = new Telegram(env.TELEGRAM_TOKEN);
          const chatId = chatIdOf(update);
          if (update.callback_query?.id) {
            await tg.answerCallbackQuery(update.callback_query.id).catch(() => {});
          }
          if (chatId) await tg.sendChatAction(chatId, "typing").catch(() => {});
          try {
            if (!env.UPDATES) throw new Error("UPDATES queue binding missing");
            await env.UPDATES.send(update);
          } catch (err) {
            await notifyError(env, err);
            if (chatId) {
              await tg.sendMessage(
                chatId,
                "❌ Очередь Cloudflare не приняла запрос.\n\n" +
                "Чтение постов требует <b>Workers Paid</b> ($5/мес): Queues + Browser Rendering.\n" +
                "На Free плане кнопки «Текст/Скрины» не могут открыть Threads.\n\n" +
                `<code>${String(err).slice(0, 200)}</code>`,
              ).catch(() => {});
            }
          }
        })());
      } else {
        ctx.waitUntil(
          (async () => {
            try { await new Bot(env).update(update); }
            catch (error) { if (!(await handleChatUnavailable(env, update, error))) await notifyError(env, error); }
            // Админ мог загрузить cookies или сбросить статусы через бота - пересчитываем заглушку
            if (adminIds(env).includes(fromIdOf(update))) await syncMaintenance(env).catch(() => {});
          })(),
        );
      }

      return new Response("OK");
    }

    // ==========================================
    // ВЕБ-САЙТ И ЗЕРКАЛО ДЛЯ БРАУЗЕРА (БЕЗ VPN)
    // ==========================================

    const lang = detectLanguage(request);
    const country = (request.headers.get("cf-ipcountry") || (request as any).cf?.country || "").toUpperCase();

    /**
     * Единая точка учёта запроса к сайту. Вызывается ДО отдачи из Edge-кэша,
     * иначе просмотры, отданные кэшем, в статистику не попадают (так было до pr65).
     */
    const bulkFree=async(author="",comments=false)=>{
      if(!await bulkTraffic(request,env,author))return false;
      const premium=await checkPremiumUser(request,env);
      return freeWebRequest(request,env,premium.isPremium,author,comments);
    };
    const trackSite = async (page: PageKind, tag: string, label: string, author=""): Promise<{ isAdmin: boolean; cls: TrafficClass }> => {
      const isAdmin = await verifyAdmin(request, env);
      let cls = classifyTraffic(request.headers.get("user-agent") || "");
      if (!isAdmin) {
        if(cls.kind==="human" && await bulkFree(author,page==="comments")){
          cls={kind:"bulk",name:"Частый обход профилей из сетей дата-центров"};
        }
        ctx.waitUntil(trackRequest(env, request, page, country,cls));
        if(cls.kind==="bulk")return {isAdmin,cls};
        if (cls.kind !== "human") {
          ctx.waitUntil(logSystem(env, "info", "web", `[BOT_CRAWL] ${cls.name}: ${label}`).catch(() => {}));
        } else if (tag) {
          ctx.waitUntil(logSystem(env, "info", "web", `[${tag}] ${label} (человек, ${country || "unknown"})`).catch(() => {}));
        }
      }
      return { isAdmin, cls };
    };
    /** Время ответа сервера - только для людей и только когда ответ не из Edge-кэша. */
    const trackLatency = (isAdmin: boolean, cls: TrafficClass) => {
      if (isAdmin || cls.kind !== "human") return;
      ctx.waitUntil(new Database(env).logEvent(0, "web_ms", String(Date.now() - reqStart)).catch(() => {}));
    };

    // Beacon: страница выполнила JS в браузере - подтверждённый живой посетитель
    if (["/api/hit","/api/behavior","/api/usage"].includes(url.pathname) && await bulkFree())
      return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
    if (url.pathname === "/api/hit") {
      if (request.method === "POST" && !(await verifyAdmin(request, env))) {
        ctx.waitUntil(Promise.all([trackJsBeacon(env, request),trackUsageVisit(env,request)]).catch(() => {}));
      }
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }

    if (url.pathname === "/api/behavior") {
      const ip=request.headers.get("cf-connecting-ip");
      if(request.method!=="POST"||request.headers.get("origin")!==url.origin)return new Response(null,{status:403});
      if(ip&&!checkScraperRateLimit(ip+":behavior",100,300000).allowed)return new Response(null,{status:429});
      if(!(await verifyAdmin(request,env)))await collectBehavior(request,env).catch(()=>console.warn("Behavior metric unavailable"));
      return new Response(null,{status:204});
    }
    if (url.pathname === "/api/usage") {
      if (request.method !== "POST" || (request.headers.get("origin") !== url.origin && request.headers.get("sec-fetch-site") !== "same-origin"))
        return new Response(null,{status:403,headers:{"cache-control":"no-store"}});
      const usageIp=request.headers.get("cf-connecting-ip");
      if(usageIp && !checkScraperRateLimit(usageIp+":usage",180,300000).allowed)
        return new Response(null,{status:429,headers:{"cache-control":"no-store"}});
      if (Number(request.headers.get("content-length") || 0)>512) return new Response(null,{status:413});
      const text=await request.text();
      if(text.length>512) return new Response(null,{status:413});
      let value:unknown; try {value=JSON.parse(text)} catch {return new Response(null,{status:400});}
      if(!value || typeof value!=="object" || Array.isArray(value))return new Response(null,{status:400});
      if (!(await verifyAdmin(request,env))) ctx.waitUntil(trackUsage(env,request,value).catch(()=>false));
      return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
    }

    async function checkPremiumUser(req: Request, e: Env): Promise<{ isPremium: boolean; newAuthCookie?: string }> {
      const u = new URL(req.url);
      const authQuery = u.searchParams.get("auth");
      const cookieHeader = req.headers.get("cookie") || "";
      const cookieMatch = cookieHeader.match(/(?:^|;\s*)threads_auth=([A-Za-z0-9._]+)/);
      const authCookie = cookieMatch ? cookieMatch[1] : null;

      if (e.STORE_ENABLED==="1" && !authQuery && !u.pathname.startsWith("/api/") &&
          await adFree(e.DB,await account(req,e.DB))) return {isPremium:true};
      const candidate = authQuery || authCookie;
      if (!candidate) return { isPremium: false };

      const uid = await verifyAuthToken(candidate, e.SITE_AUTH_SECRET||e.WEBHOOK_SECRET);
      if (!uid) return { isPremium: false };

      const d = new Database(e);
      const sub = await d.subscription(uid);
      if (sub?.active) {
        const newAuthCookie = authQuery ? `threads_auth=${candidate}; Path=/; Max-Age=2592000; SameSite=Lax` : undefined;
        return { isPremium: true, newAuthCookie };
      }
      return { isPremium: false };
    }

    // Ссылка подписчика из бота (?auth=ТОКЕН): ставим куку и сразу убираем токен из адреса (pr102).
    // Иначе личный токен оставался в адресной строке, истории и отчётах Метрики (было 107 просмотров «/?auth=...»)
    // и уходил дальше при пересылке ссылки.
    if (request.method === "GET" && url.searchParams.has("auth") && !url.pathname.startsWith("/api/")) {
      const { newAuthCookie } = await checkPremiumUser(request, env);
      const clean = new URL(url.toString());
      clean.searchParams.delete("auth");
      const headers = new Headers({ location: clean.pathname + clean.search, "cache-control": "no-store", "referrer-policy": "no-referrer" });
      if (newAuthCookie) headers.append("Set-Cookie", newAuthCookie);
      return new Response(null, { status: 302, headers });
    }

    // ==========================================
    // ЗАГЛУШКА «ТЕХНИЧЕСКИЕ НЕПОЛАДКИ» (pr87): cookies всех аккаунтов перестали работать.
    // Закрываем только то, что без аккаунтов не работает (главная, профили, посты, их API).
    // Админка, /stats, донаты, вебхуки, robots/sitemap, файлы верификации работают как обычно.
    // ==========================================
    if (url.pathname === "/api/maintenance") {
      const m = await getMaintenance(env, { defer: (p) => ctx.waitUntil(p) });
      return Response.json({ ok: true, on: m.on }, { headers: { "cache-control": "no-store" } });
    }
    if (isMaintenanceGated(url.pathname)) {
      const m = await getMaintenance(env, { defer: (p) => ctx.waitUntil(p) });
      if (m.on) {
        const isAdm = await verifyAdmin(request, env);
        const wantsBypass = url.searchParams.get("bypass") === "1";
        const hasBypass = /(?:^|;\s*)mnt_bypass=1/.test(request.headers.get("cookie") || "");
        if (!(isAdm && (wantsBypass || hasBypass))) {
          const mLang = url.pathname.startsWith("/en") || url.searchParams.get("lang") === "en" ? "en" : lang === "en" ? "en" : "ru";
          if (url.pathname.startsWith("/api/")) return maintenanceApiResponse(mLang);
          const sep = url.search ? "&" : "?";
          return renderMaintenancePage(mLang, { isAdmin: isAdm, bypassUrl: `${url.pathname}${url.search}${sep}bypass=1` });
        }
        if (wantsBypass && !hasBypass) {
          // Админ открыл сайт в обход заглушки: кука на сессию браузера, чтобы работали и запросы страницы к API
          const target = new URL(url.toString());
          target.searchParams.delete("bypass");
          return new Response(null, { status: 302, headers: { location: target.pathname + target.search, "set-cookie": "mnt_bypass=1; Path=/; HttpOnly; Secure; SameSite=Lax", "cache-control": "no-store" } });
        }
      }
    }

    // Главная страница (включая языковые маршруты /ru, /ru/, /en, /en/)
    // /ru/ - дубль главной: русская версия живёт на "/", английская на "/en/"
    if (url.pathname === "/ru" || url.pathname === "/ru/") {
      const target = new URL("/", url.origin);
      url.searchParams.forEach((v, k) => { if (k !== "lang") target.searchParams.set(k, v); });
      return new Response(null, { status: 301, headers: { location: target.toString(), "set-cookie": "lang=ru; Path=/; Max-Age=31536000; SameSite=Lax" } });
    }
    if (url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/en" || url.pathname === "/en/") {
      const qLang = url.searchParams.get("lang");
      const pageLang = qLang === "en" || qLang === "ru" ? qLang : (url.pathname.startsWith("/en") ? "en" : lang);
      const paymentParam = url.searchParams.get("payment");
      const paymentStatus = paymentParam === "success" ? "success" : (paymentParam === "fail" || paymentParam === "cancel" ? "fail" : null);

      const homeTrack = await trackSite("home", "WEB_VIEW", "Главная страница");
      if (!paymentStatus) {
        const edgeHit = await matchEdgeCache(request);
        if (edgeHit) return edgeHit;
      }

      const { isPremium, newAuthCookie } = await checkPremiumUser(request, env);
      trackLatency(homeTrack.isAdmin, homeTrack.cls);
      let res = renderHomePage(env, pageLang, isPremium, country, url.origin, paymentStatus);
      if (newAuthCookie) {
        res = new Response(res.body, res);
        res.headers.append("Set-Cookie", newAuthCookie);
      } else if (!isPremium && !paymentStatus) {
        putEdgeCache(request, res, ctx, 300);
      }
      return res;
    }

    // Служебные страницы и SEO
    if (url.pathname === "/terms") {
      const res = renderTermsPage(lang, url.origin);
      putEdgeCache(request, res, ctx, 86400);
      return res;
    }
    if (url.pathname === "/privacy") {
      const res = renderPrivacyPage(lang, url.origin, Boolean(metrikaId(env)), rtbEnabled(env) ? "yandex" : aadsEnabled(env) ? "aads" : adsterraEnabled(env) ? "adsterra" : false);
      putEdgeCache(request, res, ctx, 86400);
      return res;
    }
    if (url.pathname === "/robots.txt") {
      const res = renderRobotsTxt(url.origin);
      putEdgeCache(request, res, ctx, 86400);
      return res;
    }
    if (url.pathname === "/sitemap.xml") {
      const edgeHit = await matchEdgeCache(request);
      if (edgeHit) return edgeHit;

      let extraUsers: string[] = [];
      try {
        if (env.DB) {
          const rows = await env.DB.prepare(
            // Только профили с сохранённым содержимым (не «не найден»): копии живут 7 дней
            "SELECT DISTINCT username FROM cache WHERE mode='web_profile' AND page=0 AND data NOT LIKE '%\"notFound\":true%' AND data NOT LIKE '%user_not_found%' ORDER BY cached_at DESC LIMIT 300"
          ).all<{ username: string }>();
          if (rows.results?.length) {
            extraUsers = rows.results.map((r: any) => r.username).filter(Boolean);
          }
        }
      } catch {}

      const defaultProfiles = [
        "durov", "mosseri", "zuck", "mrbeast", "openai", "techcrunch",
        "temalebedev", "wylsacom", "cristiano", "leomessi", "selenagomez",
        "kimkardashian", "billgates", "shakira", "nasa", "apple", "netflix",
        "mkbhd"
      ];
      const combined = Array.from(new Set([...defaultProfiles, ...extraUsers]));
      const res = renderSitemap(url.origin, combined);
      putEdgeCache(request, res, ctx, 3600);
      return res;
    }

    // Файл ключа IndexNow (/<ключ>.txt) - до маршрута «/<ник>», который иначе принял бы его за профиль
    if (url.pathname.endsWith(".txt")) {
      const keyFile = indexNowKeyFileResponse(env, url.pathname);
      if (keyFile) return keyFile;
    }

    // Верификация поисковых систем (Яндекс.Вебмастер и Google Search Console)
    const yandexMatch = url.pathname.match(/^\/yandex_([a-zA-Z0-9]+)\.html$/);
    if (yandexMatch) {
      return new Response(
        `<html>\n    <head>\n        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">\n    </head>\n    <body>Verification: ${yandexMatch[1]}</body>\n</html>`,
        { headers: { "content-type": "text/html; charset=UTF-8", "cache-control": "public, max-age=86400" } }
      );
    }

    const googleMatch = url.pathname.match(/^\/(google([a-zA-Z0-9]+)\.html)$/);
    if (googleMatch) {
      return new Response(`google-site-verification: ${googleMatch[1]}`, {
        headers: { "content-type": "text/html; charset=UTF-8", "cache-control": "public, max-age=86400" }
      });
    }

    // Иконки и фавиконы (пользовательский фавикон из репозитория)
    if (url.pathname === "/favicon.svg" || url.pathname === "/apple-touch-icon.png") {
      return new Response(FAVICON_SVG, {
        headers: {
          "content-type": "image/svg+xml",
          "cache-control": "no-cache, no-store, must-revalidate",
        },
      });
    }

    if (url.pathname === "/favicon.ico") {
      const binStr = atob(FAVICON_ICO_BASE64);
      const len = binStr.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binStr.charCodeAt(i);
      }
      return new Response(bytes.buffer, {
        headers: {
          "content-type": "image/x-icon",
          "cache-control": "no-cache, no-store, must-revalidate",
        },
      });
    }

    // OpenGraph превью-баннер главной страницы (1200x630) с пользовательским фавиконом и центрированной кнопкой
    if (url.pathname === "/og-image.svg" || url.pathname === "/og-image.png") {
      const ogSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1200 630" width="1200" height="630">
  <rect width="1200" height="630" fill="#0d0e10"/>
  <rect x="40" y="40" width="1120" height="550" fill="#141618" stroke="#2a2c30" stroke-width="2"/>
  <g transform="translate(100, 165)">
    <rect width="100" height="100" fill="#1e2024"/>
    <image href="${FAVICON_DATA_URL}" xlink:href="${FAVICON_DATA_URL}" x="0" y="0" width="100" height="100" preserveAspectRatio="xMidYMid meet"/>
    <rect width="100" height="100" fill="none" stroke="#33363b" stroke-width="2"/>
  </g>
  <text x="230" y="220" fill="#ffffff" font-family="system-ui, Arial, sans-serif" font-size="52" font-weight="700">Threads Viewer</text>
  <text x="230" y="260" fill="#888888" font-family="system-ui, Arial, sans-serif" font-size="24">threadsviewer.online</text>
  <text x="100" y="360" fill="#dddddd" font-family="system-ui, Arial, sans-serif" font-size="34" font-weight="600">Смотреть и читать Threads без VPN</text>
  <text x="100" y="415" fill="#999999" font-family="system-ui, Arial, sans-serif" font-size="22">Анонимный онлайн-ридер профилей, постов и комментариев без регистрации.</text>
  <rect x="100" y="470" width="380" height="52" fill="#22252a" stroke="#3d424b" stroke-width="1"/>
  <text x="290" y="496" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-family="system-ui, Arial, sans-serif" font-size="20" font-weight="600">Быстрый поиск по @username</text>
</svg>`;
      return new Response(ogSvg, {
        headers: { "content-type": "image/svg+xml", "cache-control": "no-cache, no-store, must-revalidate" }
      });
    }

    // Прокси для изображений и видео (чтобы грузились без VPN в РФ)
    if (url.pathname === "/api/img" || url.pathname === "/api/media") {
      return handleImageProxy(request);
    }

    // Эксперимент срока свежести: только сайт, без продления возраста в Edge/браузере.
    const extendedWebProfileCache = env.WEB_PROFILE_CACHE_MINUTES === "90";
    const webProfileTtl = extendedWebProfileCache ? 90 : undefined;

    // Просмотр конкретного поста: /@username/post/:postId, /user/username/post/:postId, /profile/username/post/:postId
    const postMatch = url.pathname.match(/^\/(?:@|profile\/|user\/|u\/)?([A-Za-z0-9._]+)\/post\/([A-Za-z0-9._-]+)\/?$/);
    if (postMatch) {
      const username = postMatch[1].toLowerCase();
      const targetPostId = postMatch[2];
      const postTrack = await trackSite("post", "WEB_POST_VIEW", `Пост @${username}/post/${targetPostId}`,username);
      const edgeHit = extendedWebProfileCache ? null : await matchEdgeCache(request);
      if (edgeHit) return edgeHit;

      const db = new Database(env);
      trackLatency(postTrack.isAdmin, postTrack.cls);
      const { isPremium, newAuthCookie } = await checkPremiumUser(request, env);
      const fresh = await db.cache<ProfileData>(username, "web_profile", 0, webProfileTtl);
      const cached = fresh || (await staleProfile(db, username));
      let res = renderProfilePage(env, username, env.STORE_ENABLED==="1" && env.STORE_LIMITS==="1" && cached?.posts ? {...cached,posts:cached.posts.slice(0,COMMERCE_POLICY.freePosts),endReached:false}:cached, null, lang, isPremium, country, targetPostId, url.origin);
      if (extendedWebProfileCache) res.headers.set("cache-control", "no-store");
      if (newAuthCookie) {
        res = new Response(res.body, res);
        res.headers.append("Set-Cookie", newAuthCookie);
      } else if (cached && !isPremium) {
        putEdgeCache(request, res, ctx, fresh ? 900 : 300);
      }
      return res;
    }

    // Просмотр профиля: /@username, /profile/username, /user/username, /u/username
    const profileMatch = url.pathname.match(/^\/(?:@|profile\/|user\/|u\/)([A-Za-z0-9._]+)\/?$/);
    if (profileMatch) {
      const username = profileMatch[1].toLowerCase();
      if (!isValidThreadsUsername(username)) {
        return renderNotFoundPage(lang, url.origin);
      }
      const profileTrack = await trackSite("profile", "WEB_VIEW", `Переход на @${username}`,username);
      const isAdmin = profileTrack.isAdmin;
      const edgeHit = extendedWebProfileCache ? null : await matchEdgeCache(request);
      if (edgeHit) return edgeHit;

      const db = new Database(env);
      trackLatency(profileTrack.isAdmin, profileTrack.cls);
      const { isPremium, newAuthCookie } = await checkPremiumUser(request, env);
      const forceRefresh = (env.WEB_BROWSER_ECONOMY!=="1"||profileTrack.cls.kind==="human"||isAdmin) && (url.searchParams.get("refresh") === "1" || url.searchParams.get("nocache") === "1");
      if (forceRefresh) {
        ctx.waitUntil(db.deleteCache(username, "web_profile").catch(() => {}));
      }
      const cached = forceRefresh ? null : await db.cache<any>(username, "web_profile", 0, webProfileTtl);
      if (cached && Array.isArray(cached.posts)) {
        const cleanPosts = cached.posts.filter((p: any) => !p.author || p.author.toLowerCase() === username);
        if (cleanPosts.length !== cached.posts.length) {
          cached.posts = cleanPosts;
          if (cleanPosts.length === 0) {
            ctx.waitUntil(db.deleteCache(username, "web_profile").catch(() => {}));
          } else {
            if (!extendedWebProfileCache) ctx.waitUntil(db.setCache(username, "web_profile", cached).catch(() => {}));
          }
        }
      }
      const isNotFound = cached && (cached.notFound || cached.status === "user_not_found");
      // Свежего кеша нет - показываем сохранённую копию (до 7 дней), страница сама обновит её в фоне.
      // Без этого поисковики, которые не выполняют JS, видели пустую страницу «Загрузка постов…».
      const stale = !cached && !forceRefresh ? await staleProfile(db, username) : null;
      const initialData = isNotFound ? null : ((cached || stale) as ProfileData);
      const errorMsg = isNotFound ? (lang === "en" ? "Profile Not Found in Threads" : "Профиль не найден в Threads") : null;
      let res = renderProfilePage(env, username, env.STORE_ENABLED==="1" && env.STORE_LIMITS==="1" && initialData?.posts ? {...initialData,posts:initialData.posts.slice(0,COMMERCE_POLICY.freePosts),endReached:false}:initialData, errorMsg, lang, isPremium, country, undefined, url.origin);
      if (extendedWebProfileCache) res.headers.set("cache-control", "no-store");
      if (isNotFound) {
        res = new Response(res.body, {
          status: 404,
          headers: res.headers,
        });
      }
      if (newAuthCookie) {
        res = new Response(res.body, res);
        res.headers.append("Set-Cookie", newAuthCookie);
      } else if (cached && !isPremium && !isNotFound) {
        putEdgeCache(request, res, ctx, 900);
      } else if (stale && !isPremium) {
        putEdgeCache(request, res, ctx, 300);
      }
      return res;
    }

    // Прямой переход по никнейму без префикса (например, /zuck -> 301 редирект на /@zuck для популярных авторов)
    const directUserMatch = url.pathname.match(/^\/([A-Za-z0-9._]{1,40})\/?$/);
    if (directUserMatch) {
      const candidate = directUserMatch[1].toLowerCase();
      const isKnownCreator = candidate === "zuck" || POPULAR_CREATORS.some(c => c.username === candidate);
      if (isKnownCreator) {
        const target = `/@${candidate}${url.search}`;
        return Response.redirect(new URL(target, url.origin).toString(), 301);
      }
    }

    // API для получения данных профиля и постов (для "крутить как обычный тредс")
    if (url.pathname.startsWith("/api/profile/")) {
      const username = decodeURIComponent(url.pathname.slice("/api/profile/".length)).replace(/^@/, "").toLowerCase();
      if (!isValidThreadsUsername(username)) {
        return Response.json({ ok: false, error: "Некорректный username" }, { status: 400 });
      }

      const isMoreReq = url.searchParams.get("more") === "1";
      const apiTrack = await trackSite(isMoreReq ? "more" : "api", "API_REQ", isMoreReq ? `Загрузить ещё @${username}` : `Запрос профиля /api/profile/${username}`,username);
      const isAdmin = apiTrack.isAdmin;
      const economy=env.WEB_BROWSER_ECONOMY==="1";
      const crawler=economy&&!isAdmin&&apiTrack.cls.kind!=="human";
      // Исключение из rate-limit - как и раньше, только для поисковых роботов по detectBotType
      const ua = request.headers.get("user-agent") || "";
      const botName = detectBotType(ua);
      // Без лимита - только крупные поисковики. Раньше исключение получал любой UA с "bot/" или "crawl"
      // (AhrefsBot, Semrush, самописные скрипты), и каждый такой запрос мог бесплатно жечь Browser Run.
      const isSearchBot = Boolean(botName && SEARCH_ENGINES_NO_LIMIT.has(botName));
      const db = new Database(env);
      if (!isAdmin && apiTrack.cls.kind === "human") {
        ctx.waitUntil(db.logEvent(0, isMoreReq ? "web_more" : "web_api", username).catch(() => {}));
      }

      if(economy&&!isAdmin&&(await db.cache<{private:boolean}>(username,"web_profile",-1,720))?.private)return privateResponse();
      const edgeHit = extendedWebProfileCache ? null : await matchEdgeCache(request);
      if (edgeHit) return edgeHit;

      // ==========================================
      // «ЗАГРУЗИТЬ ЕЩЁ ПОСТЫ»: /api/profile/:user?more=1&have=N
      // Клиент уже показал N постов. Возвращаем полный список, где первые N постов
      // идут в том же порядке, что и в кеше, а новые дописаны в конец - клиент
      // просто дорисует posts.slice(N). Если в кеше постов не больше N, запускаем
      // скрапер глубже (N + 20) и объединяем результат с кешем.
      // ==========================================
      if (url.searchParams.get("more") === "1") {
        const have = Math.max(0, Math.min(limitedProfiles.get(request)??MORE_POSTS_MAX, parseInt(url.searchParams.get("have") || "0", 10) || 0));
        const noStore = { "cache-control": "no-store" };
        const cachedRaw = await db.cache<any>(username, "web_profile", 0, webProfileTtl);
        const cachedOk = cachedRaw && !cachedRaw.notFound && cachedRaw.status !== "user_not_found" ? cachedRaw : null;
        const basePosts: any[] = Array.isArray(cachedOk?.posts)
          ? cachedOk.posts.filter((p: any) => !p.author || String(p.author).toLowerCase().replace(/^@/,"") === username)
          : [];

        if (basePosts.length > have) {
          await logSystem(env, "info", "api", `[API_MORE] @${username}: отдано из кеша ${basePosts.length - have} новых постов (было ${have})`);
          return Response.json({ ok: true, cached: true, profile: cachedOk?.profile || null, posts: basePosts, hasMore: true }, { headers: noStore });
        }
        // Конец ленты отмечаем ТОЛЬКО если его подтвердил сам Threads (has_next_page=false).
        // Старый флаг exhaustedAt (pr63) ставился по косвенным признакам и игнорируется.
        // Конец ленты из копии, собранной без браузера (source=http), не считается (pr106)
        const endTrusted = cachedOk?.source !== "http";
        if (have >= MORE_POSTS_MAX || (endTrusted && cachedOk?.endReachedAt && Number(cachedOk.endReachedAt) >= have) || (endTrusted && cachedOk?.endReached === true && basePosts.length <= have)) {
          return Response.json({ ok: true, cached: true, profile: cachedOk?.profile || null, posts: basePosts, hasMore: false }, { headers: noStore });
        }

        if (cachedOk?.moreRetryAt > Date.now() && basePosts.length && have === basePosts.length) {
          return Response.json({ok:true,cached:true,posts:basePosts,hasMore:true,retryAfter:Math.ceil((cachedOk.moreRetryAt-Date.now())/1000)}, {headers:noStore});
        }
        if(crawler)return cacheOnlyMiss();
        const clientIp = request.headers.get("cf-connecting-ip") || "unknown";
        const { isPremium: morePremium } = await checkPremiumUser(request, env);
        if (!isAdmin && !morePremium && !isSearchBot) {
          const rate = checkScraperRateLimit(clientIp, 20, 300_000);
          if (!rate.allowed) {
            return Response.json({
              ok: false,
              error: "Лимит запросов (20 за 5 минут) превышен. Повторите через пару минут или откройте профиль в Telegram-боте @threadsreaderbot.",
              retryAfter: rate.retryAfter,
            }, { status: 429, headers: { "Retry-After": String(rate.retryAfter), ...noStore } });
          }
        }

        const freeWeb=await freeWebRequest(request,env,isAdmin||morePremium,username);
        if(!env.BROWSER&&!freeWeb)return Response.json({ok:false,error:"Сервис временно недоступен."},{status:503,headers:noStore});
        const target = profileFetchTarget(have, basePosts.length, limitedProfiles.has(request), MORE_POSTS_STEP, MORE_POSTS_MAX, limitedProfiles.get(request));
        const flightKey = `${username}#more${target}:${freeWeb}:${have}:${basePosts.length}`;
        if (inFlightProfileFetches.has(flightKey)) markJoined(request, env.EXPERIMENT_REQUEST_METRICS === "1");
        try {
          const fresh = await inFlightProfileFetches.run(flightKey, () => {
            ctx.waitUntil(logSystem(env, "info", "api", `[API_MORE] @${username}: догружаем посты (есть ${have}, цель ${target})`).catch(()=>{}));
            return fetchProfileWithPosts(env, username, target, { browserPurpose: "more", paginationBase: basePosts, paginationHave:have, freeWeb });
          });
          if (!isAdmin) {
            ctx.waitUntil(trackScrape(env, "more", fresh.status, fresh.data?.posts?.length || 0, Date.now() - reqStart, `@${username}`, fresh.error || "").catch(() => {}));
          }
          if(fresh.status==="web_budget")return budgetResponse(fresh.budgetReason);
          if(economy&&fresh.status==="access_restricted")await rememberPrivate(db,username);
          if (fresh.status === "access_restricted" || fresh.status === "user_not_found") {
            if (env.STORE_ENABLED === "1") await markStoreAuthorRestricted(env.DB,username,Date.now());
            return Response.json({ok:false,status:fresh.status,error:fresh.status === "user_not_found" ? "Профиль не найден." : "Это закрытый профиль."},{status:fresh.status === "user_not_found" ? 404 : 403,headers:noStore});
          }
          if (fresh.status !== "ok" || !fresh.data) {
            await logSystem(env, "warn", "api", `[API_MORE] @${username}: скрапер вернул ${fresh.status}`);
            return Response.json({ ok: false, status: fresh.status, error: "Не удалось догрузить посты. Попробуйте ещё раз через минуту." }, { status: 502, headers: noStore });
          }
          if (fresh.data.source === "http" && !fresh.moreLimit) {
            // Браузерные аккаунты не сработали, а публичная HTML-страница не умеет листать ленту.
            await logSystem(env, "warn", "api", `[API_MORE] @${username}: браузер недоступен, HTTP-источник не листает ленту`);
            return Response.json({ ok: false, retry: true, error: "Сейчас не удалось догрузить посты. Попробуйте ещё раз через минуту." }, { status: 503, headers: noStore });
          }
          const freshPosts = (fresh.data.posts || []).filter((p: any) => !p.author || String(p.author).toLowerCase().replace(/^@/,"") === username);
          const merged = mergePostLists(basePosts, freshPosts).slice(0,fresh.moreLimit??MORE_POSTS_MAX);
          const added = merged.length - basePosts.length;
          const visibleCount = Math.min(limitedProfiles.get(request)??MORE_POSTS_MAX,merged.length);
          const shownNew = Math.max(0, visibleCount - have);
          const reachedEnd = fresh.data.endReached === true && !fresh.moreLimit;
          const toCache: any = {
            ...(cachedOk || {}),
            ...fresh.data,
            profile: fresh.data.profile || cachedOk?.profile || null,
            posts: merged,
          };
          delete toCache.exhaustedAt;
          if (!added && !reachedEnd) toCache.moreRetryAt = Date.now() + 90000;
          else delete toCache.moreRetryAt;
          delete toCache.endReached;
          if (reachedEnd) toCache.endReachedAt = merged.length; else delete toCache.endReachedAt;
          await db.setCache(username, "web_profile", toCache);
          await logSystem(env, "info", "api", `[API_MORE] @${username}: +${added} в кеш, клиенту новых ${shownNew} (всего ${merged.length}, собрано ${fresh.data.posts.length}, после фильтра автора ${freshPosts.length}, конец ленты подтверждён Threads: ${reachedEnd ? "да" : "нет"})`);
          return Response.json({
            ok: true,
            cached: false,
            profile: toCache.profile,
            posts: merged,
            source: fresh.data.source,
            // false - только когда Threads сам подтвердил конец ленты
            hasMore: !reachedEnd,
            retryAfter: toCache.moreRetryAt ? 90 : undefined,
          }, { headers: noStore });
        } catch (error) {
          await logSystem(env, "error", "api", `[API_MORE] @${username}: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`);
          return Response.json({ ok: false, error: "Не удалось догрузить посты. Попробуйте ещё раз через минуту." }, { status: 500, headers: noStore });
        }
      }

      // Сначала проверяем D1 кеш (включая отрицательный кеш)
      const forceRefresh = !crawler && (url.searchParams.get("refresh") === "1" || url.searchParams.get("nocache") === "1");
      if (forceRefresh) {
        ctx.waitUntil(db.deleteCache(username, "web_profile").catch(() => {}));
      }
      const cached = forceRefresh ? null : await db.cache<any>(username, "web_profile", 0, webProfileTtl);
      if (cached) {
        trackLatency(isAdmin, apiTrack.cls);
        if (cached.notFound || cached.status === "user_not_found") {
          await logSystem(env, "info", "api", `[API_CACHE_NEGATIVE] Отдан кеш (не найден) для @${username}`);
          const res = Response.json({
            ok: false,
            cached: true,
            status: "user_not_found",
            error: "Профиль не найден в Threads",
          }, {
            status: 404,
            headers: {
              "cache-control": extendedWebProfileCache ? "no-store" : "public, max-age=900, s-maxage=900",
            },
          });
          putEdgeCache(request, res, ctx, 900);
          return res;
        }
        if (Array.isArray(cached.posts)) {
          const cleanPosts = cached.posts.filter((p: any) => !p.author || p.author.toLowerCase() === username);
          if (cleanPosts.length !== cached.posts.length) {
            cached.posts = cleanPosts;
            if (cleanPosts.length === 0) {
              ctx.waitUntil(db.deleteCache(username, "web_profile").catch(() => {}));
            } else {
              if (!extendedWebProfileCache) ctx.waitUntil(db.setCache(username, "web_profile", cached).catch(() => {}));
            }
          }
        }
        await logSystem(env, "info", "api", `[API_CACHE] Отдан кеш для @${username} (${cached.posts?.length || 0} постов)`);
        const res = Response.json({ ok: true, cached: true, ...cached }, {
          headers: {
            "cache-control": extendedWebProfileCache ? "no-store" : "public, max-age=600, s-maxage=900, stale-while-revalidate=1800",
          },
        });
        putEdgeCache(request, res, ctx, 900);
        return res;
      }

      if(crawler){
        if(!isSearchBot&&apiTrack.cls.kind!=="preview")return cacheOnlyMiss();
        const pub=await fetchPublicProfile(username,{fast:true});
        if(!pub.exists||!pub.profile||!pub.feedPosts?.length)return cacheOnlyMiss();
        return Response.json({ok:true,profile:pub.profile,posts:pub.feedPosts.slice(0,20),source:"http"},
          {headers:{"cache-control":"no-store"}});
      }
      // Если нет в кеше и есть браузер — запрашиваем
      if (!env.BROWSER) {
        await logSystem(env, "error", "api", `[API_ERROR] Browser Run (env.BROWSER) отсутствует`);
        return Response.json({ ok: false, error: "Сервис временно недоступен. Повторите попытку позже." }, { status: 503 });
      }

      const counts = await db.accountCounts();
      if (!counts.alive) {
        // РАНЬШЕ здесь был немедленный выход 503 с внутренним сообщением про cookies
        // и Telegram-бот. Это было вдвойне неправильно:
        //  1) пользователю показывались детали нашей инфраструктуры;
        //  2) выход случался ДО обращения к публичному HTTP-источнику, который умеет
        //     отдавать профиль и посты вообще без аккаунтов.
        // Поэтому просто логируем и идём дальше: скрапер сам дойдёт до HTTP-фолбэка.
        await logSystem(env, "warn", "api", `[API_NO_ACCOUNTS] @${username}: живых аккаунтов 0 из ${counts.total}, пробуем публичный HTTP-источник`);
      }

      // Защита от спам-парсинга: мягкий rate limit на чтение новых профилей с одного IP
      const clientIp = request.headers.get("cf-connecting-ip") || "unknown";
      const { isPremium } = await checkPremiumUser(request, env);

      if (!isAdmin && !isPremium && !isSearchBot) {
        const rate = checkScraperRateLimit(clientIp, 20, 300_000);
        if (!rate.allowed) {
          await logSystem(env, "warn", "api", `[RATE_LIMIT] IP ${clientIp} превысил лимит скрапера для @${username}`);
          return Response.json({
            ok: false,
            error: "Лимит запросов к новым профилям (20 за 5 минут) превышен. Откройте профиль через Telegram-бота @threadsreaderbot или повторите через 2 минуты.",
            retryAfter: rate.retryAfter,
          }, {
            status: 429,
            headers: {
              "Retry-After": String(rate.retryAfter),
              "cache-control": "no-store",
            },
          });
        }
      }

      const freeWeb=await freeWebRequest(request,env,isAdmin||isPremium,username);
      const manual=freeWeb&&url.searchParams.get("manual")==="1";
      const profileKey=username+(freeWeb?(manual?"#manual":"#free"):"");
      const lockScope = `scrape:${username}`;
      let releaseLock = false;
      try {
        // Устранение дублирующих параллельных запросов (In-flight deduplication)
        let fetchPromise = inFlightProfileFetches.join(profileKey);
        // Итог пишем в лог только у запроса, который реально запустил скрапер,
        // иначе присоединившиеся (API_DEDUP) дублируют строки API_RESULT/API_TRANSIENT.
        const ownsFetch = !fetchPromise;
        if (!fetchPromise) {
          // Память выше - своя у каждого сервера Cloudflare. Посетители из разных стран попадают на разные
          // серверы, поэтому раньше один и тот же профиль иногда скачивался двумя браузерами одновременно.
          // Блокировка в D1 общая: если профиль уже качает другой сервер - ждём его результат в кеше.
          const gotLock = await db.tryLock(lockScope, "scrape_lock", SCRAPE_LOCK_TTL_MS).catch(() => true);
          releaseLock = gotLock;
          if (!gotLock) {
            await logSystem(env, "info", "api", `[API_DEDUP] @${username} уже скачивается другим сервером - ждём результат`);
            const shared = await waitForSharedProfile(db, username, lockScope);
            if (shared) {
              markJoined(request, env.EXPERIMENT_REQUEST_METRICS === "1");
              trackLatency(isAdmin, apiTrack.cls);
              if (shared.notFound || shared.status === "user_not_found") {
                return Response.json({ ok: false, cached: true, status: "user_not_found", error: "Профиль не найден в Threads" }, { status: 404, headers: { "cache-control": "no-store" } });
              }
              const sharedPosts = Array.isArray(shared.posts) ? shared.posts.filter((p: any) => !p.author || String(p.author).toLowerCase().replace(/^@/,"") === username) : [];
              return Response.json({ ok: true, cached: true, ...shared, posts: sharedPosts }, { headers: { "cache-control": "no-store" } });
            }
            // Чужая загрузка не дала результата за отведённое время - качаем сами
          }
          await logSystem(env, "info", "api", `[API_FETCH] Запуск скрапера для @${username} (аккаунтов доступно: ${counts.alive})`);
          fetchPromise = inFlightProfileFetches.run(profileKey, () =>
            fetchProfileWithPosts(env, username, 20, { webFirstScreen: true, freeWeb, manual,
              ...(env.EXPERIMENT_REQUEST_METRICS === "1" ? {onHttpFirst: observation => markHttpFirst(request, observation)} : {}) }));
        } else {
          markJoined(request, env.EXPERIMENT_REQUEST_METRICS === "1");
          ctx.waitUntil(logSystem(env, "info", "api", `[API_DEDUP] Запрос @${username} подключен к текущему скраперу`).catch(()=>{}));
        }

        const fetched = await fetchPromise;
        // Время первой загрузки профиля без серверного кеша (HTTP или браузер).
        if (!isAdmin) {
          ctx.waitUntil(trackScrape(env, "profile", fetched.status, fetched.data?.posts?.length || 0, Date.now() - reqStart, `@${username}`, fetched.error || "").catch(() => {}));
        }
        if (ownsFetch) await logSystem(env, "info", "api", `[API_RESULT] @${username}: status=${fetched.status}, постов=${fetched.data?.posts?.length || 0}`);
        if (fetched.status === "ok" && fetched.data) {
          if (env.STORE_ENABLED === "1" && ownsFetch) await clearStoreAuthorRestriction(env.DB,username,reqStart);
          if (Array.isArray(fetched.data.posts)) {
            fetched.data.posts = fetched.data.posts.filter((p: any) => !p.author || p.author.toLowerCase() === username);
          }
          if(economy&&isAdmin)await db.deleteCache(username,"web_profile",-1);
          await db.setCache(username, "web_profile", fetched.data);
          if (fetched.data.posts?.length) {
            // Страница профиля теперь с содержимым (сохранённая копия) - сообщаем Яндексу/Bing
            ctx.waitUntil(notifyProfileUpdated(env, username, url.hostname).catch(() => null));
          }
          const firstPage=freeWeb&&fetched.data.source==="http"&&fetched.data.posts.length>20
            ? {...fetched.data,posts:fetched.data.posts.slice(0,20),hasMore:true}:fetched.data;
          const res = Response.json({ ok: true, cached: false, ...firstPage }, {
            headers: {
              "cache-control": extendedWebProfileCache ? "no-store" : "public, max-age=600, s-maxage=900, stale-while-revalidate=1800",
            },
          });
          putEdgeCache(request, res, ctx, 900);
          return res;
        }

        if(fetched.status==="web_manual")return Response.json({ok:false,status:"web_manual"},{headers:{"cache-control":"private, no-store"}});
        if(fetched.status==="web_budget")return budgetResponse();
        if (fetched.status === "access_restricted") {
          if(economy)await rememberPrivate(db,username);
          if (env.STORE_ENABLED === "1") await markStoreAuthorRestricted(env.DB,username,Date.now());
          return Response.json({ok:false,status:fetched.status,error:"Это закрытый профиль."}, {status:403,headers:{"cache-control":"no-store"}});
        }
        if (fetched.status === "user_not_found") {
          if (env.STORE_ENABLED === "1") await markStoreAuthorRestricted(env.DB,username,Date.now());
          // Negative caching: кешируем "пользователь не найден" в D1 и на Edge
          await db.setCache(username, "web_profile", {
            notFound: true,
            status: "user_not_found",
            error: "Профиль не найден в Threads",
            profile: null,
            posts: [],
          });
          const res = Response.json({
            ok: false,
            cached: false,
            status: "user_not_found",
            error: "Профиль не найден в Threads",
          }, {
            status: 404,
            headers: {
              "cache-control": extendedWebProfileCache ? "no-store" : "public, max-age=120, s-maxage=120",
            },
          });
          putEdgeCache(request, res, ctx, 120);
          return res;
        }

        // Все остальные статусы (service_error, all_dead, browser_busy, no_posts...) -
        // это временные проблемы скрапера, а НЕ отсутствие профиля.
        // Их нельзя кешировать как 404, иначе пользователь застрянет на ложном "не найден".
        // Сообщения видны конечному пользователю, поэтому никаких внутренних деталей:
        // ни про "технические аккаунты", ни про cookies, ни про браузер, ни про бота.
        const transientMessage = fetched.status === "browser_busy"
          ? "Сервис сейчас обрабатывает другой запрос. Повторите попытку через 30 секунд."
          : "Не удалось получить данные из Threads. Повторите попытку через минуту.";
        if (ownsFetch) await logSystem(env, "warn", "api", `[API_TRANSIENT] @${username}: status=${fetched.status}, отрицательный кеш НЕ записан`);
        return Response.json({
          ok: false,
          status: fetched.status,
          error: transientMessage,
          retryAfter: 60,
        }, {
          status: 503,
          headers: {
            "cache-control": "no-store, max-age=0",
          },
        });
      } catch (err) {
        await logSystem(env, "error", "api", `[API_EXCEPTION] Ошибка сбора @${username}: ${err}`);
        return Response.json({ ok: false, status:"service_error", error:"Не удалось загрузить профиль. Попробуйте позже." }, { status: 500, headers:{"cache-control":"no-store"} });
      } finally {
        if (releaseLock) ctx.waitUntil(db.clearState(lockScope, "scrape_lock").catch(()=>{}));
      }
    }

    // API для комментариев поста
    const commentsMatch = url.pathname.match(/^\/api\/comments\/([A-Za-z0-9._]+)\/(\d+)$/);
    if (commentsMatch) {
      const username = commentsMatch[1].toLowerCase();
      const postIndex = Number(commentsMatch[2]);
      let refresh = url.searchParams.get("refresh") === "1";
      const cacheV2 = env.COMMENTS_CACHE_V2 === "1";
      // С pr74 сайт передаёт код поста: комментарии открываются прямо по ссылке поста
      const codeParam = url.searchParams.get("code") || "";
      const postCode = isPostCode(codeParam) ? codeParam : "";
      if (postCode && env.EXPERIMENT_REQUEST_METRICS === "1" && env.DB) await markCommentRepeat(request, env.DB, username, postCode).catch(() => {});
      // r=N - число ответов по счётчику поста (с pr86; раньше r=1 - «ответы есть»).
      // Нужно, чтобы отличать «собрано 1 из ~40» от успеха и не кэшировать неполный список надолго.
      const expectedReplies = parseExpectedReplies(url.searchParams.get("r"));
      const expectReplies = expectedReplies > 0;
      const cmtTarget = postCode ? `@${username}/post/${postCode}` : `@${username}#${postIndex}`;
      const cmtTrack = await trackSite("comments", "", `комментарии @${username}#${postIndex}`,username);
      const db = new Database(env);
      if(cmtTrack.cls.kind==="bulk")refresh=false;
      if (!cmtTrack.isAdmin && cmtTrack.cls.kind === "human") {
        ctx.waitUntil(db.logEvent(0, "web_comments", `${username}:${postIndex}`).catch(() => {}));
      }
      if (!refresh && !cacheV2) {
        const edgeHit = await matchEdgeCache(request);
        if (edgeHit) return edgeHit;
      }
      const cacheKey = postCode ? `${username}_cmtc_${postCode}` : `${username}_cmt_${postIndex}`;
      // Два компонента кодируются отдельно: ник и код могут содержать подчёркивания.
      const cacheV2Key = cacheV2 && postCode ? await commentToken("post",username,postCode) : "";
      if (!refresh && cacheV2 && postCode) {
        const saved = await db.cacheStale<CommentCacheEntry>(cacheV2Key, "comments_v2", 3 * 60 * 60_000).catch(() => null);
        if (saved?.data.kind === "invalid") {
          const restricted = saved.data.invalidStatus === "access_restricted";
          return Response.json({ok:false, status:restricted ? "access_restricted" : "post_not_found", error:restricted ? "Ответы ограничены автором" : "Пост не найден в Threads"},
            {status:restricted ? 403 : 404, headers:{"cache-control":"no-store"}});
        }
        if (saved && commentCacheUsable(saved.data, saved.ageMs, expectedReplies, env)) {
          trackLatency(cmtTrack.isAdmin, cmtTrack.cls);
          return Response.json(commentCacheBody({...saved.data, expected:Math.max(saved.data.expected || 0, expectedReplies)}), {headers:{"cache-control":"no-store"}});
        }
      }
      if (!refresh && !cacheV2) {
        const cached = await db.cache<Comment[]>(cacheKey, "comments");
        // Пустой список из кэша не отдаём: раньше однажды пустой ответ держался 30 минут
        if (cached && cached.length) {
          trackLatency(cmtTrack.isAdmin, cmtTrack.cls);
          const res = Response.json({ ok: true, cached: true, comments: cached }, {
            headers: {
              "cache-control": "public, max-age=900, s-maxage=1800, stale-while-revalidate=3600",
            },
          });
          putEdgeCache(request, res, ctx, 1800);
          return res;
        }
      }

      if(env.WEB_BROWSER_ECONOMY==="1"&&!cmtTrack.isAdmin&&cmtTrack.cls.kind!=="human")return cacheOnlyMiss();
      if (!env.BROWSER) {
        return Response.json({ ok: false, error: "Сервис временно недоступен. Повторите попытку позже." }, { status: 503, ...(cacheV2 ? {headers:{"cache-control":"no-store"}} : {}) });
      }

      const clientIp = request.headers.get("cf-connecting-ip") || "unknown";
      const { isPremium } = await checkPremiumUser(request, env);
      const isAuthAdmin = await verifyAdmin(request, env);
      if (!isAuthAdmin && !isPremium) {
        const rate = checkScraperRateLimit(clientIp + ":cmt", 25, 300_000);
        if (!rate.allowed) {
          return Response.json({
            ok: false,
            error: "Лимит запросов к комментариям превышен. Подождите пару минут или откройте пост в боте @threadsreaderbot.",
            retryAfter: rate.retryAfter,
          }, {
            status: 429,
            headers: {
              "Retry-After": String(rate.retryAfter),
              "cache-control": "no-store",
            },
          });
        }
      }

      let refreshUntil = 0;
      // Дополнительный эксперимент: межсерверный интервал только для ручного refresh по стабильному коду.
      if (cacheV2 && refresh && postCode && env.COMMENTS_REFRESH_COOLDOWN_SECONDS === "120") {
        const scope = await commentRefreshScope(username, postCode);
        const intervalMs = 120_000;
        const acquired = await db.tryLock(scope, "comment_refresh", intervalMs).catch(() => false);
        if (!acquired) {
          const when = Number(await db.state(scope, "comment_refresh").catch(() => "0")) || Date.now();
          const retryAfter = Math.max(1, Math.ceil((when + intervalMs - Date.now()) / 1000));
          const saved = await db.cacheStale<CommentCacheEntry>(cacheV2Key, "comments_v2", 3 * 60 * 60_000).catch(() => null);
          // Если известен запрет или удаление, таймер не должен скрывать это от другого клиента.
          if (saved?.data.kind === "invalid") {
            const restricted = saved.data.invalidStatus === "access_restricted";
            return Response.json({ok:false, status:restricted ? "access_restricted" : "post_not_found", error:restricted ? "Ответы ограничены автором" : "Пост не найден в Threads"},
              {status:restricted ? 403 : 404, headers:{"cache-control":"no-store"}});
          }
          if (saved && commentCacheUsable(saved.data, saved.ageMs, expectedReplies, env)) {
            return Response.json({...commentCacheBody({...saved.data, expected:Math.max(saved.data.expected || 0, expectedReplies)}), retryAfter}, {headers:{"cache-control":"no-store"}});
          }
          return Response.json({ok:false, status:"refresh_cooldown", error:"Обновление уже запрошено. Повторите позже.", retryAfter},
            {status:429, headers:{"cache-control":"no-store", "retry-after":String(retryAfter)}});
        }
        refreshUntil = Date.now() + intervalMs;
      }
      const commentFetchStartedAt = new Date().toISOString();
      try {
        // Объединяем только стабильный код поста; числовая позиция может измениться.
        // Права проверены до объединения, варианты и refresh остаются раздельными.
        const freeWeb=await freeWebRequest(request,env,isAuthAdmin||isPremium,username,true);
        const loadByCode = () => freeWeb
          ? fetchCommentsByCode(env,username,postCode,30,expectedReplies,"comments",cacheV2,true)
          : cacheV2
          ? fetchCommentsByCode(env, username, postCode, 30, expectedReplies, "comments", true)
          : fetchCommentsByCode(env, username, postCode, 30, expectedReplies);
        const flightKey = commentFlightKey({ username, code: postCode,
          replies: url.searchParams.get("r"), refresh: cacheV2 ? false : refresh,
          access: isAuthAdmin ? "admin" : isPremium || (env.WEB_BROWSER_ECONOMY==="1"&&!freeWeb) ? "premium" : "public",
          language: request.headers.get("accept-language") || "" });
        const flights = postCode && env.COMMENTS_SINGLEFLIGHT === "1" ? commentsFlightsFor(env) : null;
        const commentMode=await browserMode(env,freeWeb);
        const commentLimit=(reason="daily")=>{
          if(!isAuthAdmin)ctx.waitUntil(trackScrape(env,"comments","web_budget",0,Date.now()-reqStart).catch(()=>{}));
          return budgetResponse(reason);
        };
        if(commentMode==="blocked")return commentLimit();
        const day=moscowDay(Date.now());
        let quota="";
        if(commentMode==="economy"){
          const scope="eco:"+day+":"+await visitorId(request,env,day);
          // Keep the first slot compatible with pr166. Each acquisition is atomic.
          for(const slot of [scope,scope+":2",scope+":3"]){
            if(await db.tryLock(slot,"web_eco_comments",86400000)){quota=slot;break}
          }
          if(!quota)return commentLimit("comments");
        }
        const joinedFlight = !!flights?.has(flightKey);
        if (joinedFlight) markJoined(request, env.EXPERIMENT_REQUEST_METRICS === "1");
        const collect=async()=>postCode
          ? flights ? await flights.run(flightKey, loadByCode) : await loadByCode()
          : freeWeb ? await fetchComments(env, username, postIndex, 30, "comments",true) : await fetchComments(env, username, postIndex, 30);
        let fetched;
        try {
          fetched=await collect();
        } finally {
          if(quota && !fetched?.data?.length)await db.clearState(quota,"web_eco_comments").catch(()=>{});
        }
        if(fetched.status==="web_budget")return commentLimit();
        // Счётчик самого поста со страницы поста точнее числа из ленты (pr101: у цитат было «0 из ~71»)
        const realExpected = typeof (fetched as { expected?: number }).expected === "number" ? (fetched as { expected?: number }).expected as number : expectedReplies;
        // «Счётчик показывает ответы, а собрали 0» - отдельный статус, чтобы видеть это в админке
        const emptyButExpected = fetched.status === "ok" && !(fetched.data?.length) && realExpected > 0;
        // «Собрано 1 из ~40» - тоже не успех (pr86)
        const partial = fetched.status === "ok" && Boolean(fetched.data?.length) && Boolean((fetched as { partial?: boolean }).partial);
        const hiddenReplies = "repliesUnavailable" in fetched && fetched.repliesUnavailable === true;
        const trackStatus = hiddenReplies ? "replies_unavailable" : emptyButExpected ? "empty_but_replies" : partial ? "partial" : fetched.status;
        const trackError = hiddenReplies ? "Часть ответов недоступна в Threads" : emptyButExpected
          ? `Счётчик показывает ответы${realExpected > 1 ? ` (~${realExpected})` : ""}, собрано 0. ${fetched.error || ""}`.trim()
          : partial
            ? `Собрано ${fetched.data?.length || 0} из ~${realExpected} по счётчику. ${fetched.error || ""}`.trim()
            : (fetched.status === "ok" ? "" : (fetched.error || ""));
        const dump = (fetched as { dump?: CommentsDump }).dump;
        // Один сбор — одна запись scrape/диагностика, даже если его ожидали несколько клиентов.
        // Запросы и их задержки по-прежнему учитываются отдельно в experiment_request_v1.
        if (!joinedFlight && (emptyButExpected || partial) && dump) ctx.waitUntil(sendCommentsDump(env, dump).catch(() => {}));
        if (!joinedFlight && !isAuthAdmin) {
          ctx.waitUntil(trackScrape(env, "comments", trackStatus, fetched.data?.length || 0, Date.now() - reqStart, cmtTarget, trackError).catch(() => {}));
        }
        if (hiddenReplies) {
          return Response.json({ok:true,comments:fetched.data || [],repliesUnavailable:true,partial:!!fetched.data?.length,expected:realExpected}, {headers:{"cache-control":"no-store"}});
        }
        if (!joinedFlight && emptyButExpected) {
          ctx.waitUntil(logSystem(env, "warn", "scraper", `Комментарии ${cmtTarget}: счётчик показывает ответы, а собрано 0 (аккаунт ${fetched.account || "?"})`).catch(() => {}));
        }
        if (cacheV2) {
          const inaccessible = fetched.status === "post_not_found" || fetched.status === "user_not_found" || fetched.status === "access_restricted";
          if (postCode && inaccessible) {
            // Старый хороший результат не должен воскреснуть после установленного удаления.
            await db.setCommentCache(cacheV2Key, {kind:"invalid", invalidStatus:fetched.status}, commentFetchStartedAt, 0)
              .catch(() => db.deleteCache(cacheV2Key, "comments_v2").catch(() => {}));
            await db.deleteCache(cacheKey, "comments").catch(() => {});
            const authorToken = await commentToken("author", username);
            await db.invalidateAuthorCommentCopies(username,authorToken).catch(() => {});
          }
          if (fetched.status === "ok" && fetched.data) {
            const entry = classifyCommentCache(fetched);
            if (postCode && entry && commentCacheTtl(env, entry.kind) > 0) {
              await db.setCommentCache(cacheV2Key, entry, commentFetchStartedAt, commentCacheTtl(env, "complete") * 1000).catch(() => {});
            }
            // Параллельный запрос мог обнаружить запрет после начала этого сбора.
            // Проверка уменьшает окно гонки, но не отзывает уже выданные ответы.
            if (postCode) {
              const current = await db.cacheStale<CommentCacheEntry>(cacheV2Key, "comments_v2", 3 * 60 * 60_000).catch(() => null);
              if (current?.data.kind === "invalid") {
                const restricted = current.data.invalidStatus === "access_restricted";
                return Response.json({ok:false, status:restricted ? "access_restricted" : "post_not_found", error:restricted ? "Ответы ограничены автором" : "Пост не найден в Threads"},
                  {status:restricted ? 403 : 404, headers:{"cache-control":"no-store"}});
              }
            }
            const retryAfter = refreshUntil ? Math.max(0, Math.ceil((refreshUntil - Date.now()) / 1000)) : 0;
            if (entry) return Response.json({...commentCacheBody(entry), cached:false, ...(retryAfter ? {retryAfter} : {})}, {headers:{"cache-control":"no-store"}});
            return Response.json({ok:true, cached:false, comments:fetched.data, unknown:true, ...(retryAfter ? {retryAfter} : {})}, {headers:{"cache-control":"no-store"}});
          }
        }
        if (fetched.status === "ok" && fetched.data && !fetched.data.length) {
          // Пустой результат не кешируем - следующая попытка снова пойдёт в Threads
          return Response.json({ ok: true, cached: false, comments: [], expected: realExpected > 0 }, { headers: { "cache-control": "no-store" } });
        }
        if (partial && fetched.data) {
          // Неполный список отдаём, но не кэшируем: следующий заход снова попробует собрать всё
          return Response.json({ ok: true, cached: false, comments: fetched.data, partial: true, expected: realExpected }, { headers: { "cache-control": "no-store" } });
        }
        if (fetched.status === "ok" && fetched.data) {
          await db.setCache(cacheKey, "comments", fetched.data);
          const res = Response.json({ ok: true, cached: false, comments: fetched.data }, {
            headers: {
              "cache-control": "public, max-age=900, s-maxage=1800, stale-while-revalidate=3600",
            },
          });
          putEdgeCache(request, res, ctx, 1800);
          return res;
        }
        // Ошибка - это НЕ «комментариев нет». Пользователю без внутренних деталей.
        const notFound = fetched.status === "post_not_found" || fetched.status === "user_not_found";
        const restricted = fetched.status === "access_restricted";
        return Response.json({
          ok: false,
          status: fetched.status,
          error: notFound ? "Пост не найден в Threads" : restricted ? "Ответы ограничены автором" : "Не удалось загрузить комментарии из Threads",
          retryAfter: notFound || restricted ? undefined : 30,
        }, { status: notFound ? 404 : restricted ? 403 : 503, headers: { "cache-control": "no-store" } });
      } catch (err) {
        if (!isAuthAdmin) {
          ctx.waitUntil(trackScrape(env, "comments", "exception", 0, Date.now() - reqStart, cmtTarget, String(err)).catch(() => {}));
        }
        return Response.json({ ok: false, status: "service_error", error: "Не удалось загрузить комментарии из Threads" }, { status: 500, headers: { "cache-control": "no-store" } });
      }
    }

    // API для отправки формы поддержки с сайта
    if (url.pathname === "/api/support" && request.method === "POST") {
      try {
        const body = await request.json<any>().catch(() => ({}));
        const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
        const rawContact = typeof body.contact === "string" ? body.contact.trim().slice(0, 100) : "";
        const rawPath = typeof body.path === "string" ? body.path.trim().slice(0, 100) : "";

        if (!rawMessage || rawMessage.length < 3) {
          return Response.json({ ok: false, error: "Сообщение слишком короткое" }, { status: 400 });
        }

        const ip = request.headers.get("cf-connecting-ip") || "unknown";
        const countryCode = (request.headers.get("cf-ipcountry") || (request as any).cf?.country || "").toUpperCase();

        const db = new Database(env);
        const ticketId = await db.createTicket(
          0,
          rawContact || "web_guest",
          `[${countryCode || "GLOBAL"}] [${rawPath || "/"}] ${rawMessage}`,
          "web_support"
        );
        ctx.waitUntil(db.logEvent(0, "web_support", rawContact || "anonymous").catch(() => {}));

        // Отправка в Telegram всем администраторам
        if (env.TELEGRAM_TOKEN) {
          const tg = new Telegram(env.TELEGRAM_TOKEN);
          const aids = adminIds(env);
          const contactEsc = rawContact ? esc(rawContact) : "Не указан (без ответа)";
          const textLines = [
            `<b>[WEB SUPPORT] Новое обращение #${ticketId}</b>`,
            "",
            `<b>Контакты:</b> ${contactEsc}`,
            `<b>Страна / IP:</b> ${countryCode || "unknown"} (<code>${esc(ip)}</code>)`,
            rawPath ? `<b>Страница:</b> <code>${esc(rawPath)}</code>` : "",
            "",
            `<b>Вопрос:</b>`,
            esc(rawMessage.slice(0, 2500))
          ].filter(Boolean).join("\n");

          let replyKb: any = { inline_keyboard: [[{ text: "✅ Закрыть без ответа", callback_data: `ticket:close:${ticketId}` }]] };
          const tgMatch = rawContact.match(/^(?:@|https?:\/\/t\.me\/)?([A-Za-z0-9_]{4,32})$/);
          if (tgMatch) {
            replyKb = {
              inline_keyboard: [
                [{ text: `Написать @${tgMatch[1]}`, url: `https://t.me/${tgMatch[1]}` }],
                [{ text: "✅ Закрыть без ответа", callback_data: `ticket:close:${ticketId}` }]
              ]
            };
          }

          for (const aid of aids) {
            ctx.waitUntil(tg.sendMessage(aid, textLines, replyKb).catch(() => {}));
          }
        }

        return Response.json({ ok: true, ticketId });
      } catch (err: any) {
        console.error("Support request failed",err);
        return Response.json({ ok: false, error:"Не удалось отправить сообщение. Попробуйте позже." }, { status: 500 });
      }
    }

    return renderNotFoundPage(lang, url.origin);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // www.<домен> -> основной домен (иначе Google видит две копии сайта)
    const hostRedirect = canonicalHostRedirect(request, env);
    if (hostRedirect) return hostRedirect;
    // Дополнительные метрики не влияют на ответ и не сохраняют содержимое.
    const startedAt = Date.now();
    const path=new URL(request.url).pathname;
    const store=env.STORE_ENABLED==="1";
    if(store && path.startsWith("/store/"))return storeApi(request,env,await verifyAdmin(request,env));
    const profileApi=path.startsWith("/api/profile/");
    const commentsApi=/^\/api\/comments\/[a-zA-Z0-9._]+\/\d+$/.test(path);
    const gate=store && env.STORE_LIMITS==="1";
    const personalHome=!!request.headers.get("cookie")?.includes("__Host-commerce=") &&
      ["/","/index.html","/en","/en/","/donate"].includes(path);
    const protectedRoute=store && (personalHome||profileApi||commentsApi||/^\/(?:@|profile\/|user\/|u\/)/.test(path)||path.includes("/post/"));
    if(protectedRoute)isolateStoreRequest(request);
    const legacy=async()=>{
      const u=new URL(request.url);
      const token=u.searchParams.get("auth")||request.headers.get("cookie")?.match(/(?:^|;\s*)threads_auth=([A-Za-z0-9._]+)/)?.[1];
      const uid=token && await verifyAuthToken(token,env.SITE_AUTH_SECRET||env.WEBHOOK_SECRET);
      return !!uid && await new Database(env).hasSubscription(uid)
    }
    const load=()=>{
      const work=handleFetch(request,env,ctx);
      // Keep cleanup and cache writes alive if the reader navigates away mid-scrape.
      if(env.WEB_BROWSER_ECONOMY==="1"&&(profileApi||commentsApi))ctx.waitUntil(work.then(()=>{},()=>{}));
      return work;
    }
    let response:Response;
    if(gate && commentsApi && !(await legacy()) && (await offers(env)).some(p=>p==="day"||p==="premium")){
      response=await limitedComments(request,env,load)
    }else if(gate && profileApi && (await offers(env)).some(p=>p==="history"||p==="day"||p==="premium")){
      const name=decodeURIComponent(path.slice("/api/profile/".length)).replace(/^@/,"").toLowerCase()
      const owner=await account(request,env.DB)
      const allowed=await legacy()||(await rights(env.DB,owner,name)).history
      const q=new URL(request.url).searchParams;
      const more=q.get("more")==="1";
      const have=more?Math.max(0,Math.min(MORE_POSTS_MAX,parseInt(q.get("have")||"0",10)||0)):0;
      const base=COMMERCE_POLICY.freePosts;
      // Only an explicit click after the free preview can spend a balance.
      const spend=!allowed && owner && have>=base;
      const depth=spend?Math.min(MORE_POSTS_MAX,have+COMMERCE_POLICY.bonusPosts):base;
      if(!allowed)limitedProfiles.set(request,depth);
      const result=await load()
      if(!allowed && result.ok){
        const body=await result.json<any>()
        if(body.ok && Array.isArray(body.posts)){
          const posts=body.posts;
          if(spend){
            const {count,reading}=await readExtras(env.DB,owner,name,posts.slice(have,depth));
            // Never return unseen, unmetered posts if the client spoofs its offset.
            body.offset=have;
            body.posts=posts.slice(have,have+count);
            body.reading=reading;
            const hidden=posts.length>have+count;
            if(hidden){body.hasMore=true;body.endReached=false}
            if(hidden && count<Math.min(depth,posts.length)-have){
              if(!count)return storeJson({ok:false,offer:"history",reading},402)
              body.historyAvailable=true;
            }
            if(have+count>=MORE_POSTS_MAX)body.hasMore=false;
          }else if(posts.length>base){
            body.posts=posts.slice(0,base);body.hasMore=true;body.endReached=false;
            if(more && !owner && have>=base)return storeJson({ok:false,error:"session_required"},401);
          }
          if(!spend && owner && posts.length>=base)body.reading=(await readExtras(env.DB,owner)).reading;
        }
        response=storeJson(body)
      }else response=result
    }else response=await load()
    if(protectedRoute){
      response=new Response(response.body,response)
      response.headers.set("cache-control","private, no-store")
    }
    if (env.EXPERIMENT_REQUEST_METRICS === "1") {
      ctx.waitUntil(makeRequestMetric(request, response, startedAt, env.VERSION || "unknown")
        .then(metric => writeRequestMetric(env, metric)).catch(() => {}));
    }
    // Счётчик Яндекс Метрики во все HTML-страницы сайта (кроме админки и /stats), если задан YANDEX_METRIKA_ID
    return withMetrika(request, env, response);
  },

  async queue(batch: MessageBatch<TelegramUpdate>, env: Env) {
    for (const message of batch.messages) {
      const update = message.body;
      const existing = await env.DB
        .prepare("SELECT status, updated_at FROM processed_updates WHERE update_id=?")
        .bind(update.update_id)
        .first<{ status: string; updated_at: string }>();
      if (existing?.status === "done") { message.ack(); continue; }
      if (existing?.status === "processing") {
        // Повторная доставка того же update, пока браузер ещё работает — не шлём второй «⏳».
        message.ack();
        continue;
      }
      await env.DB
        .prepare("INSERT INTO processed_updates VALUES(?,'processing',?) ON CONFLICT(update_id) DO UPDATE SET status='processing',updated_at=excluded.updated_at")
        .bind(update.update_id, new Date().toISOString())
        .run();
      try {
        await new Bot(env).update(update);
        if (adminIds(env).includes(fromIdOf(update))) await syncMaintenance(env).catch(() => {});
        await env.DB
          .prepare("UPDATE processed_updates SET status='done',updated_at=? WHERE update_id=?")
          .bind(new Date().toISOString(), update.update_id)
          .run();
        message.ack();
      } catch (error) {
        if (await handleChatUnavailable(env, update, error)) {
          // Повтор ничего не даст (чат закрыт для бота), а повторно занял бы браузер
          await env.DB
            .prepare("UPDATE processed_updates SET status='done',updated_at=? WHERE update_id=?")
            .bind(new Date().toISOString(), update.update_id)
            .run();
          message.ack();
          continue;
        }
        await env.DB
          .prepare("DELETE FROM processed_updates WHERE update_id=?")
          .bind(update.update_id)
          .run();
        await notifyError(env, error);
        message.retry();
      }
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if(controller.cron==="*/5 * * * *"){
      if(env.STORE_ENABLED==="1")ctx.waitUntil(runStore(env).then(() =>
        new Database(env).setState("store","store_cron_ok",String(Date.now())).catch(()=>console.warn("Store cron timestamp unavailable"))
      ))
      return
    }
    if(env.STORE_ENABLED==="1")ctx.waitUntil(cleanStore(env.DB))
    // Техническая очистка + самодиагностика аккаунтов каждые 6 часов.
    ctx.waitUntil(
      (async () => {
        const db = new Database(env);
        await db.cleanup();
        await env.DB.prepare("DELETE FROM behavior_pages WHERE started<?").bind(Date.now()-14*86400000).run().catch(()=>{});
        // Заглушка: на случай, если смена состояния прошла мимо (например, аккаунты правили прямо в D1)
        await syncMaintenance(env).catch(() => {});
        // IndexNow: после деплоя новой версии - главные страницы (один раз на версию)
        await notifyAfterDeploy(env, env.VERSION || "").catch((e) => console.error("IndexNow:", e));
        const stats = await db.accountStats() as Array<{ name: string; is_alive: number; cookies: string }>;
        const issues: string[] = [];
        for (const a of stats) {
          const d = diagnoseAccountCookies(a.name, Boolean(a.is_alive), String(a.cookies || ""));
          if (d.issues.length) {
            issues.push(`${d.isAlive ? "🟢" : "🔴"} <b>${d.name}</b>: ${d.issues.join("; ")}`);
          }
        }
        if (issues.length) {
          const tg = new Telegram(env.TELEGRAM_TOKEN);
          const value = `🩺 <b>Самодиагностика аккаунтов</b>\n\n${issues.join("\n")}`;
          await Promise.all(
            adminIds(env).map(id => tg.sendMessage(id, value).catch(() => {})),
          );
        }

        // АВТОПРОДЛЕНИЕ СЕССИЙ (Keep-Alive) - главный механизм, заменяющий ручной заход в каждый аккаунт.
        // Meta продлевает срок жизни sessionid при каждом успешном обращении, поэтому регулярный
        // "прогрев" удерживает сессию живой неделями. Проверяет и продлевает за один проход браузера.
        try {
          if (env.BROWSER) {
            const intervalHours = Number(env.KEEPALIVE_HOURS || 12);
            const stale = await db.accountsStaleForKeepAlive(intervalHours, KEEPALIVE_BATCH);
            if (stale.length) {
              await logSystem(env, "info", "keepalive", `Автопродление сессий: ${stale.length} акк. не обновлялись дольше ${intervalHours}ч (${stale.join(", ")})`);
              const failed: string[] = [];
              const okList: string[] = [];
              for (const name of stale) {
                try {
                  const res = await refreshAccountCookies(env, name);
                  if (res.ok) okList.push(name);
                  else failed.push(`${name} - ${res.message}`);
                } catch (e) {
                  failed.push(`${name} - ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`);
                }
                await sleep(2000);
              }
              await logSystem(env, "info", "keepalive", `Автопродление завершено: успешно ${okList.length} (${okList.join(", ") || "-"}), с ошибкой ${failed.length}`);

              if (failed.length) {
                // Алерт сразу, не дожидаясь суточной сводки: чем раньше залиты свежие куки,
                // тем меньше шансов, что Meta убьёт сессию безвозвратно.
                const tg = new Telegram(env.TELEGRAM_TOKEN);
                const msg = `<b>Keep-Alive: сессии не продлены</b>\n\n- ${failed.join("\n- ")}\n\nПродлено успешно: ${okList.length}. По перечисленным аккаунтам нужен свежий экспорт cookies, иначе они отключатся и сайт начнёт отдавать ошибки.`;
                await Promise.all(
                  adminIds(env).map(id => tg.sendMessage(id, msg).catch(() => {})),
                );
              }
            }
          }
        } catch (keepAliveErr) {
          console.error("Keep-alive cron error:", keepAliveErr);
        }

        // Суточная сводка по состоянию аккаунтов. Без дополнительных запусков браузера:
        // берёт уже накопленные результаты автопродления и боевого скрапера.
        try {
          const lastDailyProbe = await db.state(0, "last_daily_probe");
          const oneDayAgo = Date.now() - 24 * 3600 * 1000;
          const lastTime = lastDailyProbe ? new Date(lastDailyProbe).getTime() : 0;
          if (lastTime < oneDayAgo) {
            await db.setState(0, "last_daily_probe", new Date().toISOString());
            const counts = await db.accountCounts();
            const deadNames = await db.deadAccountNames();
            await logSystem(env, "info", "cron", `Суточная сводка по аккаунтам: живых ${counts.alive} из ${counts.total}`);
            if (deadNames.length) {
              const tg = new Telegram(env.TELEGRAM_TOKEN);
              const msg = `<b>Суточная сводка по аккаунтам Threads</b>\n\nЖивых: ${counts.alive} из ${counts.total}\nТребуют свежие cookies:\n- ${deadNames.join("\n- ")}\n\nАвтопродление работает каждые ${Number(env.KEEPALIVE_HOURS || 12)}ч и само удерживает живые сессии. Перечисленные выше уже не продлеваются - по ним нужен ручной вход и новый экспорт.`;
              await Promise.all(
                adminIds(env).map(id => tg.sendMessage(id, msg).catch(() => {})),
              );
            }
          }
        } catch (probeErr) {
          console.error("Daily summary cron error:", probeErr);
        }

        // Ежедневная самодиагностика основных функций (посты, комментарии, HTTP-фолбэк, бот, база).
        // 09:00 МСК; отчёт - админам в Telegram и в админку (блок «Ежедневная диагностика»).
        try {
          const history = parseHistory(await db.state(0, "diag_history"));
          if (diagDue(controller?.scheduledTime || Date.now(), lastCronAt(history))) {
            const report = await runDiagnostics(env, "cron");
            await sendDiagToAdmins(env, report);
          }
        } catch (diagErr) {
          console.error("Daily diagnostics error:", diagErr);
        }

        // Анонимный мониторинг авторов (проверка новых постов)
        try {
          const authorsToPoll = await db.getTrackedAuthorsToPoll(4);
          if (authorsToPoll.length && env.BROWSER) {
            const tg = new Telegram(env.TELEGRAM_TOKEN);
            for (const item of authorsToPoll) {
              const fetched = await fetchProfileWithPosts(env, item.username, 3, { browserPurpose: "tracking" });
              if (fetched.status === "ok" && fetched.data?.posts?.length) {
                const newest = fetched.data.posts[0];
                const newPostId = String(newest.id || newest.date || newest.text.slice(0, 32));
                if (item.last_post_id && item.last_post_id !== newPostId) {
                  const subs = await db.getSubscribersForAuthor(item.username);
                  const webOrigin = env.SITE_URL || "https://threadsviewer.online";
                  const notifyMsg = `<b>[НОВЫЙ ПОСТ] @${item.username}</b>\n\n${esc(newest.text.slice(0, 3800))}\n\n<a href="${webOrigin}/@${item.username}">Открыть в веб-зеркале</a>`;
                  for (const sid of subs) {
                    await tg.sendMessage(sid, notifyMsg).catch(() => {});
                  }
                }
                await db.updateTrackedAuthor(item.username, newPostId, newest.text.slice(0, 100));
              }
            }
          }
        } catch (pollErr) {
          console.error("Tracking poll error:", pollErr);
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env, TelegramUpdate>;

/** r=N из запроса комментариев: число ответов по счётчику (r=1 в старых версиях клиента - «есть ответы») */
export function parseExpectedReplies(raw: string | null): number {
  const n = Number(String(raw || "").trim());
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 1_000_000) : 0;
}

/**
 * Сырые данные пустого/неполного сбора комментариев - файлом первому админу, не чаще раза в 6 часов.
 * По ним видно, в какой форме Threads отдал ответы, и можно поправить разбор.
 */
async function sendCommentsDump(env: Env, dump: CommentsDump): Promise<void> {
  const admin = adminIds(env)[0];
  if (!admin || !env.TELEGRAM_TOKEN) return;
  const db = new Database(env);
  if (!(await db.tryLock("diag", "cmt_dump", 6 * 3600_000))) return;
  const body = JSON.stringify({ version: env.VERSION || "", at: new Date().toISOString(), ...dump }, null, 1);
  const bytes = new TextEncoder().encode(body.length > 900_000 ? body.slice(0, 900_000) : body);
  await new Telegram(env.TELEGRAM_TOKEN).sendDocument(admin, bytes, `comments-${dump.code}-${dump.got}of${dump.expected}.json`);
}
