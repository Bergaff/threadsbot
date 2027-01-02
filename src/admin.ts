import {outcomeText,failureLevel} from "./economyReport";
import {behaviorAdmin} from "./behavior";
import {usageReport,renderUsageReport} from "./usageMetrics";
import {storeAdmin} from "./storeAdmin";
import { formatRequestSummary } from "./experimentMetrics";
import { formatBrowserBreakdown, formatBrowserLifecycle } from "./browserMetrics";
import { DIAG_USERNAME, parseHistory, parseReport, runDiagnostics, sendDiagToAdmins, type DiagHistoryItem, type DiagReport } from "./diagnostics";
import { adminPassword, type Env } from "./config";
import { Database, type SiteTruth } from "./db";
import { diagnoseAccountCookies, normalizeCookiesJson } from "./cookies";
import { probeAccount, refreshAccountCookies, resetAccountStatuses } from "./threads";
import { clearStatsAccess, setStatsAccess, statsAccessInfo } from "./statsPage";
import { getMaintenance, parseMode, setMaintenanceMode, type MaintenanceState } from "./maintenance";
import { createRollyPayment, makeOrderId, setRollyCallbackUrl } from "./rollypay";
import { ADS_MAX_EUR, ADS_MAX_RUB, ADS_MIN_EUR, ADS_MIN_RUB, ADS_PATH } from "./adsPay";
import { indexNowKey, parseIndexNowResult, siteHost, submitIndexNow, type IndexNowResult } from "./indexnow";

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * АДМИНСКАЯ АВТОРИЗАЦИЯ
 *
 * Раньше сессионная кука была равна btoa(пароль). Base64 - не шифрование: любой,
 * кто перехватил куку, декодировал её и получал пароль в открытом виде. Токен не
 * ротируется, отзыв невозможен, перебор пароля ничем не ограничен.
 *
 * Сейчас кука - это случайный непрозрачный токен, который живёт в D1 вместе со
 * сроком действия. Пароль из него не восстанавливается, выход действительно
 * отзывает сессию, а после нескольких неудачных попыток вход блокируется.
 */

/** Срок жизни одной админской сессии. */
const ADMIN_SESSION_TTL_MS = 12 * 3600_000;
export const ADMIN_SESSION_EXPIRED = "Сессия админки истекла (живёт 12 часов). Откройте /admin в новой вкладке, войдите и нажмите кнопку ещё раз - введённые данные на этой странице сохранятся.";
/** Сколько неудачных попыток входа допустимо до блокировки. */
const ADMIN_MAX_LOGIN_FAILS = 5;
/** На сколько блокируем вход после превышения лимита попыток. */
const ADMIN_LOCKOUT_MS = 15 * 60_000;

type AdminSessionMap = Record<string, string>;

function newAdminToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Читает карту сессий и сразу выбрасывает протухшие записи. */
async function loadAdminSessions(db: Database): Promise<AdminSessionMap> {
  const raw = await db.state(0, "admin_sessions").catch(() => null);
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const now = Date.now();
  const out: AdminSessionMap = {};
  for (const [token, exp] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof token !== "string" || token.length < 32) continue;
    const expMs = new Date(String(exp)).getTime();
    if (Number.isFinite(expMs) && expMs > now) out[token] = String(exp);
  }
  return out;
}

async function saveAdminSessions(db: Database, sessions: AdminSessionMap): Promise<void> {
  await db.setState(0, "admin_sessions", JSON.stringify(sessions));
}

/** Проверка защиты от перебора. Возвращает число оставшихся миллисекунд блокировки. */
async function adminLockoutRemaining(db: Database): Promise<number> {
  const raw = await db.state(0, "admin_login_fails").catch(() => null);
  if (!raw) return 0;
  let count = 0;
  let at = 0;
  try {
    const parsed = JSON.parse(raw) as { count?: unknown; at?: unknown };
    count = Number(parsed.count) || 0;
    at = Number(parsed.at) || 0;
  } catch {
    return 0;
  }
  if (count < ADMIN_MAX_LOGIN_FAILS) return 0;
  const left = at + ADMIN_LOCKOUT_MS - Date.now();
  return left > 0 ? left : 0;
}

async function registerAdminLoginFail(db: Database): Promise<void> {
  const raw = await db.state(0, "admin_login_fails").catch(() => null);
  let count = 0;
  let at = 0;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { count?: unknown; at?: unknown };
      count = Number(parsed.count) || 0;
      at = Number(parsed.at) || 0;
    } catch {
      count = 0;
      at = 0;
    }
  }
  // Окно счётчика сбрасывается, если предыдущие попытки были давно.
  if (!at || Date.now() - at > ADMIN_LOCKOUT_MS) {
    count = 0;
    at = Date.now();
  }
  await db.setState(0, "admin_login_fails", JSON.stringify({ count: count + 1, at }));
}

/**
 * Проверяет админскую сессию по случайному токену из D1.
 * Асинхронная: токен хранится в базе, а не выводится из пароля.
 */
export async function verifyAdmin(request: Request, env: Env): Promise<boolean> {
  const cookie = request.headers.get("cookie") || "";
  const match = cookie.match(/(?:^|;\s*)admin_session=([^;]+)/);
  if (!match) return false;
  const token = match[1].trim();
  if (token.length < 32) return false;
  const db = new Database(env);
  const sessions = await loadAdminSessions(db);
  const exp = sessions[token];
  if (!exp) return false;
  return new Date(exp).getTime() > Date.now();
}

export async function handleAdminRoute(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const db = new Database(env);

  // Login handler
  if (path === "/admin/login" && request.method === "POST") {
    const lockMs = await adminLockoutRemaining(db);
    if (lockMs > 0) {
      const mins = Math.ceil(lockMs / 60_000);
      return renderLoginPage(`Слишком много неудачных попыток. Повторите через ${mins} мин.`);
    }

    const formData = await request.formData().catch(() => null);
    const pwd = String(formData?.get("password") || "").trim();
    if (pwd && pwd === adminPassword(env)) {
      const sessions = await loadAdminSessions(db);
      const token = newAdminToken();
      sessions[token] = new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString();
      await saveAdminSessions(db, sessions);
      // Успешный вход обнуляет счётчик неудачных попыток.
      await db.clearState(0, "admin_login_fails").catch(() => {});

      const headers = new Headers();
      headers.set("Location", "/admin");
      headers.set(
        "Set-Cookie",
        `admin_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`
      );
      return new Response(null, { status: 302, headers });
    }

    await registerAdminLoginFail(db);
    return renderLoginPage(true);
  }

  // Logout handler
  if (path === "/admin/logout") {
    // Реально отзываем сессию, а не только стираем куку на клиенте.
    const cookie = request.headers.get("cookie") || "";
    const match = cookie.match(/(?:^|;\s*)admin_session=([^;]+)/);
    if (match) {
      const sessions = await loadAdminSessions(db);
      if (delete sessions[match[1].trim()]) {
        await saveAdminSessions(db, sessions).catch(() => {});
      }
    }
    const headers = new Headers();
    headers.set("Location", "/admin");
    headers.set("Set-Cookie", "admin_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
    return new Response(null, { status: 302, headers });
  }

  // Check auth
  if (!(await verifyAdmin(request, env))) {
    // Запросы fetch() со страницы админки ждут JSON. Раньше им уходила HTML-страница входа,
    // и форма показывала непонятное «Unexpected token '<'». Обычные переходы и формы (Accept: text/html) - как раньше.
    if (path.startsWith("/admin/api/") && !(request.headers.get("accept") || "").includes("text/html")) {
      return Response.json(
        { ok: false, error: ADMIN_SESSION_EXPIRED, sessionExpired: true },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }
    return renderLoginPage(false);
  }

  if(path==="/admin/behavior")return behaviorAdmin(request,env);
  if(path==="/admin/store" || path==="/admin/store/")return storeAdmin(request,env);
  // Admin API Action: Add Account JSON
  if (path === "/admin/api/account/add" && request.method === "POST") {
    try {
      const formData = await request.formData();
      let name = String(formData.get("name") || "").trim();
      let jsonContent = String(formData.get("json") || "").trim();
      const file = formData.get("file");

      if (file && typeof file === "object" && "text" in file && (file as File).size > 0) {
        jsonContent = await (file as File).text();
        if (!name) {
          name = (file as File).name.replace(/\.json$/i, "").replace(/\s+/g, "_");
        }
      }

      if (!name) name = "acc_" + Date.now();
      name = name.replace(/[^\w.-]/g, "_").slice(0, 64);

      if (!jsonContent) {
        return Response.json({ ok: false, error: "Не переданы cookies (JSON пуст)" }, { status: 400 });
      }

      const normalized = normalizeCookiesJson(jsonContent);
      if (!normalized.ok) {
        return Response.json({ ok: false, error: normalized.error }, { status: 400 });
      }

      const diagnosis = diagnoseAccountCookies(name, true, normalized.json);
      const isAlive = !diagnosis.missingKeys.includes("sessionid");
      await db.accountUpsert(name, normalized.json, isAlive, isAlive ? null : "Нет sessionid");

      return Response.json({
        ok: true,
        name,
        isAlive,
        cookieCount: diagnosis.cookieCount,
        expiry: diagnosis.expiresAt || null,
        issues: diagnosis.issues,
      });
    } catch (err) {
      return Response.json({ ok: false, error: String(err) }, { status: 500 });
    }
  }

  // Admin API Action: Bulk add accounts (массовая заливка куки, чтобы не заполнять форму на каждый аккаунт)
  if (path === "/admin/api/account/add-bulk" && request.method === "POST") {
    try {
      const formData = await request.formData();
      const raw = String(formData.get("bulk") || "").trim();
      if (!raw) return Response.json({ ok: false, error: "Пусто" }, { status: 400 });

      // Блоки разделяются строкой из трёх дефисов. Первая строка блока - имя, остальное - JSON.
      const chunks = raw.split(/^\s*---\s*$/m).map(c => c.trim()).filter(Boolean);
      const results: Array<{ name: string; ok: boolean; message: string; expiry?: number | null }> = [];

      for (const chunk of chunks) {
        const lines = chunk.split("\n");
        let name = "";
        let jsonLines = lines;
        const first = (lines[0] || "").trim();
        if (first && !first.startsWith("[") && !first.startsWith("{")) {
          name = first.replace(/[^\w.-]/g, "_").slice(0, 64);
          jsonLines = lines.slice(1);
        }
        if (!name) name = "acc_" + Date.now() + "_" + Math.floor(Math.random() * 1000);

        const jsonContent = jsonLines.join("\n").trim();
        if (!jsonContent) {
          results.push({ name, ok: false, message: "Нет JSON с cookies" });
          continue;
        }
        const normalized = normalizeCookiesJson(jsonContent);
        if (!normalized.ok) {
          results.push({ name, ok: false, message: normalized.error });
          continue;
        }
        const diagnosis = diagnoseAccountCookies(name, true, normalized.json);
        const isAlive = !diagnosis.missingKeys.includes("sessionid");
        await db.accountUpsert(name, normalized.json, isAlive, isAlive ? null : "Нет sessionid");
        results.push({
          name,
          ok: isAlive,
          message: isAlive
            ? `Сохранён, cookies: ${diagnosis.cookieCount}`
            : `Сохранён, но нет sessionid: ${diagnosis.issues.join("; ")}`,
          expiry: diagnosis.expiresAt,
        });
      }

      const okCount = results.filter(r => r.ok).length;
      return Response.json({ ok: okCount > 0, total: results.length, saved: okCount, results });
    } catch (err) {
      return Response.json({ ok: false, error: String(err) }, { status: 500 });
    }
  }

  // Admin API Action: Delete Account
  if (path === "/admin/api/account/delete" && request.method === "POST") {
    const name = url.searchParams.get("name") || "";
    if (name) await db.accountDelete(name);
    return Response.json({ ok: true });
  }

  // Admin API Action: Delete all dead accounts (pr105) - нерабочие сессии одной кнопкой
  if (path === "/admin/api/account/delete-dead" && request.method === "POST") {
    const names = await db.deadAccountList();
    for (const n of names) await db.accountDelete(n);
    return Response.json({ ok: true, deleted: names.length, names });
  }

  // pr108: RollyPay - прописать адрес вебхуков в кассе через API (без личного кабинета)
  if (path === "/admin/api/rollypay/callback" && request.method === "POST") {
    const site = (env.SITE_URL || url.origin).replace(/\/+$/, "");
    const callbackUrl = `${site}/api/payment/rollypay`;
    const r = await setRollyCallbackUrl(env, callbackUrl);
    return Response.json({ ...r, callbackUrl }, { status: r.ok ? 200 : 502 });
  }

  // pr108: RollyPay - тестовый (sandbox) платёж: проверка ключа, страницы оплаты и вебхука без реальных денег
  if (path === "/admin/api/rollypay/test" && request.method === "POST") {
    const kindRaw = url.searchParams.get("kind") || "";
    const kind = kindRaw === "ads" ? "ads" : "don";
    const eur = kindRaw === "don_eur";
    const site = (env.SITE_URL || url.origin).replace(/\/+$/, "");
    const amount = kind === "ads" ? 1000 : eur ? 1 : 100;
    const r = await createRollyPayment(env, {
      ...(eur ? { currency: "EUR" as const, method: "intl_card" } : {}),
      amount,
      orderId: makeOrderId(kind, amount),
      description: kind === "ads" ? "Реклама на threadsviewer.online: тест из админки" : "Добровольное пожертвование Threads Viewer (тест)",
      successUrl: kind === "ads" ? `${site}${ADS_PATH}/thanks?amount=${amount}` : `${site}/donate/thanks?amount=${amount}`,
      failUrl: kind === "ads" ? `${site}${ADS_PATH}/fail?amount=${amount}` : `${site}/donate/fail?amount=${amount}`,
      metadata: kind === "ads" ? { kind: "ads", for: "тест из админки", contact: "admin" } : { kind: "donation", lang: "ru" },
      test: true,
    });
    return Response.json(r, { status: r.ok ? 200 : 502 });
  }

  // Admin API Action: Reset all statuses
  if (path === "/admin/api/reset-statuses" && request.method === "POST") {
    const count = await resetAccountStatuses(env);
    return Response.json({ ok: true, resetCount: count });
  }

  // Admin API Action: Test / Probe Account
  if (path === "/admin/api/account/probe" && request.method === "POST") {
    const name = url.searchParams.get("name") || "";
    if (!name) return Response.json({ ok: false, error: "Не указано имя" }, { status: 400 });
    const res = await probeAccount(env, name);
    return Response.json(res);
  }

  // Admin API Action: Test / Probe ALL enabled accounts (реальная проверка сессий, а не флаг из базы)
  if (path === "/admin/api/account/probe-all" && request.method === "POST") {
    const names = await db.enabledAccountNames();
    if (!names.length) return Response.json({ ok: false, error: "Нет включённых аккаунтов" }, { status: 400 });
    const results: Array<{ name: string; ok: boolean; message: string }> = [];
    for (const name of names) {
      try {
        results.push(await probeAccount(env, name));
      } catch (err) {
        results.push({ name, ok: false, message: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
      }
      // Пауза между запусками браузера, чтобы не упереться в лимит Browser Rendering
      await new Promise(r => setTimeout(r, 2000));
    }
    const dead = results.filter(r => !r.ok).map(r => r.name);
    return Response.json({
      ok: dead.length === 0,
      total: results.length,
      alive: results.length - dead.length,
      dead,
      results,
    });
  }

  // Admin API Action: Refresh Account Cookies (Автопродление)
  if (path === "/admin/api/account/refresh" && request.method === "POST") {
    const name = url.searchParams.get("name") || "";
    if (!name) return Response.json({ ok: false, error: "Не указано имя" }, { status: 400 });
    const res = await refreshAccountCookies(env, name);
    return Response.json(res);
  }

  // Admin API Action: Refresh ALL alive accounts
  if (path === "/admin/api/account/refresh-all" && request.method === "POST") {
    const accounts = (await db.accountStats()) as any[];
    const alive = accounts.filter(a => a.is_alive);
    const results: any[] = [];
    for (const a of alive) {
      const res = await refreshAccountCookies(env, a.name);
      results.push(res);
    }
    return Response.json({ ok: true, results });
  }

  // Admin API Action: Export Account JSON
  if (path === "/admin/api/account/export") {
    const name = url.searchParams.get("name") || "";
    const acc = await db.accountCookie(name);
    if (!acc) return new Response("Account not found", { status: 404 });
    return new Response(acc.cookies, {
      headers: {
        "content-type": "application/json; charset=UTF-8",
        "content-disposition": `attachment; filename="${name}.json"`,
      },
    });
  }

  // Admin API Action: Get System Logs
  if (path === "/admin/api/logs" && request.method === "GET") {
    const logs = await db.getSystemLogs(40);
    return Response.json({ ok: true, logs });
  }

  // Admin API Action: Clear System Logs
  if (path === "/admin/api/logs/clear" && request.method === "POST") {
    await db.clearSystemLogs();
    return Response.json({ ok: true });
  }

  // Admin API Action: Clear Profile Cache
  if (path === "/admin/api/cache/clear" && request.method === "POST") {
    const user = (url.searchParams.get("username") || "").replace(/^@/, "").toLowerCase();
    if (user) {
      await db.deleteCache(user, "web_profile");
      await db.deleteCache(user, "text");
      await db.deleteCache(user, "img");
      return Response.json({ ok: true, cleared: user });
    }
    return Response.json({ ok: false, error: "Не указан username" }, { status: 400 });
  }

  // Admin API Action: Get Telegram Webhook Status
  if (path === "/admin/api/webhook/status") {
    try {
      if (!env.TELEGRAM_TOKEN) {
        return Response.json({ ok: false, error: "TELEGRAM_TOKEN is not configured" }, { status: 400 });
      }
      const tgRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getWebhookInfo`);
      const data = await tgRes.json<any>();
      const expectedUrl = `https://${env.SITE_DOMAIN || url.host}/telegram/${env.WEBHOOK_SECRET}`;
      return Response.json({
        ok: true,
        webhook: {...data.result,url:data.result?.url?.split("/telegram/")[0]+"/telegram/…"},
        expectedUrl:expectedUrl.split("/telegram/")[0]+"/telegram/…",
        matches: data.result?.url === expectedUrl,
      });
    } catch (err: any) {
      return Response.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
    }
  }

  // Admin API Action: Sync Telegram Webhook to Current Domain
  if (path === "/admin/api/webhook/sync" && request.method === "POST") {
    try {
      if (!env.TELEGRAM_TOKEN || !env.WEBHOOK_SECRET) {
        return Response.json({ ok: false, error: "TELEGRAM_TOKEN or WEBHOOK_SECRET missing" }, { status: 400 });
      }
      const targetUrl = `https://${env.SITE_DOMAIN || url.host}/telegram/${env.WEBHOOK_SECRET}`;
      const tgRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/setWebhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: targetUrl,
          secret_token: env.WEBHOOK_SECRET,
          allowed_updates: ["message", "callback_query", "pre_checkout_query"],
          drop_pending_updates: false,
        }),
      });
      const data = await tgRes.json<any>();
      return Response.json({ ok: Boolean(data.ok), targetUrl:targetUrl.split("/telegram/")[0]+"/telegram/…", result: data });
    } catch (err: any) {
      return Response.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
    }
  }

  // Ручной запуск ежедневной самодиагностики
  // Заглушка «технические неполадки»: авто / включить / выключить
  if (path === "/admin/api/maintenance" && request.method === "POST") {
    const form = await request.formData().catch(() => null);
    await setMaintenanceMode(env, parseMode(String(form?.get("mode") || "auto")));
    return new Response(null, { status: 303, headers: { Location: "/admin#maintenance" } });
  }

  if (path === "/admin/api/diag/run" && request.method === "POST") {
    const report = await runDiagnostics(env, "manual");
    const form = await request.formData().catch(() => null);
    if (String(form?.get("notify") || "") === "1") await sendDiagToAdmins(env, report);
    return new Response(null, { status: 303, headers: { Location: "/admin#diag" } });
  }

  // IndexNow вручную: главные страницы + профили с сохранённой копией (до 500)
  if (path === "/admin/api/indexnow/run" && request.method === "POST") {
    let profiles: string[] = [];
    try {
      const rows = await env.DB.prepare(
        "SELECT DISTINCT username FROM cache WHERE mode='web_profile' AND page=0 AND data NOT LIKE '%\"notFound\":true%' AND data NOT LIKE '%user_not_found%' ORDER BY cached_at DESC LIMIT 500"
      ).all<{ username: string }>();
      profiles = (rows.results || []).map((r) => String(r.username || "")).filter((u) => /^[a-z0-9._]{1,40}$/.test(u));
    } catch {}
    await submitIndexNow(env, ["/", "/en/", "/ru/", "/terms", "/privacy", ...profiles.map((u) => `/@${u}`)], "вручную из админки");
    return new Response(null, { status: 303, headers: { Location: "/admin#indexnow" } });
  }

  // Доступ к странице статистики для рекламодателей (/stats)
  if (path === "/admin/api/stats-access" && request.method === "POST") {
    const form = await request.formData().catch(() => null);
    const action = String(form?.get("action") || "save");
    let flash = "saved";
    if (action === "disable") {
      await clearStatsAccess(env);
      flash = "disabled";
    } else {
      const res = await setStatsAccess(env, String(form?.get("login") || ""), String(form?.get("password") || ""));
      flash = res.ok ? "saved" : `error:${res.error || "ошибка"}`;
    }
    return new Response(null, {
      status: 303,
      headers: { Location: `/admin?stats=${encodeURIComponent(flash)}#stats-access` },
    });
  }

  // Render Admin Dashboard HTML
  return await renderDashboardPage(env, db, url.searchParams.get("stats") || "");
}

const ADMIN_STYLES = `
  .truth-note { background: rgba(251,191,36,0.10); border: 1px solid rgba(251,191,36,0.45); color: #fbbf24; padding: 8px 12px; margin-bottom: 12px; font-size: 0.8rem; line-height: 1.45; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    --s: 180px;
    --c1: #161616;
    --c2: #242424;
    --c3: #1d1d1d;

    background: repeating-conic-gradient(
          from 30deg,
          #0000 0 120deg,
          var(--c3) 0 180deg
        )
        calc(0.5 * var(--s)) calc(0.5 * var(--s) * 0.577),
      repeating-conic-gradient(
        from 30deg,
        var(--c1) 0 60deg,
        var(--c2) 0 120deg,
        var(--c3) 0 180deg
      );
    background-size: var(--s) calc(var(--s) * 0.577);
    background-color: #161616;
    color: #e6e6e6;
    font-family: Arial, Helvetica, system-ui, sans-serif;
    line-height: 1.5;
    padding-bottom: 60px;
  }
  a { color: inherit; text-decoration: none; }

  .admin-header {
    background: #111111;
    border-bottom: 1px solid #2d2d2d;
    min-height: 52px;
    flex-wrap: wrap;
    gap: 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 16px;
    max-width: 980px;
    margin: 0 auto;
  }
  .admin-header-title {
    font-weight: 700;
    font-size: 1rem;
    color: #ffffff;
  }
  .admin-container {
    max-width: 980px;
    margin: 20px auto;
    padding: 0 12px;
  }

  .admin-card {
    background: #131313;
    border: 1px solid #2d2d2d;
    border-radius: 0;
    padding: 20px;
    margin-bottom: 16px;
  }
  .admin-card-title {
    font-size: 1.1rem;
    font-weight: 700;
    color: #ffffff;
    margin-bottom: 12px;
    border-bottom: 1px solid #242424;
    padding-bottom: 6px;
  }

  .stats-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .stat-item {
    background: #1a1a1a;
    border: 1px solid #2d2d2d;
    padding: 10px 12px;
  }
  .stat-label {
    font-size: 0.75rem;
    color: #888888;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .stat-value {
    font-size: 1.25rem;
    font-weight: 700;
    color: #ffffff;
    margin-top: 2px;
  }

  /* Table */
  .accounts-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.85rem;
    margin-top: 10px;
  }
  .accounts-table th, .accounts-table td {
    padding: 8px 10px;
    border: 1px solid #262626;
    text-align: left;
  }
  .accounts-table th {
    background: #1c1c1c;
    color: #999999;
    font-size: 0.75rem;
    text-transform: uppercase;
  }
  .status-badge-ok {
    color: #4ade80;
    font-weight: 700;
  }
  .status-badge-err {
    color: #f87171;
    font-weight: 700;
  }

  .btn-admin {
    background: #242424;
    border: 1px solid #3d3d3d;
    border-radius: 0;
    color: #ffffff;
    padding: 6px 12px;
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .btn-admin:hover {
    background: #2d2d2d;
    border-color: #555555;
  }
  .btn-admin-danger {
    background: #331414;
    border-color: #552222;
    color: #fca5a5;
  }
  .btn-admin-danger:hover {
    background: #441a1a;
  }
  .btn-admin-primary {
    background: #1f3a24;
    border-color: #2b5433;
    color: #86efac;
  }
  .btn-admin-primary:hover {
    background: #284c2f;
  }

  .form-group {
    margin-bottom: 12px;
  }
  .form-group label {
    display: block;
    font-size: 0.82rem;
    color: #888888;
    margin-bottom: 4px;
  }
  .form-group input, .form-group textarea {
    width: 100%;
    background: #1c1c1c;
    border: 1px solid #333333;
    border-radius: 0;
    color: #ffffff;
    padding: 8px 10px;
    font-size: 0.88rem;
    font-family: inherit;
    outline: none;
  }
  .form-group input:focus, .form-group textarea:focus {
    border-color: #666666;
  }

  .toast-box {
    position: fixed;
    top: 24px;
    left: 50%;
    transform: translateX(-50%);
    background: #1c1c1c;
    border: 1px solid #3d3d3d;
    box-shadow: 0 4px 12px rgba(0,0,0,0.5);
    border-radius: 0;
    color: #ffffff;
    font-size: 0.9rem;
    font-weight: 500;
    padding: 12px 22px;
    z-index: 10001;
    display: none;
    max-width: 90vw;
    text-align: center;
  }
  html[data-theme="light"] .toast-box {
    background: #e2dacd;
    border-color: #a89f91;
    color: #1a1a1a;
    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
  }

  .test-indicator {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 0.72rem;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 0;
    min-width: 26px;
    height: 22px;
    box-sizing: border-box;
    vertical-align: middle;
  }
  .test-indicator-ok {
    background: #14532d;
    color: #4ade80;
    border: 1px solid #16a34a;
  }
  .test-indicator-err {
    background: #7f1d1d;
    color: #fca5a5;
    border: 1px solid #dc2626;
  }
  .test-indicator-loading {
    background: #1e3a5f;
    color: #93c5fd;
    border: 1px solid #2563eb;
  }
  html[data-theme="light"] .test-indicator-ok {
    background: #dcfce7;
    color: #15803d;
    border-color: #86efac;
  }
  html[data-theme="light"] .test-indicator-err {
    background: #fee2e2;
    color: #b91c1c;
    border-color: #fca5a5;
  }
  html[data-theme="light"] .test-indicator-loading {
    background: #dbeafe;
    color: #1d4ed8;
    border-color: #93c5fd;
  }

  .scrape-table { --note:#b5b5b5; --restricted:#bfc6ce; --warning:#fbbf24; --failure:#f87171; }
  html[data-theme="light"] .scrape-table { --note:#554d43; --restricted:#3f534e; --warning:#714307; --failure:#852a20; }
  .scrape-table summary { cursor:pointer; }
  #logsContainer { background:#0d0d0d; color:#d5d5d5; border:1px solid #222; }
  .log-time { color:#a3a3a3; margin-right:8px; }
  html[data-theme="light"] #logsContainer { background:#f3eee4; color:#302b24; border-color:#b5ab99; color-scheme:light; }
  html[data-theme="light"] .log-time { color:#655f55; }
  .log-line {
    padding: 3px 0;
    border-bottom: 1px solid #1c1c1c;
    word-break: break-word;
  }
  html[data-theme="light"] .log-line {
    border-bottom-color: #d8d0c2;
  }
  .log-badge {
    display: inline-block;
    padding: 1px 5px;
    font-size: 0.68rem;
    font-weight: 700;
    margin-right: 6px;
  }
  .log-badge-error { background: #7f1d1d; color: #fca5a5; }
  .log-badge-warn { background: #78350f; color: #fde68a; }
  .log-badge-info { background: #1e3a5f; color: #93c5fd; }
  .log-badge-bot { background: #581c87; color: #d8b4fe; }
  .log-badge-user { background: #065f46; color: #a7f3d0; }
  html[data-theme="light"] .log-badge-error { background: #fee2e2; color: #b91c1c; }
  html[data-theme="light"] .log-badge-warn { background: #fef3c7; color: #b45309; }
  html[data-theme="light"] .log-badge-info { background: #d8dfd5; color: #304c4c; }
  html[data-theme="light"] .log-badge-bot { background: #f3e8ff; color: #7e22ce; }
  html[data-theme="light"] .log-badge-user { background: #dcfce7; color: #15803d; }

  /* Light Theme (Warm Matte Beige) */
  html[data-theme="light"] body {
    --s: 180px;
    --c1: #d3cbbe;
    --c2: #c6bdad;
    --c3: #ccc4b5;
    background: repeating-conic-gradient(
          from 30deg,
          #0000 0 120deg,
          var(--c3) 0 180deg
        )
        calc(0.5 * var(--s)) calc(0.5 * var(--s) * 0.577),
      repeating-conic-gradient(
        from 30deg,
        var(--c1) 0 60deg,
        var(--c2) 0 120deg,
        var(--c3) 0 180deg
      );
    background-size: var(--s) calc(var(--s) * 0.577);
    background-color: #d3cbbe;
    color: #24201a;
  }
  html[data-theme="light"] .admin-header {
    background: #dbd3c5;
    border-bottom: 1px solid #b5ab99;
  }
  html[data-theme="light"] .admin-header-title {
    color: #201c17;
  }
  html[data-theme="light"] .admin-card {
    background: #dbd3c5;
    border: 1px solid #b5ab99;
    color: #24201a;
  }
  html[data-theme="light"] .admin-card-title {
    color: #201c17;
    border-bottom: 1px solid #c7bead;
  }
  html[data-theme="light"] .stat-item {
    background: #d4ccbe;
    border: 1px solid #b5ab99;
  }
  html[data-theme="light"] .stat-value {
    color: #201c17;
  }
  html[data-theme="light"] .accounts-table th {
    background: #cec5b5;
    border-bottom: 1px solid #b5ab99;
    color: #3d372c;
  }
  html[data-theme="light"] .accounts-table td {
    border-bottom: 1px solid #c7bead;
    color: #26211a;
  }
  html[data-theme="light"] .accounts-table tr:hover {
    background: #d4ccbe;
  }
  html[data-theme="light"] .btn-admin {
    background: #cec5b5;
    border: 1px solid #aba08d;
    color: #24201a;
  }
  html[data-theme="light"] .btn-admin:hover {
    background: #c3b9a7;
    border-color: #8c826f;
  }
  html[data-theme="light"] .form-group input,
  html[data-theme="light"] .form-group textarea {
    background: #e6dfd2;
    border: 1px solid #b5ab99;
    color: #24201a;
  }
`;

function renderLoginPage(isError: boolean | string = false): Response {
  // Принимаем либо булев флаг (прежнее поведение), либо готовый текст сообщения.
  const errorText =
    typeof isError === "string" && isError.trim()
      ? isError.trim()
      : isError
        ? "Неверный пароль администратора"
        : "";
  const html = `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="referrer" content="no-referrer">
  <title>Вход в панель администратора</title>
  <script>
    (function(){
      var t = localStorage.getItem('threads_theme');
      if (t === 'light' || (!t && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches)) {
        document.documentElement.setAttribute('data-theme', 'light');
      }
    })();
  </script>
  <style>${ADMIN_STYLES}</style>
</head>
<body>
  <div style="max-width: 360px; margin: 80px auto; padding: 24px; background: #131313; border: 1px solid #2d2d2d;">
    <h2 style="font-size: 1.2rem; color: #fff; margin-bottom: 14px;">Панель администратора</h2>
    ${errorText ? `<div style="background: #331515; border: 1px solid #552222; color: #fca5a5; padding: 8px; font-size: 0.82rem; margin-bottom: 12px;">${esc(errorText)}</div>` : ""}
    <form action="/admin/login" method="POST">
      <div class="form-group">
        <label for="password">Пароль (ADMIN_PASSWORD):</label>
        <input type="password" id="password" name="password" required autofocus />
      </div>
      <button type="submit" class="btn-admin" style="width: 100%; justify-content: center; padding: 8px;">Войти</button>
    </form>
    <div style="margin-top: 14px; text-align: center;">
      <a href="/" style="font-size: 0.78rem; color: #777;">Вернуться на сайт</a>
    </div>
  </div>
</body>
</html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=UTF-8" } });
}

const COUNTRY_INFO: Record<string, { name: string }> = {
  RU: { name: "Россия" },
  KG: { name: "Киргизия" },
  TW: { name: "Тайвань" },
  HK: { name: "Гонконг" },
  SG: { name: "Сингапур" },
  CN: { name: "Китай" },
  AZ: { name: "Азербайджан" },
  MD: { name: "Молдова" },
  LV: { name: "Латвия" },
  LT: { name: "Литва" },
  EE: { name: "Эстония" },
  TJ: { name: "Таджикистан" },
  AE: { name: "ОАЭ" },
  TH: { name: "Таиланд" },
  VN: { name: "Вьетнам" },
  ID: { name: "Индонезия" },
  MX: { name: "Мексика" },
  CZ: { name: "Чехия" },
  RS: { name: "Сербия" },
  CY: { name: "Кипр" },
  ME: { name: "Черногория" },
  PT: { name: "Португалия" },
  IE: { name: "Ирландия" },
  CH: { name: "Швейцария" },
  AT: { name: "Австрия" },
  XX: { name: "Не определена" },
  BY: { name: "Беларусь" },
  KZ: { name: "Казахстан" },
  UA: { name: "Украина" },
  US: { name: "США" },
  DE: { name: "Германия" },
  TR: { name: "Турция" },
  KR: { name: "Южная Корея" },
  CA: { name: "Канада" },
  NL: { name: "Нидерланды" },
  FR: { name: "Франция" },
  GB: { name: "Великобритания" },
  ES: { name: "Испания" },
  IT: { name: "Италия" },
  PL: { name: "Польша" },
  UZ: { name: "Узбекистан" },
  GE: { name: "Грузия" },
  AM: { name: "Армения" },
  IL: { name: "Израиль" },
  FI: { name: "Финляндия" },
  SE: { name: "Швеция" },
  BR: { name: "Бразилия" },
  IN: { name: "Индия" },
  JP: { name: "Япония" },
  AU: { name: "Австралия" },
};

/** Название страны по-русски для кодов, которых нет в COUNTRY_INFO (например IS - Исландия). */
export function countryNameRu(code: string): string {
  const c = String(code || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "T1") return "Не определена";
  try {
    return new (Intl as any).DisplayNames(["ru"], { type: "region" }).of(c) || c;
  } catch {
    return c;
  }
}

function renderCountryList(list: Array<{ country: string; count: number; percent: number }>) {
  if (!list.length) return '<div style="color:#777;font-size:0.82rem;padding:8px 0;">Данные пока собираются...</div>';
  return list.map(item => {
    const info = COUNTRY_INFO[item.country] || { name: countryNameRu(item.country) };
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #282828;font-size:0.84rem;">
        <span><b>${esc(info.name)}</b> <span style="color:#777;font-size:0.75rem;">(${esc(item.country)})</span></span>
        <span><b>${item.count}</b> <span style="color:#888;font-size:0.78rem;">(${item.percent}%)</span></span>
      </div>
    `;
  }).join('');
}

function renderBotList(list: Array<{ bot: string; count: number; percent: number }>) {
  if (!list.length) return '<div style="color:#777;font-size:0.82rem;padding:8px 0;">Пока нет зафиксированных обходов поисковиков...</div>';
  return list.map(item => {
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #282828;font-size:0.84rem;">
        <span><b style="color:#c084fc;">${esc(item.bot)}</b></span>
        <span><b>${item.count}</b> <span style="color:#888;font-size:0.78rem;">(${item.percent}%)</span></span>
      </div>
    `;
  }).join('');
}

const ROBOT_KIND_LABEL: Record<string, string> = {
  search: "Поисковики",
  preview: "Превью ссылок (мессенджеры)",
  ai: "ИИ-краулеры",
  script: "Скрипты / парсеры",
  monitor: "Мониторинг",
  bulk: "Предполагаемый массовый обход",
  other: "Прочие боты (не поисковики)",
};

/** Миллисекунды -> «1.2 сек». Нет данных -> прочерк (никаких подставных значений). */
/** Блок «IndexNow»: последняя отправка в Яндекс/Bing и кнопка ручной отправки. */
export function renderIndexNowSection(env: Env, r: IndexNowResult | null): string {
  const host = siteHost(env);
  const keyUrl = `https://${host}/${indexNowKey(env)}.txt`;
  const when = r ? new Date(r.at).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) : "";
  return `
    <section class="admin-card" id="indexnow">
      <div class="admin-card-title">IndexNow (Яндекс, Bing)</div>
      <div style="font-size:0.8rem;color:#999;margin-bottom:10px;line-height:1.5;">
        Сайт сам сообщает Яндексу о новых и обновлённых страницах: профиль после успешной загрузки (раз в сутки на профиль) и главные страницы после каждого деплоя. Google IndexNow не поддерживает. Файл ключа: <a href="${esc(keyUrl)}" target="_blank" rel="noopener" style="color:#93c5fd;">${esc(keyUrl)}</a>
      </div>
      ${r ? `<div style="font-size:0.85rem;line-height:1.6;">
        Последняя отправка: <b>${esc(when)}</b> МСК (${esc(r.reason)}), адресов: <b>${r.count}</b> -
        ${r.ok ? `<span style="color:#4ade80;">принято (HTTP ${r.status})</span>` : `<span style="color:#f87171;">ошибка${r.status ? ` HTTP ${r.status}` : ""}: ${esc(r.error || "")}</span>`}
        ${r.sample?.length ? `<div style="font-size:0.75rem;color:#777;word-break:break-all;">${r.sample.map((u) => esc(u)).join(", ")}${r.count > r.sample.length ? " ..." : ""}</div>` : ""}
      </div>` : `<div style="font-size:0.85rem;color:#888;">Отправок ещё не было.</div>`}
      <form method="POST" action="/admin/api/indexnow/run" style="margin-top:12px;" onsubmit="this.querySelector('button').disabled=true;">
        <button type="submit" class="btn-admin">Отправить сейчас (главная + профили с копией)</button>
      </form>
    </section>`;
}

/** Блок «Ежедневная диагностика»: последний отчёт, история, кнопка запуска. */
/** Касса RollyPay: настроена ли и последние события платежей (из вебхуков). */
export function renderRollySection(env: Env, rows: Array<{ data: string; ts: string }>): string {
  const keyOk = Boolean(String(env.ROLLYPAY_API_KEY || "").trim());
  const secretOk = Boolean(String(env.ROLLYPAY_SIGNING_SECRET || "").trim());
  const test = /^(1|true|yes)$/i.test(String(env.ROLLYPAY_TEST || ""));
  const site = (env.SITE_URL || "https://threadsviewer.online").replace(/\/+$/, "");
  const flag = (ok: boolean, yes: string, no: string) => `<span style="color:${ok ? "#4ade80" : "#f87171"};">${ok ? "✅ " + yes : "❌ " + no}</span>`;
  const time = (iso: string) => {
    try { return new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); } catch { return iso; }
  };
  const label: Record<string, string> = { created: "создан", processing: "оплачивается", paid: "✅ оплачен", expired: "истёк", canceled: "отменён", chargeback: "⚠️ чарджбек", refunded: "↩️ возврат" };
  const items = rows.map((r) => { try { return { ...JSON.parse(r.data), ts: r.ts }; } catch { return null; } }).filter(Boolean) as Array<{ p: string; o: string; s: string; a: number; c: string; t: number; k: string; ts: string }>;
  const paidBy = (cur: string) => items.filter((x) => x.s === "paid" && !x.t && String(x.c || "RUB").toUpperCase() === cur).reduce((sum, x) => sum + Number(x.a || 0), 0);
  const paid30 = paidBy("RUB");
  const paidEur = paidBy("EUR");
  const body = items.length
    ? `<div style="overflow-x:auto;"><table class="accounts-table">
        <thead><tr><th>Время (МСК)</th><th>Статус</th><th>Сумма</th><th>Что</th><th>Заказ</th></tr></thead>
        <tbody>${items.map((x) => `
          <tr>
            <td style="white-space:nowrap;">${esc(time(x.ts))}</td>
            <td style="white-space:nowrap;">${esc(label[x.s] || x.s)}${x.t ? ` <span style="color:#fbbf24;">ТЕСТ</span>` : ""}</td>
            <td style="white-space:nowrap;">${esc(x.a)} ${esc(x.c)}</td>
            <td>${x.k === "don" ? "пожертвование" : x.k === "sub" ? "подписка" : x.k === "ads" ? "реклама" : "-"}</td>
            <td style="font-size:0.72rem;color:#888;word-break:break-all;">${esc(x.o)}</td>
          </tr>`).join("")}</tbody>
      </table></div>
      <div style="font-size:0.78rem;color:#999;margin-top:8px;">Оплачено среди показанных событий (без тестовых): <b>${paid30.toFixed(2)} ₽</b>${paidEur ? ` + <b>${paidEur.toFixed(2)} €</b>` : ""}</div>`
    : `<div style="font-size:0.82rem;color:#888;">Платежей через кассу ещё не было.</div>`;
  return `
    <section class="admin-card" id="rollypay">
      <div class="admin-card-title">Касса RollyPay (карта / СБП)</div>
      <div style="font-size:0.82rem;line-height:1.7;margin-bottom:10px;">
        API-ключ: ${flag(keyOk, "задан", "не задан - на сайте заглушка вместо оплаты картой")}<br>
        Секрет подписи вебхуков: ${flag(secretOk, "задан", "не задан - вебхуки отклоняются (503)")}<br>
        Режим: ${test ? `<span style="color:#fbbf24;">тестовый (sandbox), реальные деньги не списываются</span>` : "боевой"}<br>
        Адрес для вебхуков в кабинете RollyPay: <code>${esc(site)}/api/payment/rollypay</code>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        <button type="button" class="btn-admin" onclick="rollyAction(this, 'callback')"${keyOk ? "" : " disabled"}>Прописать адрес вебхуков в кассе</button>
        <button type="button" class="btn-admin" onclick="rollyAction(this, 'test', 'don')"${keyOk ? "" : " disabled"}>Тестовый платёж: пожертвование 100 ₽</button>
        <button type="button" class="btn-admin" onclick="rollyAction(this, 'test', 'ads')"${keyOk ? "" : " disabled"}>Тестовый платёж: реклама 1000 ₽</button>
        <button type="button" class="btn-admin" onclick="rollyAction(this, 'test', 'don_eur')"${keyOk ? "" : " disabled"}>Тестовый платёж: €1 иностранной картой</button>
      </div>
      <div style="font-size:0.76rem;color:#888;margin:-4px 0 12px;">Тестовые платежи - без реальных денег: на странице оплаты будет кнопка «Симулировать успешную оплату», после неё в боте придёт уведомление с пометкой [ТЕСТ], а в таблице ниже появится строка «ТЕСТ».</div>
      <div style="border-top:1px solid #2a2a2a;padding-top:12px;margin-bottom:12px;">
        <div style="font-weight:700;font-size:0.86rem;margin-bottom:6px;">Ссылка на оплату рекламы (скрытая страница, на сайте ссылок нет)</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <input id="adsLinkAmount" type="number" min="1" step="1" placeholder="Сумма" style="width:110px;padding:8px;">
          <select id="adsLinkCur" style="padding:8px;"><option value="rub">₽ (карта РФ / СБП)</option><option value="eur">€ (иностранная карта)</option></select>
          <input id="adsLinkFor" type="text" maxlength="120" placeholder="За что (например: баннер 7 дней)" style="flex:1;min-width:200px;padding:8px;">
          <label style="font-size:0.8rem;"><input id="adsLinkEn" type="checkbox"> EN</label>
          <button type="button" class="btn-admin" onclick="makeAdsLink()">Сделать ссылку</button>
        </div>
        <input id="adsLinkOut" type="text" readonly onclick="this.select()" placeholder="${esc(site)}${ADS_PATH}?amount=..." style="width:100%;margin-top:8px;padding:8px;box-sizing:border-box;">
      </div>
      ${body}
      <script>
        function rollyAction(btn, action, kind) {
          btn.disabled = true;
          var w = action === 'test' ? window.open('about:blank', '_blank') : null;
          fetch('/admin/api/rollypay/' + action + (kind ? '?kind=' + kind : ''), { method: 'POST' })
            .then(function(r) { return r.json(); })
            .then(function(d) {
              btn.disabled = false;
              if (action === 'test') {
                if (d.ok && d.payUrl) { if (w) w.location.href = d.payUrl; else window.open(d.payUrl, '_blank'); showToast('Тестовый платёж создан, ключ работает', 3000); }
                else { if (w) w.close(); showToast('Ошибка RollyPay: ' + (d.error || 'нет ответа'), 8000); }
              } else {
                showToast(d.ok ? ('Адрес вебхуков прописан: ' + d.callbackUrl) : ('Не получилось: ' + (d.error || 'нет ответа') + '. Укажите адрес в кабинете RollyPay вручную.'), 8000);
              }
            })
            .catch(function(e) { btn.disabled = false; if (w) w.close(); showToast('Ошибка: ' + e, 6000); });
        }
        function makeAdsLink() {
          var a = Math.round(Number(document.getElementById('adsLinkAmount').value || 0));
          var eur = document.getElementById('adsLinkCur').value === 'eur';
          if (eur ? !(a >= ${ADS_MIN_EUR} && a <= ${ADS_MAX_EUR}) : !(a >= ${ADS_MIN_RUB} && a <= ${ADS_MAX_RUB})) { showToast(eur ? 'Сумма от ${ADS_MIN_EUR} до ${ADS_MAX_EUR} €' : 'Сумма от ${ADS_MIN_RUB} до ${ADS_MAX_RUB} ₽', 3000); return; }
          var f = (document.getElementById('adsLinkFor').value || '').trim();
          var link = '${esc(site)}${ADS_PATH}?amount=' + a + (eur ? '&cur=eur' : '') + (f ? '&for=' + encodeURIComponent(f) : '') + (document.getElementById('adsLinkEn').checked ? '&lang=en' : '');
          var out = document.getElementById('adsLinkOut');
          out.value = link; out.select();
          if (navigator.clipboard) navigator.clipboard.writeText(link).then(function() { showToast('Ссылка скопирована', 2000); }).catch(function() {});
        }
      </script>
    </section>`;
}

export function renderDiagSection(r: DiagReport | null, history: DiagHistoryItem[]): string {
  const icon: Record<string, string> = { ok: "✅", warn: "⚠️", fail: "❌", skip: "⏭" };
  const color: Record<string, string> = { ok: "#4ade80", warn: "#fbbf24", fail: "#f87171", skip: "#888" };
  const time = (iso: string) => {
    try { return new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); } catch { return iso; }
  };
  const rows = r ? r.checks.map((c) => `
    <tr>
      <td style="white-space:nowrap;">${icon[c.status] || ""} ${esc(c.name)}</td>
      <td style="color:${color[c.status] || "#ccc"};word-break:break-word;white-space:pre-line;">${esc(c.detail)}</td>
      <td style="text-align:right;white-space:nowrap;color:#888;">${c.ms ? fmtMs(c.ms) : "-"}</td>
    </tr>`).join("") : "";
  const hist = history.slice(0, 14).map((h) =>
    `<span title="${esc(h.fails.join(", ") || "без ошибок")}" style="display:inline-block;margin:2px 6px 2px 0;font-size:0.76rem;color:${h.ok ? "#4ade80" : "#f87171"};">${h.ok ? "✅" : "❌"} ${esc(time(h.at))}${h.trigger === "manual" ? " (вручную)" : ""}</span>`
  ).join("");
  return `
    <section class="admin-card" id="diag">
      <div class="admin-card-title">Ежедневная диагностика</div>
      <div style="font-size:0.8rem;color:#999;margin-bottom:10px;line-height:1.5;">
        Каждый день в 09:00 МСК реально проверяет загрузку постов и комментариев через браузер (на @${esc(DIAG_USERNAME)}), HTTP-фолбэк, бота, базу и аккаунты, плюс сводку ошибок у людей за 24ч. Отчёт приходит админам в Telegram.
      </div>
      ${r ? `
        <div style="font-size:0.85rem;margin-bottom:8px;">Последний прогон: <b>${esc(time(r.at))}</b> МСК ${r.trigger === "manual" ? "(вручную)" : "(по расписанию)"} - ${r.ok ? `<span style="color:#4ade80;">всё основное работает</span>` : `<span style="color:#f87171;">есть проблемы</span>`}</div>
        <div style="overflow-x:auto;"><table class="accounts-table">
          <thead><tr><th>Проверка</th><th>Результат</th><th style="text-align:right;">Время</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>` : `<div style="font-size:0.85rem;color:#888;">Диагностика ещё не запускалась.</div>`}
      ${hist ? `<div style="margin-top:10px;">${hist}</div>` : ""}
      <form method="POST" action="/admin/api/diag/run" style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;" onsubmit="this.querySelector('button').disabled=true;this.querySelector('button').innerText='Проверяю... (до 2 минут)';">
        <button type="submit" class="btn-admin">Запустить сейчас</button>
        <label style="font-size:0.8rem;color:#aaa;"><input type="checkbox" name="notify" value="1"> прислать отчёт в Telegram</label>
      </form>
    </section>`;
}

/** Понятные названия статусов скрапера для админки */
export const SCRAPE_STATUS_LABEL: Record<string, string> = {
  access_restricted: "Профиль закрыт или доступ ограничен",
  replies_unavailable: "Threads ограничил доступ к ответам",
  service_error: "Сбой: аккаунты не смогли открыть страницу",
  browser_busy: "Браузер Cloudflare занят (лимит параллельных сессий)",
  all_dead: "Нет живых аккаунтов-скраперов",
  session_expired: "Сессия аккаунта истекла",
  no_posts: "Профиль открылся, но постов нет",
  user_not_found: "Профиль не найден",
  post_not_found: "Пост не найден (удалён или скрыт)",
  empty_but_replies: "Счётчик показывает ответы, а комментариев собрано 0",
  partial: "Собрано заметно меньше комментариев, чем по счётчику",
  exception: "Исключение в коде",
};
const SCRAPE_KIND_LABEL: Record<string, string> = { profile: "Профиль", more: "Загрузить ещё", comments: "Комментарии", diag: "Диагностика" };

/** Ошибки скрапера за 24ч: группы по виду + последние случаи. */
export function renderScrapeErrors(t: Pick<SiteTruth, "scrapeErrors" | "scrapeErrorGroups">): string {
  if (!t.scrapeErrors.length) {
    return `<div style="font-size:0.82rem;color:#4ade80;margin-top:10px;">Ошибок за 24ч нет.</div>`;
  }
  const time = (iso: string) => {
    try { return new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); } catch { return iso; }
  };
  const label = (s: string) => SCRAPE_STATUS_LABEL[s] || s;
  const color = (s: string) => (s === "user_not_found" || s === "post_not_found" || s === "access_restricted" || s === "replies_unavailable" ? "var(--restricted)" : ["browser_busy","partial","empty_but_replies","no_posts"].includes(s) ? "var(--warning)" : "var(--failure)");
  const details = (error?:string) => {
    if (!error) return "";
    const text=esc(error);
    return `<div style="color:var(--note);font-size:0.78rem;margin-top:3px;overflow-wrap:anywhere;">${error.length>150 ? `<details><summary>Подробности</summary>${text}</details>` : text}</div>`;
  };
  const groups = t.scrapeErrorGroups.map((g) => `
    <tr>
      <td style="white-space:nowrap;">${esc(SCRAPE_KIND_LABEL[g.kind] || g.kind)}</td>
      <td style="color:${color(g.status)};">${esc(label(g.status))}${details(g.error)}</td>
      <td style="text-align:right;font-weight:700;">${g.count}</td>
      <td style="white-space:nowrap;color:var(--note);font-size:0.75rem;">${esc(time(g.lastTs))}<br>${esc(g.lastTarget)}</td>
    </tr>`).join("");
  const recent = t.scrapeErrors.slice(0, 20).map((e) => `
    <tr>
      <td style="white-space:nowrap;color:var(--note);">${esc(time(e.ts))}</td>
      <td style="white-space:nowrap;">${esc(SCRAPE_KIND_LABEL[e.kind] || e.kind)}</td>
      <td style="word-break:break-all;">${esc(e.target || "-")}</td>
      <td style="color:${color(e.status)};">${esc(label(e.status))}${details(e.error)}</td>
      <td style="text-align:right;white-space:nowrap;color:var(--note);">${fmtMs(e.ms)}</td>
    </tr>`).join("");
  return `
    <div style="margin-top:14px;">
      <div class="stat-label" style="font-weight:700;color:#f87171;margin-bottom:6px;">Что за ошибки (24ч) · сбои и ограничения доступа</div>
      <div style="overflow-x:auto;"><table class="accounts-table scrape-table">
        <thead><tr><th>Где</th><th>Ошибка</th><th style="text-align:right;">Раз</th><th>Последняя (МСК)</th></tr></thead>
        <tbody>${groups}</tbody>
      </table></div>
      <details style="margin-top:10px;">
        <summary style="cursor:pointer;font-size:0.82rem;color:#aaa;">Последние случаи (${Math.min(20, t.scrapeErrors.length)})</summary>
        <div style="overflow-x:auto;margin-top:6px;"><table class="accounts-table scrape-table">
          <thead><tr><th>Время (МСК)</th><th>Где</th><th>Что открывали</th><th>Ошибка</th><th style="text-align:right;">Длилось</th></tr></thead>
          <tbody>${recent}</tbody>
        </table></div>
      </details>
      <div style="font-size:0.72rem;color:#777;margin-top:6px;">Серым - «не найдено» (профиль или пост действительно отсутствует, это не сбой). Подробный текст ошибок пишется с версии pr74; более ранние записи - без текста.</div>
    </div>`;
}

function fmtMs(ms: number, count = 1): string {
  if (!count || !(ms > 0)) return "-";
  const sec = ms / 1000;
  return (sec < 1 ? sec.toFixed(2) : sec < 10 ? sec.toFixed(1) : Math.round(sec).toString()) + " сек";
}
function pct(part: number, total: number): string {
  return total > 0 ? `${Math.round((part / total) * 100)}%` : "-";
}
function statBox(label: string, value: string, hint = "", color = ""): string {
  return `<div class="stat-item"><div class="stat-label">${label}</div><div class="stat-value"${color ? ` style="color:${color};"` : ""}>${value}</div>${hint ? `<div style="font-size:0.72rem;color:#888;margin-top:4px;line-height:1.35;">${hint}</div>` : ""}</div>`;
}

function renderTruthSections(env: Env, t: SiteTruth, analytics: any, retention: any): string {
  const sinceStr = t.since ? new Date(t.since).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) : null;
  const partialNote = (() => {
    if (!t.since) return `<div class="truth-note">Новая статистика начнёт копиться после деплоя pr65. Старые счётчики были неточными, поэтому здесь они не используются.</div>`;
    const hours = (Date.now() - new Date(t.since).getTime()) / 3_600_000;
    return hours < 24
      ? `<div class="truth-note">Новая статистика собирается с ${esc(sinceStr || "")} (МСК): прошло ${hours.toFixed(1)} ч. из 24, поэтому цифры «за 24ч» пока неполные.</div>`
      : "";
  })();

  const humans = t.pv.total;
  const scr = t.scrape.profile || { total: 0, ok: 0, notFound: 0, failed: 0, posts: 0, ms: { count: 0, median: 0, p95: 0, max: 0 } };
  const more = t.scrape.more || { total: 0, ok: 0, notFound: 0, failed: 0, posts: 0, ms: { count: 0, median: 0, p95: 0, max: 0 } };
  const cmt = t.scrape.comments || { total: 0, ok: 0, notFound: 0, failed: 0, posts: 0, ms: { count: 0, median: 0, p95: 0, max: 0 } };

  const robotsByKind = Object.entries(t.robots24h.byKind).sort((a, b) => b[1] - a[1])
    .map(([k, c]) => `<div>- ${esc(ROBOT_KIND_LABEL[k] || k)}: <b>${c}</b></div>`).join("") || "<div>- нет</div>";
  const robotsTop = t.robots24h.top.length
    ? t.robots24h.top.map(r => `
      <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #282828;font-size:0.84rem;">
        <span><b style="color:#c084fc;">${esc(r.name)}</b> <span style="color:#777;font-size:0.72rem;">${esc(ROBOT_KIND_LABEL[r.kind] || r.kind)}</span></span>
        <span><b>${r.count}</b> <span style="color:#888;font-size:0.78rem;">(${pct(r.count, t.robots24h.total)})</span></span>
      </div>`).join("")
    : '<div style="color:#777;font-size:0.82rem;padding:8px 0;">Нет данных</div>';
  const dcTop = t.dcTop.length
    ? t.dcTop.map(d => `<div>- ${esc(d.name)}: ${d.count}</div>`).join("")
    : "<div>- нет</div>";

  const dailyRows = t.daily.length ? t.daily.map(d => {
    const noNew = d.pv === 0 && d.robots === 0 && d.uv === 0;
    const cell = (v: number) => noNew && d.legacyWeb > 0 ? '<span style="color:#666;">до pr65</span>' : String(v);
    return `<tr>
      <td><b>${esc(d.day)}</b></td>
      <td>${d.tgRequests} <span style="color:#777;font-size:0.75rem;">(${d.tgUsers} чел.)</span></td>
      <td>${cell(d.uv)}</td>
      <td>${cell(d.js)}</td>
      <td>${cell(d.pv)}</td>
      <td>${cell(d.robots)}</td>
      <td style="color:#666;">${d.legacyWeb || "-"}</td>
    </tr>`;
  }).join("") : '<tr><td colspan="7" style="text-align:center;color:#777;padding:12px;">Пока нет данных за 7 дней</td></tr>';

  return `
    <section class="admin-card">
      <div class="admin-card-title">Сайт за 24ч: люди и роботы (честные цифры)</div>
      ${partialNote}
      <div class="stats-grid" style="grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));">
        <div class="stat-item" style="border-left: 3px solid #3b82f6;">
          <div class="stat-label" style="font-weight:700;color:#3b82f6;">Люди на сайте</div>
          <div class="stat-value">${t.uv24h} <span style="font-size:0.85rem;color:#888;">уник. посетителей</span></div>
          <div style="font-size:0.78rem;color:#888;margin-top:6px;line-height:1.5;">
            <div>- Подтвердили браузер (выполнили JS): <b style="color:#4ade80;">${t.js24h}</b> (${pct(t.js24h, t.uv24h)})</div>
            <div>- Просмотров страниц: <b>${humans}</b> (главная ${t.pv.home}, профили ${t.pv.profile}, посты ${t.pv.post})</div>
            <div>- Страниц на посетителя: ${t.uv24h ? (humans / t.uv24h).toFixed(1) : "-"}</div>
            <div>- Через VPN / дата-центры: ${t.dc24h} просмотров (${pct(t.dc24h, humans)})</div>
          </div>
        </div>
        <div class="stat-item" style="border-left: 3px solid #0ea5e9;">
          <div class="stat-label" style="font-weight:700;color:#38bdf8;">Что делали люди</div>
          <div class="stat-value">${t.api24h + t.more24h + t.comments24h} <span style="font-size:0.85rem;color:#888;">запросов данных</span></div>
          <div style="font-size:0.78rem;color:#888;margin-top:6px;line-height:1.5;">
            <div>- Лента профиля (API): ${t.api24h}, обработано без ответа из серверного кэша: ${scr.total} (HTTP или браузер)</div>
            <div>- «Загрузить ещё посты»: ${t.more24h}</div>
            <div>- Открытий комментариев: ${t.comments24h}</div>
          </div>
        </div>
        <div class="stat-item" style="border-left: 3px solid #a855f7;">
          <div class="stat-label" style="font-weight:700;color:#c084fc;">Роботы и предполагаемый массовый обход</div>
          <div style="font-size:0.8rem;opacity:0.8">Для сетей дата-центров и VPN после 20 разных профилей за 5 минут учитываем последующие запросы отдельно. Оценка действует в пределах одного экземпляра Worker.</div>
          <div class="stat-value">${t.robots24h.total} <span style="font-size:0.85rem;color:#888;">запросов</span></div>
          <div style="font-size:0.78rem;color:#888;margin-top:6px;line-height:1.5;">${robotsByKind}</div>
        </div>
        <div class="stat-item" style="border-left: 3px solid #22c55e;">
          <div class="stat-label" style="font-weight:700;color:#22c55e;">Telegram-бот (@${esc(env.BOT_USERNAME || "threadsreaderbot")})</div>
          <div class="stat-value">${analytics.botRequests} <span style="font-size:0.85rem;color:#888;">запросов</span></div>
          <div style="font-size:0.78rem;color:#888;margin-top:6px;line-height:1.5;">
            <div>- Активных пользователей: ${analytics.dau} (7 дней: ${analytics.active7d})</div>
            <div>- Новых (/start): ${analytics.newUsers}</div>
            <div>- Заблокировали бота (7 дней): ${Number((analytics as any).blocked7d || 0)}</div>
            <div>- Текст: ${analytics.text}, фото: ${analytics.img}, комментарии: ${analytics.comments}</div>
            <div>- Упёрлись в бесплатный лимит: ${analytics.exhausted}</div>
          </div>
        </div>
      </div>
      <div style="font-size:0.74rem;color:#777;margin-top:8px;line-height:1.5;">
        Уникальный посетитель - суточный обезличенный хеш IP+браузера (сам IP не хранится). Учитываются и ответы из Edge-кэша.
        «Подтвердили браузер» - страница выполнила JavaScript и отправила сигнал: так не делают превью мессенджеров и большинство парсеров.
        Посетители через VPN считаются людьми, но показаны отдельно.
      </div>
    </section>

    <section class="admin-card">
      <div class="admin-card-title">Скрапер Threads за 24ч: сколько работает и как часто ошибается</div>
      <div class="stats-grid">
        ${statBox("Первая загрузка профиля", `${scr.total}`, `${outcomeText(scr)}`, failureLevel(scr)==="fail"?"var(--failure)":failureLevel(scr)==="warn"?"var(--warning)":"")}
        ${statBox("Ожидание человека (медиана)", fmtMs(scr.ms.median, scr.ms.count), `p95: ${fmtMs(scr.ms.p95, scr.ms.count)}, макс: ${fmtMs(scr.ms.max, scr.ms.count)}`)}
        ${statBox("Постов за загрузку (в среднем)", scr.ok ? (scr.posts / scr.ok).toFixed(1) : "-", "цель - 20")}
        ${statBox("«Загрузить ещё» (без серверного кэша)", `${more.total}`, `${outcomeText(more)} · медиана ${fmtMs(more.ms.median, more.ms.count)}`, failureLevel(more)==="fail"?"var(--failure)":failureLevel(more)==="warn"?"var(--warning)":"")}
        ${statBox("Комментарии через браузер", `${cmt.total}`, `${outcomeText(cmt)} · медиана ${fmtMs(cmt.ms.median, cmt.ms.count)}`, failureLevel(cmt)==="fail"?"var(--failure)":failureLevel(cmt)==="warn"?"var(--warning)":"")}
      </div>
      ${renderScrapeErrors(t)}
      <div style="font-size:0.74rem;color:#777;margin-top:6px;line-height:1.5;">
        Загрузки профиля могут выполняться как через HTTP, так и через браузер; запросы из серверного кэша сюда не входят. Время - от запроса пользователя до ответа сервера.
      </div>
    </section>

    <section class="admin-card">
      <div class="admin-card-title">Скорость ответа</div>
      <div class="stats-grid">
        ${statBox("Сайт: серверное время ответа (24ч)", fmtMs(t.webMs.median, t.webMs.count), `p95: ${fmtMs(t.webMs.p95, t.webMs.count)}, макс: ${fmtMs(t.webMs.max, t.webMs.count)}, замеров: ${t.webMs.count}`, "#4ade80")}
        ${statBox("Сайт: первая загрузка (HTTP или браузер)", fmtMs(scr.ms.median, scr.ms.count), `p95: ${fmtMs(scr.ms.p95, scr.ms.count)}, замеров: ${scr.ms.count}`, "#fbbf24")}
        ${statBox("Telegram-бот: медиана (24ч)", fmtMs(t.botMs24h.median, t.botMs24h.count), `p95: ${fmtMs(t.botMs24h.p95, t.botMs24h.count)}, макс: ${fmtMs(t.botMs24h.max, t.botMs24h.count)}, замеров: ${t.botMs24h.count}`)}
        ${statBox("Telegram-бот: медиана (7д)", fmtMs(t.botMs7d.median, t.botMs7d.count), `p95: ${fmtMs(t.botMs7d.p95, t.botMs7d.count)}, замеров: ${t.botMs7d.count}`)}
      </div>
      <div style="font-size:0.74rem;color:#777;margin-top:6px;line-height:1.5;">
        Медиана - половина запросов быстрее этого значения; p95 - 95% запросов быстрее. В отличие от среднего, один долгий запрос эти цифры не искажает.
        Сайт: замеренные ответы страниц и API без Edge-кэша; обработка профиля может идти через HTTP или браузер.
      </div>
    </section>

    <section class="admin-card">
      <div class="admin-card-title">По дням (7 дней, даты по UTC)</div>
      <div style="overflow-x:auto;">
        <table class="accounts-table">
          <thead>
            <tr>
              <th>Дата</th>
              <th>Telegram: запросов</th>
              <th>Сайт: уник. посетителей</th>
              <th>Подтвердили браузер</th>
              <th>Просмотров страниц</th>
              <th>Роботы</th>
              <th title="Старый счётчик до pr65: складывал страницы и API, не видел Edge-кэш">Старый счётчик</th>
            </tr>
          </thead>
          <tbody>${dailyRows}</tbody>
        </table>
      </div>
    </section>

    <section class="admin-card">
      <div class="admin-card-title">География и роботы</div>
      <div class="stats-grid" style="grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));">
        <div class="stat-item">
          <div class="stat-label" style="font-weight:700;color:#60a5fa;margin-bottom:8px;">Люди за 24ч (${t.geoTotal24h} просмотров страниц)</div>
          ${renderCountryList(t.geo24h)}
        </div>
        <div class="stat-item">
          <div class="stat-label" style="font-weight:700;color:#93c5fd;margin-bottom:8px;">Люди за 7 дней (${t.geoTotal7d} просмотров страниц)</div>
          ${renderCountryList(t.geo7d)}
        </div>
        <div class="stat-item">
          <div class="stat-label" style="font-weight:700;color:#c084fc;margin-bottom:8px;">Роботы за 24ч (${t.robots24h.total})</div>
          ${robotsTop}
          <div style="font-size:0.74rem;color:#888;margin-top:8px;">VPN / дата-центры у людей:</div>
          <div style="font-size:0.74rem;color:#888;line-height:1.5;">${dcTop}</div>
        </div>
      </div>
    </section>

    <section class="admin-card">
      <div class="admin-card-title">Повторные запросы в Telegram-боте (за всё время)</div>
      <div class="stats-grid">
        ${statBox("Пользователей с запросами", String(retention.totalUsers))}
        ${statBox("Вернулись (2+ запроса)", `${retention.repeatUsers} <span style="font-size:0.85rem;color:#888;">(${retention.repeatPercent}%)</span>`, "", "#22c55e")}
        ${statBox("Второй запрос в течение 2 мин", `${retention.immediate}`, "почти всегда та же сессия: листают того же автора")}
        ${statBox("Вернулись через 1-24 ч", `${retention.withinDay}`)}
        ${statBox("Вернулись через сутки и позже", `${retention.laterDays}`, "настоящий возврат аудитории", "#fbbf24")}
      </div>
      <div style="font-size:0.74rem;color:#777;margin-top:6px;">Только Telegram-бот: у сайта нет аккаунтов, поэтому возвраты посетителей сайта по-честному посчитать нельзя.</div>
    </section>
  `;
}

async function renderDashboardPage(env: Env, db: Database, statsFlash = ""): Promise<Response> {
  const reportNow = Date.now();
  const [counts, stats, system, analytics, retention, truth, statsAccess, diagRaw, diagHistRaw, rollyRows, indexNowRaw, maintenance, browserBreakdown, browserLifecycle, requestSummary, usage] = await Promise.all([
    db.accountCounts(),
    db.accountStats() as Promise<any[]>,
    db.systemStats(),
    db.analytics(),
    db.repeatRequestStats(),
    db.siteTruth(),
    statsAccessInfo(env).catch(() => null),
    db.state(0, "diag_last").catch(() => null),
    db.state(0, "diag_history").catch(() => null),
    db.rollypayRecent(20).catch(() => []),
    db.state(0, "indexnow_last").catch(() => null),
    getMaintenance(env, { fresh: true }).catch(() => null),
    db.browserBreakdown24h().catch(() => null),
    env.BROWSER_LIFECYCLE_METRICS === "1" ? db.browserLifecycle(reportNow).catch(() => null) : Promise.resolve(null),
    env.EXPERIMENT_REQUEST_METRICS === "1" ? db.experimentRequestSummary(reportNow).catch(() => null) : Promise.resolve(null),
    usageReport(env.DB,reportNow),
  ]);
  const workingAccounts24h = Object.values(truth.accounts).filter(a => a.ok > 0).length;

  const queueActive = Boolean(env.UPDATES);
  const browserActive = Boolean(env.BROWSER);

  const tableRows = stats.map(a => {
    const diag = diagnoseAccountCookies(a.name, Boolean(a.is_alive), String(a.cookies || ""));
    const days = diag.expiresAt ? Math.max(0, Math.round((diag.expiresAt - Date.now()) / 86_400_000)) : null;
    const expiryStr = diag.expiresAt
      ? `${days} дн. (${new Date(diag.expiresAt).toLocaleDateString("ru-RU")})`
      : "без срока";
    const issuesStr = diag.issues.length ? `<div style="color:#f87171;font-size:0.75rem;">${esc(diag.issues.join("; "))}</div>` : "";
    const errStr = a.last_error
      ? `<div style="color:#f87171;font-size:0.72rem;max-width:240px;word-break:break-word;margin-top:2px;">${esc(a.last_error)}</div>`
      : "";

    // Когда статус последний раз подтверждался реальным запросом к Threads.
    // Без этого зелёный бейдж невозможно отличить от протухшего флага в базе.
    const verifiedRaw = a.updated_at || a.last_used || "";
    const verifiedTs = verifiedRaw ? new Date(String(verifiedRaw)).getTime() : 0;
    let verifiedStr = "никогда";
    let verifiedStale = true;
    if (verifiedTs) {
      const mins = Math.round((Date.now() - verifiedTs) / 60_000);
      verifiedStr = mins < 1 ? "только что"
        : mins < 60 ? `${mins} мин. назад`
        : mins < 1440 ? `${Math.round(mins / 60)} ч. назад`
        : `${Math.round(mins / 1440)} дн. назад`;
      // Флаг старше суток считается непроверенным: сессию мог убить checkpoint в любой момент
      verifiedStale = mins >= 1440;
    }
    const verifiedColor = verifiedStale ? "#888" : "#4ade80";

    return `
      <tr>
        <td><b>${esc(a.name)}</b></td>
        <td>${a.is_alive ? `<span class="status-badge-ok">Активен</span>` : `<span class="status-badge-err">Ошибка</span>`}</td>
        <td style="color:${verifiedColor};font-size:0.75rem;white-space:nowrap;" title="Когда статус последний раз менялся реальным запросом к Threads">${esc(verifiedStr)}${verifiedStale ? `<div style="color:#888;font-size:0.68rem;">требует проверки</div>` : ""}</td>
        <td>${a.hourly_requests} / 20</td>
        <td>${a.requests_count}</td>
        <td>${a.errors_count}${errStr}</td>
        <td style="white-space:nowrap;">${(() => {
          const r = truth.accounts[a.name] || { ok: 0, err: 0, dead: 0 };
          const color = r.ok === 0 && (r.err + r.dead) > 0 ? "#f87171" : r.ok > 0 ? "#4ade80" : "#888";
          return `<span style="color:${color};"><b>${r.ok}</b> / ${r.err + r.dead}</span>` +
            (r.ok === 0 && (r.err + r.dead) > 0 && a.is_alive ? `<div style="color:#f87171;font-size:0.68rem;">статус «Активен», но ни одного успеха</div>` : "");
        })()}</td>
        <td>${esc(expiryStr)}${issuesStr}<div style="color:#888;font-size:0.68rem;margin-top:2px;">дата не гарантирует живую сессию</div></td>
        <td>
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
            <button class="btn-admin" onclick="refreshAccount(this, '${esc(a.name)}')">Keep-Alive</button>
            <button class="btn-admin" onclick="probeAccount(this, '${esc(a.name)}')">Тест</button>
            <span id="test-res-${esc(a.name)}" class="test-indicator" style="display:none;"></span>
            <a href="/admin/api/account/export?name=${encodeURIComponent(a.name)}" class="btn-admin">JSON</a>
            <button class="btn-admin btn-admin-danger" onclick="deleteAccount('${esc(a.name)}')">Удалить</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  const logs = await db.getSystemLogs(40);
  const logsHtml = logs.length
    ? logs.map(l => {
        const rawData = String(l.data || (l as any).event_data || "");
        const isErr = rawData.includes("[ERROR]");
        const isWarn = rawData.includes("[WARN]");
        const isBot = rawData.includes("[BOT_CRAWL]");
        const isUser = rawData.includes("[WEB_VIEW]") || rawData.includes("[WEB_POST_VIEW]") || rawData.includes("[API_REQ]");
        let badgeClass = isErr ? "log-badge-error" : isWarn ? "log-badge-warn" : "log-badge-info";
        let badgeText = isErr ? "ERR" : isWarn ? "WARN" : "INFO";
        if (isBot) {
          badgeClass = "log-badge-bot";
          badgeText = "РОБОТ";
        } else if (isUser) {
          badgeClass = "log-badge-user";
          badgeText = "ЧЕЛОВЕК";
        }
        const cleanText = esc(
          rawData
            .replace(/^\[(ERROR|WARN|INFO)\](\[[^\]]+\])?\s*/, "")
            .replace(/\[(BOT_CRAWL|WEB_VIEW|WEB_POST_VIEW|API_REQ)\]\s*/, "")
            .trim() || "Событие"
        );
        const dateStr = l.timestamp ? new Date(l.timestamp).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
        return `<div class="log-line"><span class="log-time">${dateStr}</span><span class="log-badge ${badgeClass}">${badgeText}</span>${cleanText}</div>`;
      }).join("")
    : `<div style="color:#777;padding:8px 0;">Логов пока нет. События скрапера и тестов будут появляться здесь.</div>`;

  const deadCount = stats.filter((a: any) => !a.is_alive).length;
  const deadAlert = (counts.total > 0 && !counts.alive)
    ? `<div style="background:rgba(239,68,68,0.12);border:1px solid #ef4444;color:#ef4444;padding:12px 16px;margin-bottom:14px;font-size:0.88rem;">
        <b>Внимание:</b> все технические аккаунты Threads помечены как нерабочие. Это значит, что Meta аннулировала их сессии.
        <div style="margin-top:6px;">Нужно зайти в Threads под каждым аккаунтом заново и залить свежий JSON через форму ниже.</div>
        <div style="margin-top:6px;color:#fca5a5;">Кнопка «Сбросить статусы в Alive» здесь не поможет: она только перерисует бейджи в зелёный, а сессии останутся мёртвыми, и сайт снова начнёт отдавать ошибки.</div>
      </div>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="referrer" content="no-referrer">
  <title>Управление ботом и сайтом - Admin</title>
  <script>
    (function(){
      var t = localStorage.getItem('threads_theme');
      if (t === 'light' || (!t && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches)) {
        document.documentElement.setAttribute('data-theme', 'light');
      }
    })();
  </script>
  <style>${ADMIN_STYLES}</style>
</head>
<body>
  <header class="admin-header">
    <div class="admin-header-title">Threads Viewer - Админ панель</div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <a class="btn-admin" href="/admin/behavior">Поведение</a>
      <a class="btn-admin" href="/admin/store">Продажи</a>
      <button type="button" class="btn-admin" onclick="toggleTheme()" id="themeToggleBtn">Тема: Светлая</button>
      <a href="/" target="_blank" style="font-size:0.82rem;color:#888;">Открыть сайт</a>
      <a href="/admin/logout" class="btn-admin" style="font-size:0.78rem;">Выйти</a>
    </div>
  </header>

  <main class="admin-container">
    ${renderMaintenanceSection(maintenance)}
    <section class="admin-card">
      <div class="admin-card-title">Системный статус и инфраструктура</div>
      <div class="stats-grid">
        <div class="stat-item">
          <div class="stat-label">Версия</div>
          <div class="stat-value" style="font-size:1rem;">${esc(env.VERSION || "unknown")}</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Cloudflare Queue</div>
          <div class="stat-value">${queueActive ? '<span class="status-badge-ok">Активна</span>' : '<span class="status-badge-err">Нет</span>'}</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Browser Run</div>
          <div class="stat-value">${browserActive ? '<span class="status-badge-ok">Активен</span>' : '<span class="status-badge-err">Нет</span>'}</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Аккаунты Threads</div>
          <div class="stat-value">${counts.alive || 0} / ${counts.total} живых</div>
          <div style="font-size:0.72rem;color:${workingAccounts24h < (counts.alive || 0) ? "#fbbf24" : "#888"};margin-top:4px;">реально отдавали посты за 24ч: ${workingAccounts24h}</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Всего пользователей (TG)</div>
          <div class="stat-value">${system.totalUsers}</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Люди на сайте (24ч)</div>
          <div class="stat-value" style="color:#0084ff;">${truth.uv24h}</div>
          <div style="font-size:0.72rem;color:#888;margin-top:4px;">уник. посетителей; подтвердили браузер: ${truth.js24h}</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Время браузера 24ч</div>
          <div class="stat-value">${(system.browserSeconds24h / 60).toFixed(1)} мин</div>
          <div style="font-size:0.72rem;color:#888;margin-top:4px;">запусков: ${system.browserLaunches24h}, отказов Cloudflare (429): ${system.browser42924h}</div>
          <div style="font-size:0.72rem;color:#888;margin-top:4px;">${esc(formatBrowserBreakdown(browserBreakdown))}</div>
          <div style="font-size:0.72rem;color:#888;margin-top:4px;">Разбивка только для сессий, завершённых после обновления; прежнее время в неё не входит. Служебная оценка, не счёт Cloudflare.</div>
          <div style="font-size:0.72rem;color:#888;margin-top:8px;white-space:pre-line;">${esc(env.BROWSER_LIFECYCLE_METRICS === "1" ? formatBrowserLifecycle(browserLifecycle, env.VERSION || "unknown") : "Диагностика жизненного цикла выключена") }</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Подписки</div>
          <div class="stat-value">${analytics.newSubs} новых (24ч)</div>
          <div style="font-size:0.72rem;color:#888;margin-top:4px;">Платежи по способам — в оперативном отчёте Telegram; события RollyPay — ниже.</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Лимиты сайта</div>
          <div class="stat-value" style="font-size:0.95rem;">Безлимит (кэш Edge)</div>
        </div>
        <div class="stat-item">
          <div class="stat-label">Анти-спам скрапера</div>
          <div class="stat-value" style="font-size:0.95rem;">20 req / 5 мин (IP)</div>
        </div>
      </div>
    </section>

    <section class="admin-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;border-bottom:1px solid #242424;padding-bottom:6px;">
        <div class="admin-card-title" style="margin-bottom:0;border-bottom:none;padding-bottom:0;">
          Подключение Telegram-бота (@${esc(env.BOT_USERNAME || 'threadsreaderbot')})
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn-admin" onclick="checkWebhookStatus(this)">Проверить вебхук</button>
          <button class="btn-admin btn-admin-primary" onclick="syncWebhook(this, false)">Привязать к threadsviewer.online</button>
          <button class="btn-admin" onclick="syncWebhook(this, true)" title="Сбросить старые зависшие сообщения">Очистить очередь и привязать</button>
        </div>
      </div>
      <div id="webhookStatusBox" style="font-size:0.85rem;color:#aaa;line-height:1.6;background:#141414;padding:12px 14px;border:1px solid #282828;">
        Проверка статуса вебхука...
      </div>
    </section>

    ${env.EXPERIMENT_REQUEST_METRICS === "1" ? `<section class="admin-card"><div class="admin-card-title">Эксперимент: web API и расходы браузера</div><div style="white-space:pre-line;font-size:0.78rem;color:#aaa;">${esc(formatRequestSummary(requestSummary, env.VERSION || "unknown", browserLifecycle))}</div></section>` : ""}
    ${renderUsageReport(usage)}
    ${renderTruthSections(env, truth, analytics, retention)}

    ${renderDiagSection(parseReport(diagRaw), parseHistory(diagHistRaw))}
    ${renderIndexNowSection(env, parseIndexNowResult(indexNowRaw as string | null))}
    ${renderRollySection(env, rollyRows)}
    ${renderStatsAccessSection(env, statsAccess, statsFlash)}

    <section class="admin-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;border-bottom:1px solid #242424;padding-bottom:6px;">
        <div class="admin-card-title" style="margin-bottom:0;border-bottom:none;padding-bottom:0;">
          Технические аккаунты Threads (${stats.length})
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn-admin btn-admin-primary" onclick="probeAllAccounts(this)">Проверить все сессии</button>
          <button class="btn-admin" onclick="refreshAllAccounts(this)">Автообновление всех куки (Keep-Alive)</button>
          <button class="btn-admin" onclick="resetStatuses(this)">Сбросить статусы в Alive</button>
          ${deadCount ? `<button class="btn-admin btn-admin-danger" onclick="deleteDeadAccounts(this, ${deadCount})">Удалить нерабочие (${deadCount})</button>` : ""}
        </div>
      </div>

      ${deadAlert}

      <p style="font-size:0.78rem;color:#888;margin-bottom:10px;">
        <b>Проверить все сессии:</b> реально открывает Threads в браузере под каждым аккаунтом и смотрит, авторизована ли сессия. Это единственный способ узнать правду - колонка «Статус» хранит кешированный флаг, а колонка «Срок куки» проверяет только дату, которая не меняется, даже когда Meta уже аннулировала сессию на своей стороне.
      </p>
      <p style="font-size:0.78rem;color:#888;margin-bottom:10px;">
        <b>Keep-Alive:</b> открывает Threads в фоновом браузере, подтверждает активность сессии в Meta и синхронизирует новые токены. Срок действия сессии (Expires) задается Meta при входе. Когда срок сессии завершится, просто вставьте свежий JSON через форму ниже.
      </p>

      <div style="overflow-x:auto;">
        <table class="accounts-table">
          <thead>
            <tr>
              <th>Имя</th>
              <th>Статус</th>
              <th>Проверен</th>
              <th>Лимит / час</th>
              <th>Запросов</th>
              <th>Ошибок</th>
              <th title="Успешных сборов / ошибок за последние 24 часа">24ч: успех / ошибки</th>
              <th>Срок куки</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            ${tableRows || '<tr><td colspan="9" style="text-align:center;color:#777;padding:16px;">Аккаунтов нет. Добавьте первый JSON ниже.</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>

    <section class="admin-card">
      <div class="admin-card-title">Добавить аккаунт Threads (JSON)</div>
      <p style="font-size:0.82rem;color:#888;margin-bottom:12px;">
        Загрузите файл .json из Cookie-Editor или Playwright, либо вставьте его текст. Можно также вставить строку в Base64 - она распакуется автоматически. Аккаунт сразу сохранится в базе Cloudflare D1 и станет доступен как сайту, так и Telegram-боту.
      </p>

      <div style="border:1px solid #242424;padding:12px 14px;margin-bottom:16px;">
        <div style="font-size:0.88rem;color:#eee;margin-bottom:8px;">Как получить cookies: три шага, без git и без терминала</div>
        <ol style="margin:0 0 8px 18px;padding:0;font-size:0.8rem;color:#999;line-height:1.65;">
          <li>Поставьте в браузер расширение <b style="color:#ccc;">Cookie-Editor</b> (Chrome Web Store или Firefox Add-ons). Оно нужно потому, что главная кука <code style="color:#ccc;">sessionid</code> помечена HttpOnly, и обычными средствами страницы её не прочитать.</li>
          <li>Зайдите на <b style="color:#ccc;">threads.com</b> под нужным аккаунтом. Если аккаунт заходит через Instagram - войдите там, затем откройте threads.com: сессия подхватится.</li>
          <li>Нажмите Cookie-Editor, затем <b style="color:#ccc;">Export</b> и <b style="color:#ccc;">Export as JSON</b>. Вставьте скопированное в поле ниже. Галочка HttpOnly должна быть включена, иначе <code style="color:#ccc;">sessionid</code> не попадёт в экспорт и аккаунт сохранится нерабочим.</li>
        </ol>
        <div style="font-size:0.78rem;color:#777;line-height:1.6;border-top:1px solid #242424;padding-top:8px;">
          Несколько аккаунтов: экспортируйте их по очереди и вставьте всё разом в поле массовой заливки ниже, разделяя блоки строкой из трёх дефисов.
        </div>
      </div>

      <div style="border:1px solid #242424;padding:12px 14px;margin-bottom:16px;background:#161616;">
        <div style="font-size:0.88rem;color:#eee;margin-bottom:8px;">Почему здесь нет входа по логину и паролю</div>
        <p style="margin:0;font-size:0.78rem;color:#888;line-height:1.65;">
          Панель работает на Cloudflare, поэтому любой запущенный ею браузер выходит с датацентрового IP.
          Вход в Threads с такого адреса Meta почти всегда встречает проверкой с кодом на почту или телефон,
          а повторяющиеся автоматические попытки приводят к постоянной блокировке аккаунта, а не к рабочей сессии.
          Кроме того, хранение паролей и ключей 2FA на сервере означает, что при утечке базы скомпрометированы
          все аккаунты сразу, причём с обходом двухфакторной защиты.
          Поэтому панель принимает уже готовые cookies: авторизация происходит в вашем браузере, с вашего адреса,
          а сюда приезжает только результат.
        </p>
      </div>

      <form id="addAccountForm" onsubmit="submitAccount(event)">
        <div class="form-group">
          <label for="accName">Имя аккаунта (необязательно, можно оставить пустым):</label>
          <input type="text" id="accName" placeholder="например, account_01" />
        </div>
        <div class="form-group">
          <label for="accFile">Выберите .json файл с cookies:</label>
          <input type="file" id="accFile" accept=".json" />
        </div>
        <div class="form-group">
          <label for="accJson">Или вставьте текст cookies JSON сюда:</label>
          <textarea id="accJson" rows="4" placeholder="[{&quot;name&quot;:&quot;sessionid&quot;,...}]"></textarea>
        </div>
        <button type="submit" class="btn-admin btn-admin-primary" id="saveAccBtn">
          Сохранить в базу D1
        </button>
        <div id="accFormMsg" style="display:none;margin-top:12px;padding:10px 14px;border:1px solid transparent;font-size:0.85rem;line-height:1.4;"></div>
      </form>

      <div style="border-top:1px solid #242424;margin-top:18px;padding-top:14px;">
        <div class="admin-card-title" style="font-size:0.95rem;">Массовая заливка нескольких аккаунтов</div>
        <p style="font-size:0.78rem;color:#888;margin-bottom:10px;">
          Чтобы не заполнять форму на каждый аккаунт отдельно, вставьте все экспорты сразу.
          Блоки разделяются строкой из трёх дефисов. Первая строка блока - имя аккаунта, дальше JSON из Cookie-Editor.
        </p>
        <div class="form-group">
          <label for="accBulk">Аккаунты (имя + JSON, разделитель ---):</label>
          <textarea id="accBulk" rows="8" style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:0.75rem;" placeholder="wolf.8385407&#10;[{&quot;name&quot;:&quot;sessionid&quot;,...}]&#10;---&#10;lion.2795153&#10;[{&quot;name&quot;:&quot;sessionid&quot;,...}]"></textarea>
        </div>
        <button type="button" class="btn-admin" id="bulkAccBtn" onclick="submitBulkAccounts(this)">Сохранить все аккаунты</button>
        <div id="bulkAccMsg" style="display:none;margin-top:12px;padding:10px 14px;border:1px solid #242424;font-size:0.82rem;line-height:1.5;"></div>
      </div>
    </section>

    <section class="admin-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;border-bottom:1px solid #242424;padding-bottom:6px;">
        <div class="admin-card-title" style="margin-bottom:0;border-bottom:none;padding-bottom:0;">
          Системный журнал событий и ошибок (${logs.length})
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn-admin" onclick="copyLogs(this)">Скопировать логи</button>
          <button class="btn-admin" onclick="refreshLogs(this)">Обновить логи</button>
          <button class="btn-admin btn-admin-danger" onclick="clearLogs(this)">Очистить</button>
        </div>
      </div>
      <div id="logsContainer" style="max-height:280px;overflow-y:auto;padding:10px 14px;font-family:monospace;font-size:0.78rem;line-height:1.5;">
        ${logsHtml}
      </div>
    </section>
  </main>

  <div id="toast" class="toast-box"></div>

  <script>
    function checkWebhookStatus(btn) {
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Запрос...'; }
      var box = document.getElementById('webhookStatusBox');
      if (box && !btn) box.innerHTML = 'Запрос статуса вебхука в Telegram...';
      fetch('/admin/api/webhook/status')
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (!box) return;
          if (!data.ok) {
            box.innerHTML = '<span style="color:#ef4444;font-weight:600;">Ошибка: ' + (data.error || 'не удалось получить статус') + '</span>';
            return;
          }
          var w = data.webhook || {};
          var isMatch = data.matches;
          var matchBadge = isMatch
            ? '<span style="color:#22c55e;font-weight:600;margin-left:6px;">[OK: привязан к этому сайту]</span>'
            : '<span style="color:#ef4444;font-weight:600;margin-left:6px;">[ВНИМАНИЕ: вебхук не совпадает с доменом!]</span>';
          var html = '<div><b>Зарегистрированный URL в Telegram:</b> <code style="color:#60a5fa;">' + (w.url || 'НЕ УСТАНОВЛЕН') + '</code> ' + matchBadge + '</div>';
          html += '<div style="margin-top:4px;"><b>Ожидаемый URL (threadsviewer.online):</b> <code style="color:#9ca3af;">' + data.expectedUrl + '</code></div>';
          html += '<div style="margin-top:4px;"><b>Сообщений в очереди доставки Telegram:</b> <span style="font-weight:700;color:' + (w.pending_update_count > 0 ? '#f59e0b' : '#22c55e') + '">' + (w.pending_update_count || 0) + '</span></div>';
          if (w.last_error_message) {
            var errDate = w.last_error_date ? new Date(w.last_error_date * 1000).toLocaleString() : '';
            html += '<div style="color:#ef4444;margin-top:6px;padding:6px 8px;background:#261212;border:1px solid #ef4444;"><b>Последняя ошибка Telegram:</b> ' + w.last_error_message + ' (' + errDate + ')</div>';
          } else {
            html += '<div style="color:#22c55e;margin-top:4px;">Ошибок доставки нет. Telegram успешно соединяется.</div>';
          }
          box.innerHTML = html;
        })
        .catch(function(e) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (box) box.innerHTML = '<span style="color:#ef4444;">Ошибка запроса: ' + e + '</span>';
        });
    }

    function syncWebhook(btn, dropPending) {
      var msg = dropPending
        ? 'Привязать Telegram Webhook к threadsviewer.online И сбросить все старые зависшие сообщения?'
        : 'Привязать Telegram Webhook к текущему домену threadsviewer.online?';
      if (!confirm(msg)) return;
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Привязка...'; }
      fetch('/admin/api/webhook/sync' + (dropPending ? '?drop=1' : ''), { method: 'POST' })
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (data && data.ok) {
            showToast('Webhook успешно перепривязан к threadsviewer.online!');
            checkWebhookStatus();
          } else {
            alert('Ошибка привязки: ' + JSON.stringify(data));
          }
        })
        .catch(function(e) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          alert('Ошибка сети: ' + e);
        });
    }

    document.addEventListener('DOMContentLoaded', function() {
      checkWebhookStatus();
    });
    setTimeout(checkWebhookStatus, 150);

    // Ответ сервера читаем как текст: если пришёл не JSON (страница входа, ошибка Cloudflare) - понятное сообщение
    function readJson(r) {
      return r.text().then(function(txt) {
        try { return JSON.parse(txt); } catch (e) {
          if (txt.indexOf('name="password"') !== -1) throw new Error('Сессия админки истекла. Откройте /admin в новой вкладке, войдите и нажмите кнопку ещё раз.');
          throw new Error('Сервер ответил не JSON (HTTP ' + r.status + '). Попробуйте ещё раз через минуту.');
        }
      });
    }

    var toastTimer = null;
    function showToast(msg, duration) {
      if (duration === undefined) duration = 4000;
      var t = document.getElementById('toast');
      if (!t) return;
      t.innerText = msg;
      t.style.display = 'block';
      if (toastTimer) clearTimeout(toastTimer);
      if (duration > 0) {
        toastTimer = setTimeout(function() { t.style.display = 'none'; }, duration);
      }
    }

    function copyLogs(btn) {
      var c = document.getElementById('logsContainer');
      if (!c) return;
      var text = c.innerText;
      if (!text || text.indexOf('Логов пока нет') !== -1) {
        showToast('Журнал пуст');
        return;
      }
      if (navigator.clipboard) {
        var orig = btn.innerText;
        navigator.clipboard.writeText(text).then(function() {
          showToast('Логи скопированы в буфер обмена');
          btn.innerText = 'Скопировано!';
          setTimeout(function() { btn.innerText = orig; }, 2000);
        }).catch(function() {
          showToast('Не удалось скопировать в буфер');
        });
      } else {
        showToast('Буфер обмена недоступен');
      }
    }

    function refreshLogs(btn) {
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Загрузка...'; }
      fetch('/admin/api/logs')
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (data.ok && data.logs) {
            var c = document.getElementById('logsContainer');
            if (!c) return;
            if (!data.logs.length) {
              c.innerHTML = '<div style="color:#777;padding:8px 0;">Логов пока нет.</div>';
              return;
            }
            c.innerHTML = data.logs.map(function(l) {
              var isErr = l.data.indexOf('[ERROR]') !== -1;
              var isWarn = l.data.indexOf('[WARN]') !== -1;
              var badgeClass = isErr ? 'log-badge-error' : (isWarn ? 'log-badge-warn' : 'log-badge-info');
              var badgeText = isErr ? 'ERR' : (isWarn ? 'WARN' : 'INFO');
              if (l.data.includes('[BOT_CRAWL]')) {badgeClass='log-badge-bot';badgeText='РОБОТ';}
              else if (['[WEB_VIEW]','[WEB_POST_VIEW]','[API_REQ]'].some(function(k){return l.data.includes(k)})) {badgeClass='log-badge-user';badgeText='ЧЕЛОВЕК';}
              var cleanText = String(l.data || '').replace(/^\\[(ERROR|WARN|INFO)\\](?:\\[[^\\]]+\\])?\\s*/, '').trim()
                .replace(/\\[(BOT_CRAWL|WEB_VIEW|WEB_POST_VIEW|API_REQ)\\]\\s*/, '')
                .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
              var d = l.timestamp ? new Date(l.timestamp).toLocaleTimeString() : '';
              return '<div class="log-line"><span class="log-time">' + d + '</span><span class="log-badge ' + badgeClass + '">' + badgeText + '</span>' + cleanText + '</div>';
            }).join('');
            showToast('Логи обновлены');
          }
        })
        .catch(function(e) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          showToast('Ошибка загрузки логов: ' + e);
        });
    }

    function clearLogs(btn) {
      if (!confirm('Очистить системные логи?')) return;
      if (btn) { btn.disabled = true; }
      fetch('/admin/api/logs/clear', { method: 'POST' })
        .then(function() {
          if (btn) { btn.disabled = false; }
          var c = document.getElementById('logsContainer');
          if (c) c.innerHTML = '<div style="color:#777;padding:8px 0;">Логи очищены.</div>';
          showToast('Логи очищены');
        })
        .catch(function(e) {
          if (btn) { btn.disabled = false; }
          showToast('Ошибка очистки: ' + e);
        });
    }

    function refreshAccount(btn, name) {
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Keep-Alive...'; }
      showToast('Открываем Threads и подтверждаем активность для ' + name + '...', 0);
      fetch('/admin/api/account/refresh?name=' + encodeURIComponent(name), { method: 'POST' })
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (data.ok) {
            showToast('Успешно: ' + data.message, 4000);
            setTimeout(function() { window.location.reload(); }, 1200);
          } else {
            showToast('Ошибка: ' + (data.message || data.error), 6000);
          }
        })
        .catch(function(err) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          showToast('Сетевая ошибка: ' + err, 5000);
        });
    }

    function probeAccount(btn, name) {
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Тест...'; }
      var ind = document.getElementById('test-res-' + name);
      if (ind) {
        ind.style.display = 'inline-flex';
        ind.className = 'test-indicator test-indicator-loading';
        ind.innerText = '...';
        ind.title = 'Тестирование...';
      }
      showToast('Тестируем сессию ' + name + ' (запуск браузера Threads)...', 0);
      fetch('/admin/api/account/probe?name=' + encodeURIComponent(name), { method: 'POST' })
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (data.ok) {
            if (ind) {
              ind.style.display = 'inline-flex';
              ind.className = 'test-indicator test-indicator-ok';
              ind.innerText = 'OK';
              ind.title = data.name + ': ' + (data.message || 'Сессия активна');
            }
            showToast(data.name + ': ' + data.message, 4000);
            setTimeout(function() { window.location.reload(); }, 1400);
          } else {
            if (ind) {
              ind.style.display = 'inline-flex';
              ind.className = 'test-indicator test-indicator-err';
              ind.innerText = '!';
              ind.title = data.name + ': ' + (data.message || 'Сессия недействительна');
            }
            showToast('Ошибка ' + data.name + ': ' + (data.message || 'Сессия недействительна'), 6000);
            setTimeout(function() { window.location.reload(); }, 2000);
          }
        })
        .catch(function(err) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (ind) {
            ind.style.display = 'inline-flex';
            ind.className = 'test-indicator test-indicator-err';
            ind.innerText = '!';
            ind.title = 'Ошибка сети: ' + err;
          }
          showToast('Сетевая ошибка при запуске теста: ' + err, 5000);
        });
    }

    function submitBulkAccounts(btn) {
      var ta = document.getElementById('accBulk');
      var box = document.getElementById('bulkAccMsg');
      var raw = ta ? ta.value.trim() : '';
      if (!raw) {
        if (box) {
          box.style.display = 'block';
          box.style.borderColor = '#ef4444';
          box.style.color = '#f87171';
          box.innerText = 'Поле пустое. Вставьте блоки "имя + JSON", разделённые строкой из трёх дефисов.';
        }
        return;
      }
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Сохранение...'; }
      var form = new FormData();
      form.append('bulk', raw);
      fetch('/admin/api/account/add-bulk', { method: 'POST', body: form })
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (!box) return;
          box.style.display = 'block';
          if (data.error) {
            box.style.borderColor = '#ef4444';
            box.style.color = '#f87171';
            box.innerText = 'Ошибка: ' + data.error;
            return;
          }
          box.style.borderColor = '#242424';
          box.style.color = '#ccc';
          var lines = (data.results || []).map(function(res) {
            return (res.ok ? '[OK] ' : '[!!] ') + res.name + ': ' + (res.message || '');
          });
          box.innerHTML = '<b>Сохранено ' + data.saved + ' из ' + data.total + '</b><br>' + lines.join('<br>');
          showToast('Массовый импорт завершён: сохранено ' + data.saved + ' из ' + data.total, 6000);
          if (ta) ta.value = '';
          setTimeout(function() { window.location.reload(); }, 3000);
        })
        .catch(function(err) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          showToast('Сетевая ошибка импорта: ' + err, 6000);
        });
    }

    function probeAllAccounts(btn) {
      if (!confirm('Проверить сессии всех аккаунтов? Для каждого будет запущен браузер Threads, примерно по 10 секунд на аккаунт.')) return;
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Проверка сессий...'; }
      showToast('Проверяем сессии всех аккаунтов в браузере Threads...', 0);
      fetch('/admin/api/account/probe-all', { method: 'POST' })
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          if (data.error) { showToast('Ошибка: ' + data.error, 6000); return; }
          var dead = data.dead || [];
          if (dead.length === 0) {
            showToast('Все аккаунты (' + data.total + ') авторизованы и работают', 6000);
          } else {
            showToast('Мёртвые сессии (' + dead.length + ' из ' + data.total + '): ' + dead.join(', ') + '. Нужны свежие cookies.', 12000);
          }
          // Подсвечиваем результат прямо в таблице, не перезагружая страницу сразу
          (data.results || []).forEach(function(res) {
            var ind = document.getElementById('test-res-' + res.name);
            if (!ind) return;
            ind.style.display = 'inline-flex';
            ind.className = 'test-indicator ' + (res.ok ? 'test-indicator-ok' : 'test-indicator-err');
            ind.innerText = res.ok ? 'OK' : '!';
            ind.title = res.name + ': ' + (res.message || '');
          });
          setTimeout(function() { window.location.reload(); }, 2500);
        })
        .catch(function(err) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          showToast('Сетевая ошибка при проверке: ' + err, 6000);
        });
    }

    function refreshAllAccounts(btn) {
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Обновление...'; }
      showToast('Запущен процесс продления cookies для всех аккаунтов...', 0);
      fetch('/admin/api/account/refresh-all', { method: 'POST' })
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          showToast('Готово. Обработано аккаунтов: ' + (data.results ? data.results.length : 0), 4000);
          setTimeout(function() { window.location.reload(); }, 1500);
        })
        .catch(function(err) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          showToast('Ошибка при обновлении: ' + err, 5000);
        });
    }

    function resetStatuses(btn) {
      var orig = btn ? btn.innerText : '';
      if (btn) { btn.disabled = true; btn.innerText = 'Сброс...'; }
      showToast('Сбрасываем статусы всех аккаунтов в Alive...', 0);
      fetch('/admin/api/reset-statuses', { method: 'POST' })
        .then(readJson)
        .then(function(data) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          showToast('Сброшено статусов: ' + data.resetCount + '. Страница перезагружается...', 3000);
          setTimeout(function() { window.location.reload(); }, 1000);
        })
        .catch(function(err) {
          if (btn) { btn.disabled = false; btn.innerText = orig; }
          showToast('Ошибка сброса: ' + err, 5000);
        });
    }

    function deleteDeadAccounts(btn, n) {
      if (!confirm('Удалить ' + n + ' нерабочих аккаунтов (статус «Ошибка»)? Живые не затрагиваются. Cookies восстановить будет нельзя.')) return;
      btn.disabled = true;
      fetch('/admin/api/account/delete-dead', { method: 'POST' })
        .then(readJson)
        .then(function(data) {
          showToast('Удалено: ' + data.deleted + (data.names && data.names.length ? ' (' + data.names.join(', ') + ')' : ''), 3000);
          setTimeout(function() { window.location.reload(); }, 1200);
        })
        .catch(function(err) { btn.disabled = false; showToast('Ошибка: ' + err, 5000); });
    }

    function deleteAccount(name) {
      if (!confirm('Удалить аккаунт ' + name + '?')) return;
      fetch('/admin/api/account/delete?name=' + encodeURIComponent(name), { method: 'POST' })
        .then(function() {
          showToast('Удалено');
          setTimeout(function() { window.location.reload(); }, 800);
        });
    }

    function submitAccount(e) {
      e.preventDefault();
      var btn = document.getElementById('saveAccBtn');
      var msg = document.getElementById('accFormMsg');
      var nameVal = (document.getElementById('accName').value || '').trim();
      var jsonVal = (document.getElementById('accJson').value || '').trim();
      var file = document.getElementById('accFile').files[0];

      if (!jsonVal && !file) {
        if (msg) {
          msg.style.display = 'block';
          msg.style.borderColor = '#ef4444';
          msg.style.background = 'rgba(239, 68, 68, 0.12)';
          msg.style.color = '#ef4444';
          msg.innerText = 'Пожалуйста, выберите файл .json с cookies или вставьте текст cookies JSON в поле.';
        }
        showToast('Выберите файл или вставьте JSON');
        return;
      }

      btn.disabled = true;
      btn.innerText = 'Сохранение в D1...';
      if (msg) {
        msg.style.display = 'block';
        msg.style.borderColor = '#0084ff';
        msg.style.background = 'rgba(0, 132, 255, 0.1)';
        msg.style.color = '#0084ff';
        msg.innerText = 'Проверка cookies и сохранение в базу данных Cloudflare D1...';
      }

      var form = new FormData();
      form.append('name', nameVal);
      form.append('json', jsonVal);
      if (file) form.append('file', file);

      fetch('/admin/api/account/add', { method: 'POST', body: form })
        .then(readJson)
        .then(function(data) {
          btn.disabled = false;
          btn.innerText = 'Сохранить в базу D1';
          if (data.ok) {
            if (msg) {
              msg.style.display = 'block';
              msg.style.borderColor = '#10b981';
              msg.style.background = 'rgba(16, 185, 129, 0.12)';
              msg.style.color = '#10b981';
              msg.innerText = 'Аккаунт ' + data.name + ' успешно сохранен в D1 (' + (data.cookieCount || 0) + ' cookies). Обновление таблицы...';
            }
            showToast('Аккаунт ' + data.name + ' успешно добавлен в D1');
            setTimeout(function() { window.location.reload(); }, 1200);
          } else {
            if (msg) {
              msg.style.display = 'block';
              msg.style.borderColor = '#ef4444';
              msg.style.background = 'rgba(239, 68, 68, 0.12)';
              msg.style.color = '#ef4444';
              msg.innerText = 'Ошибка сохранения: ' + (data.error || 'Неверный формат JSON');
            }
            showToast('Ошибка: ' + (data.error || 'Неверный формат'));
          }
        })
        .catch(function(err) {
          btn.disabled = false;
          btn.innerText = 'Сохранить в базу D1';
          if (msg) {
            msg.style.display = 'block';
            msg.style.borderColor = '#ef4444';
            msg.style.background = 'rgba(239, 68, 68, 0.12)';
            msg.style.color = '#ef4444';
            msg.innerText = 'Не удалось сохранить: ' + (err && err.message ? err.message : err);
          }
          showToast('Ошибка запроса: ' + err);
        });
    }

    function toggleTheme() {
      var isLight = document.documentElement.getAttribute('data-theme') === 'light';
      if (isLight) {
        document.documentElement.removeAttribute('data-theme');
        localStorage.setItem('threads_theme', 'dark');
      } else {
        document.documentElement.setAttribute('data-theme', 'light');
        localStorage.setItem('threads_theme', 'light');
      }
      updateAdminThemeBtn();
    }

    function updateAdminThemeBtn() {
      var b = document.getElementById('themeToggleBtn');
      if (!b) return;
      var isLight = document.documentElement.getAttribute('data-theme') === 'light';
      b.innerText = isLight ? 'Тема: Тёмная' : 'Тема: Светлая';
    }
    updateAdminThemeBtn();
  </script>
</body>
</html>`;

  return new Response(html, { headers: { "content-type": "text/html; charset=UTF-8" } });
}

/** Админка: управление логином/паролем страницы /stats для рекламодателей. */
export function renderStatsAccessSection(
  env: Env,
  info: { login: string; source: "admin" | "env" } | null,
  flash: string
): string {
  const link = `https://${env.SITE_DOMAIN || "threadsviewer.online"}/stats`;
  const status = info
    ? `<span style="color:#22c55e;font-weight:600;">Включена</span> · логин <code>${esc(info.login)}</code>${info.source === "env" ? " (из переменных STATS_LOGIN / STATS_PASSWORD)" : ""}`
    : `<span style="color:#f59e0b;font-weight:600;">Не настроена</span> - задайте логин и пароль ниже`;
  let msg = "";
  if (flash === "saved") msg = `<div style="background:#12301c;border:1px solid #1f5130;color:#86efac;padding:8px 10px;margin-bottom:10px;font-size:0.82rem;">Логин и пароль сохранены. Все прежние сессии на /stats завершены.</div>`;
  else if (flash === "disabled") msg = `<div style="background:#2a2412;border:1px solid #514a1f;color:#fde68a;padding:8px 10px;margin-bottom:10px;font-size:0.82rem;">Доступ из админки отключён${info?.source === "env" ? " (но остаётся вход по STATS_LOGIN / STATS_PASSWORD)" : ""}.</div>`;
  else if (flash.startsWith("error:")) msg = `<div style="background:#331515;border:1px solid #552222;color:#fca5a5;padding:8px 10px;margin-bottom:10px;font-size:0.82rem;">${esc(flash.slice(6))}</div>`;
  return `
    <section class="admin-card" id="stats-access">
      <div class="admin-card-title">Страница статистики для рекламодателей</div>
      ${msg}
      <div style="font-size:0.85rem;color:#bbb;line-height:1.7;margin-bottom:12px;">
        Адрес: <a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a> (английская версия: <a href="${esc(link)}?lang=en" target="_blank" rel="noopener">?lang=en</a>)<br>
        Статус: ${status}<br>
        <span style="color:#888;">Отдельный логин и пароль, не пароль админки. На странице только сводные цифры о людях-посетителях (аудитория, просмотры, география, устройства, источники), без аккаунтов, логов и технических данных. Пароль хранится как PBKDF2-хеш; при смене пароля открытые сессии завершаются.</span>
      </div>
      <form method="POST" action="/admin/api/stats-access" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;">
        <input type="hidden" name="action" value="save">
        <div class="form-group" style="margin:0;"><label for="statsLogin">Логин</label><input id="statsLogin" name="login" value="${esc(info?.source === "admin" ? info.login : "")}" required minlength="3" maxlength="64" autocomplete="off"></div>
        <div class="form-group" style="margin:0;"><label for="statsPassword">Новый пароль (от 8 символов)</label><input id="statsPassword" name="password" type="password" required minlength="8" autocomplete="new-password"></div>
        <button type="submit" class="btn-admin btn-admin-primary">Сохранить доступ</button>
      </form>
      ${info?.source === "admin" ? `<form method="POST" action="/admin/api/stats-access" style="margin-top:10px;" onsubmit="return confirm('Отключить доступ к /stats?');"><input type="hidden" name="action" value="disable"><button type="submit" class="btn-admin btn-admin-danger">Отключить доступ</button></form>` : ""}
    </section>`;
}

/** Блок «Заглушка»: состояние и переключатель режима (pr87) */
export function renderMaintenanceSection(m: MaintenanceState | null): string {
  if (!m) return "";
  const since = m.since ? new Date(m.since).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) + " МСК" : "";
  const state = m.on
    ? `<span class="status-badge-err">Сайт на заглушке</span>${since ? ` с ${esc(since)}` : ""}`
    : `<span class="status-badge-ok">Сайт работает</span>`;
  const why = m.mode === "on" ? "включена вручную" : m.mode === "off" ? "выключена вручную - не включится, даже если все аккаунты умрут" : `авто: включается, когда у всех аккаунтов умерли cookies (живых сейчас ${m.alive} из ${m.enabled})`;
  const btn = (mode: string, label: string) =>
    `<button type="submit" name="mode" value="${mode}" class="btn-admin${m.mode === mode ? " btn-admin-primary" : ""}">${label}</button>`;
  return `
    <section class="admin-card" id="maintenance"${m.on ? ' style="border-color:#f87171;"' : ""}>
      <div class="admin-card-title">Заглушка «Технические неполадки»</div>
      <div style="font-size:0.88rem;line-height:1.6;">${state}<br><span style="color:#999;">Режим: ${esc(why)}.</span></div>
      <div style="font-size:0.76rem;color:#888;margin-top:6px;">На заглушке закрыты главная, профили, посты и их API (503). Админка, /stats, донаты и бот-вебхук работают. Бот отвечает «Технические неполадки». Вход и выход из заглушки - сообщение админам в Telegram. Админ может открыть сайт в обход заглушки по ссылке на самой заглушке.</div>
      <form method="POST" action="/admin/api/maintenance" style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
        ${btn("auto", "Авто")}${btn("on", "Включить")}${btn("off", "Выключить")}
      </form>
    </section>`;
}
