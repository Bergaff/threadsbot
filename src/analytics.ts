/**
 * Честная веб-аналитика (с pr65).
 *
 * Принципы:
 *  - Учитываем запрос ДО отдачи из Edge-кэша. Раньше всё, что отдавал кэш, в статистику не попадало.
 *  - Одно открытие страницы = одно событие просмотра и одна страна (раньше страница + API давали две).
 *  - Роботы делятся на поисковых, превью ссылок (Telegram/WhatsApp/...), ИИ-краулеров, скрипты и мониторинг.
 *  - Уникальные посетители считаются по суточному хешу IP+UA (сам IP не хранится).
 *  - «Подтверждённые люди» - браузеры, которые выполнили JS страницы и прислали beacon /api/hit.
 *  - Трафик из дата-центров (VPN, облака) не выкидывается, а показывается отдельно:
 *    для аудитории из РФ значимая часть людей ходит через VPN.
 */
import type { Env } from "./config";
import { detectBotType } from "./profile";

export type TrafficKind = "human" | "search" | "preview" | "ai" | "script" | "monitor" | "other" | "bulk";

export interface TrafficClass {
  kind: TrafficKind;
  /** Имя робота для разбивки в админке; для людей пусто */
  name: string;
}

const PREVIEW_BOTS: Array<[RegExp, string]> = [
  [/telegrambot/i, "Telegram (превью)"],
  [/whatsapp/i, "WhatsApp (превью)"],
  [/facebookexternalhit|meta-externalagent|meta-externalfetcher|facebookcatalog/i, "Meta (превью)"],
  [/twitterbot/i, "X/Twitter (превью)"],
  [/vkshare|vk\.com\/dev\/share/i, "VK (превью)"],
  [/slackbot|slack-imgproxy/i, "Slack (превью)"],
  [/discordbot/i, "Discord (превью)"],
  [/viber/i, "Viber (превью)"],
  [/skypeuripreview/i, "Skype (превью)"],
  [/linkedinbot/i, "LinkedIn (превью)"],
  [/pinterest/i, "Pinterest (превью)"],
  [/redditbot/i, "Reddit (превью)"],
  [/embedly|iframely|outbrain|quora link preview/i, "Превью ссылок"],
];

const AI_BOTS: Array<[RegExp, string]> = [
  [/gptbot|chatgpt-user|oai-searchbot/i, "OpenAI"],
  [/claudebot|claude-web|anthropic-ai/i, "Anthropic"],
  [/perplexitybot|perplexity-user/i, "Perplexity"],
  [/ccbot/i, "CommonCrawl"],
  [/amazonbot/i, "Amazonbot"],
  [/bytespider/i, "Bytespider"],
  [/applebot/i, "Applebot"],
  [/google-extended|googleother/i, "Google AI"],
  [/cohere-ai|diffbot|youbot|timpibot|imagesiftbot/i, "ИИ-краулер"],
];

const SCRIPT_UA = /\b(curl|wget|python-requests|python-urllib|python\/|aiohttp|httpx|go-http-client|axios|node-fetch|undici|okhttp|java\/|apache-httpclient|libwww-perl|scrapy|httpclient|postmanruntime|insomnia|phantomjs|headlesschrome|puppeteer|playwright|selenium|guzzlehttp|ruby|php\/|dart:io|reqwest|winhttp)\b/i;
const MONITOR_UA = /uptimerobot|pingdom|statuscake|betteruptime|better-uptime|site24x7|newrelicpinger|datadog|checkly|uptime-kuma|hetrixtools|freshping|cron-job\.org/i;

/** Классификация трафика ТОЛЬКО для статистики. Rate-limit по-прежнему опирается на detectBotType. */
export function classifyTraffic(ua: string): TrafficClass {
  const s = (ua || "").trim();
  if (!s) return { kind: "script", name: "Пустой User-Agent" };
  for (const [re, name] of PREVIEW_BOTS) if (re.test(s)) return { kind: "preview", name };
  for (const [re, name] of AI_BOTS) if (re.test(s)) return { kind: "ai", name };
  if (MONITOR_UA.test(s)) return { kind: "monitor", name: "Мониторинг аптайма" };
  const search = detectBotType(s);
  if (search && search !== "Bot") return { kind: "search", name: search };
  if (SCRIPT_UA.test(s)) {
    const m = s.match(SCRIPT_UA);
    return { kind: "script", name: `Скрипт (${(m?.[1] || "http").toLowerCase()})` };
  }
  if (search === "Bot") return { kind: "other", name: "Прочие боты" };
  // Настоящие браузеры всегда начинают UA с Mozilla/ (или Opera/ у совсем старых)
  if (!/^(mozilla|opera)\//i.test(s)) return { kind: "script", name: "Нестандартный клиент" };
  return { kind: "human", name: "" };
}

const DATACENTER_ORGS = [
  "amazon", "aws", "google cloud", "google llc", "microsoft", "azure", "digitalocean", "hetzner", "ovh",
  "linode", "akamai", "vultr", "choopa", "oracle", "alibaba", "tencent", "contabo", "scaleway", "online s.a.s",
  "leaseweb", "m247", "datacamp", "cdn77", "hostinger", "ionos", "selectel", "timeweb", "aeza", "servers.com",
  "psychz", "colocrossing", "quadranet", "g-core", "gcore", "zenlayer", "huawei cloud", "cloudflare", "hostkey",
  "firstbyte", "stark industries", "pq hosting", "ishosting", "frantech", "buyvm", "racknerd", "hostwinds",
  "kamatera", "upcloud", "netcup", "ihor", "melbicom", "clouvider", "packethub", "proton", "nordvpn", "mullvad",
  "surfshark", "expressvpn", "private internet access", "hide.me", "windscribe",
];

/** Провайдер IP похож на дата-центр/VPN (по полю cf.asOrganization). */
export function isDatacenterOrg(org: string | undefined | null): boolean {
  const o = String(org || "").toLowerCase();
  if (!o) return false;
  return DATACENTER_ORGS.some((k) => o.includes(k));
}

async function sha256Hex(value: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Суточный обезличенный идентификатор посетителя: сам IP в базу не попадает. */
export async function visitorId(request: Request, env: Env, dateKey?:string): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "0";
  const ua = request.headers.get("user-agent") || "";
  const day = dateKey ?? new Date().toISOString().slice(0, 10);
  const salt = env.WEBHOOK_SECRET || env.TELEGRAM_TOKEN || "threadsviewer";
  return (await sha256Hex(`${ip}|${ua}|${day}|${salt}`)).slice(0, 16);
}

export interface DeviceInfo { device: "mobile" | "tablet" | "desktop"; os: string }

/** Тип устройства и ОС по User-Agent (для отчёта рекламодателям). */
export function parseDevice(ua: string): DeviceInfo {
  const s = ua || "";
  let os = "Другая";
  if (/android/i.test(s)) os = "Android";
  else if (/iphone|ipad|ipod/i.test(s)) os = "iOS";
  else if (/windows/i.test(s)) os = "Windows";
  else if (/cros/i.test(s)) os = "ChromeOS";
  else if (/mac os x|macintosh/i.test(s)) os = "macOS";
  else if (/linux/i.test(s)) os = "Linux";
  let device: DeviceInfo["device"] = "desktop";
  if (/ipad|tablet|kindle|silk|playbook/i.test(s) || (/android/i.test(s) && !/mobile/i.test(s))) device = "tablet";
  else if (/mobi|iphone|ipod|android.*mobile|windows phone/i.test(s)) device = "mobile";
  return { device, os };
}

const SEARCH_HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)google\./, "Google"], [/(^|\.)yandex\.|(^|\.)ya\.ru$/, "Яндекс"], [/(^|\.)bing\.com$/, "Bing"],
  [/(^|\.)duckduckgo\.com$/, "DuckDuckGo"], [/(^|\.)search\.yahoo\./, "Yahoo"], [/(^|\.)baidu\.com$/, "Baidu"],
  [/(^|\.)ecosia\.org$/, "Ecosia"], [/(^|\.)search\.brave\.com$/, "Brave Search"], [/(^|\.)mail\.ru$/, "Mail.ru"],
  [/(^|\.)perplexity\.ai$/, "Perplexity"], [/(^|\.)chatgpt\.com$|(^|\.)openai\.com$/, "ChatGPT"],
];
const SOCIAL_HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)t\.me$|(^|\.)telegram\.(org|me)$|org\.telegram/, "Telegram"], [/(^|\.)vk\.(com|ru)$/, "VK"],
  [/(^|\.)threads\.(net|com)$/, "Threads"], [/(^|\.)instagram\.com$/, "Instagram"], [/(^|\.)facebook\.com$|(^|\.)fb\.com$/, "Facebook"],
  [/(^|\.)(x|twitter)\.com$|(^|\.)t\.co$/, "X/Twitter"], [/(^|\.)reddit\.com$/, "Reddit"], [/(^|\.)youtube\.com$/, "YouTube"],
  [/(^|\.)tiktok\.com$/, "TikTok"], [/(^|\.)whatsapp\.com$/, "WhatsApp"], [/(^|\.)ok\.ru$/, "Одноклассники"], [/(^|\.)dzen\.ru$/, "Дзен"],
];

/**
 * Откуда пришёл посетитель. Сайт отдаёт <meta name="referrer" content="no-referrer">,
 * поэтому внутренние переходы приходят БЕЗ Referer - их отличаем по Sec-Fetch-Site,
 * который браузеры шлют независимо от referrer-policy.
 *   internal | direct | search:<имя> | social:<имя> | referral:<домен> | hidden
 */
export function classifySource(request: Request): string {
  const site = (request.headers.get("sec-fetch-site") || "").toLowerCase();
  const ref = request.headers.get("referer") || request.headers.get("referrer") || "";
  let selfHost = "";
  try { selfHost = new URL(request.url).hostname.replace(/^www\./, ""); } catch {}
  let host = "";
  if (ref) {
    if (/^android-app:\/\/org\.telegram/i.test(ref)) return "social:Telegram";
    try { host = new URL(ref).hostname.toLowerCase().replace(/^www\./, ""); } catch { host = ""; }
  }
  if (site === "same-origin" || (host && selfHost && host === selfHost)) return "internal";
  if (host) {
    for (const [re, name] of SEARCH_HOSTS) if (re.test(host)) return `search:${name}`;
    for (const [re, name] of SOCIAL_HOSTS) if (re.test(host)) return `social:${name}`;
    return `referral:${host.slice(0, 60)}`;
  }
  if (site === "cross-site" || site === "same-site") return "hidden";
  return "direct";
}

export type PageKind = "home" | "profile" | "post" | "api" | "comments" | "more";

async function insertEvents(env: Env, rows: Array<[string, string]>): Promise<void> {
  if (!env.DB?.prepare || !rows.length) return;
  const ts = new Date().toISOString();
  const stmts = rows.map(([type, data]) =>
    env.DB.prepare("INSERT INTO user_events(user_id,event_type,event_data,timestamp) VALUES(0,?,?,?)").bind(type, data, ts)
  );
  try {
    if (typeof (env.DB as any).batch === "function") await env.DB.batch(stmts);
    else for (const s of stmts) await s.run();
  } catch {
    // статистика никогда не должна ломать ответ пользователю
  }
}

/**
 * Учёт одного запроса к сайту. Возвращает класс трафика, чтобы вызывающий код
 * мог дальше вести себя как раньше (логи, исключения для поисковиков).
 *
 * События (только с pr65):
 *   web_pv      kind            - просмотр страницы человеком (home|profile|post)
 *   web_geo     country         - страна, ОДНА на просмотр страницы
 *   web_uv      visitorId       - для подсчёта уникальных посетителей (DISTINCT)
 *   web_dc      asOrganization  - просмотр человеком из дата-центра/VPN
 *   web_dev     device|os       - тип устройства и ОС (с pr66)
 *   web_ref     источник        - internal|direct|search:X|social:X|referral:домен|hidden (с pr66)
 *   web_robot   kind:name:page  - любой не-человек
 *   web_visit   vid|country|page|device|os|source|dc  - тот же просмотр одной строкой (с pr73).
 *               Связка с web_js по vid позволяет строить разбивки ТОЛЬКО по подтверждённым браузером
 *               посетителям: роботы с браузерным User-Agent JS обычно не выполняют.
 * Старые события web_api / web_comments / web_bot_crawl продолжают писаться вызывающим кодом.
 */
export async function trackRequest(
  env: Env,
  request: Request,
  page: PageKind,
  country: string,
  classification?: TrafficClass
): Promise<TrafficClass> {
  const ua = request.headers.get("user-agent") || "";
  const cls = classification ?? classifyTraffic(ua);
  const rows: Array<[string, string]> = [];
  if (cls.kind !== "human") {
    rows.push(["web_robot", `${cls.kind}:${cls.name}:${page}`]);
  } else if (page === "home" || page === "profile" || page === "post") {
    const vid = await visitorId(request, env);
    const geo = (country || "XX").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "XX";
    const dev = parseDevice(ua);
    const src = classifySource(request);
    const org = String((request as any).cf?.asOrganization || "");
    const dc = isDatacenterOrg(org);
    rows.push(["web_pv", page]);
    rows.push(["web_geo", geo]);
    rows.push(["web_uv", vid]);
    rows.push(["web_dev", `${dev.device}|${dev.os}`]);
    rows.push(["web_ref", src]);
    if (dc) rows.push(["web_dc", org.slice(0, 80)]);
    rows.push(["web_visit", [vid, geo, page, dev.device, dev.os, src.replace(/\|/g, "/"), dc ? "1" : "0"].join("|")]);
  }
  await insertEvents(env, rows);
  return cls;
}

/** beacon /api/hit: браузер выполнил JS страницы - сильный признак живого человека. */
export async function trackJsBeacon(env: Env, request: Request): Promise<boolean> {
  const cls = classifyTraffic(request.headers.get("user-agent") || "");
  if (cls.kind !== "human") return false;
  await insertEvents(env, [["web_js", await visitorId(request, env)]]);
  return true;
}

/**
 * Итог запуска скрапера: kind|status|posts|ms|target|error (target и error - с pr74).
 * target - что открывали (@user, @user/post/CODE), error - текст ошибки для админки.
 */
export async function trackScrape(
  env: Env,
  kind: "profile" | "more" | "comments" | "diag",
  status: string,
  posts: number,
  ms: number,
  target = "",
  error = ""
): Promise<void> {
  const clean = (v: string, n: number) => String(v || "").replace(/[|\r\n]+/g, " ").trim().slice(0, n);
  await insertEvents(env, [["scrape", `${kind}|${status}|${Math.max(0, posts | 0)}|${Math.max(0, Math.round(ms))}|${clean(target, 80)}|${clean(error, 900)}`]]);
}

/** Медиана, p95 и т.п. по уже отсортированному массиву. */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/** Seven-day rotating, pseudonymous identifier; no raw address or persistent cookie. */
async function usageVisitor(request: Request, env: Env): Promise<string|null> {
  const ip=request.headers.get('cf-connecting-ip');
  const salt=env.SITE_AUTH_SECRET || env.WEBHOOK_SECRET || env.TELEGRAM_TOKEN;
  if(!ip || !salt)return null;
  const ua=request.headers.get('user-agent') || '';
  const week=Math.floor(Date.now()/(7*86400000));
  return (await sha256Hex(`usage-v1|${week}|${salt}|${ip}|${ua}`)).slice(0,24);
}
export async function trackUsageVisit(env:Env,request:Request):Promise<void>{
  if(classifyTraffic(request.headers.get('user-agent')||'').kind!=='human')return;
  const vid=await usageVisitor(request,env);
  if(vid)await insertEvents(env,[["web_usage_visit",vid]]);
}
export async function trackUsage(env:Env,request:Request,data:{kind?:unknown;author?:unknown;count?:unknown}):Promise<boolean>{
  if(classifyTraffic(request.headers.get('user-agent')||'').kind!=='human')return false;
  const {kind,author,count}=data;
  if(!['search','thread','comments','more'].includes(String(kind)))return false;
  if(kind==='more' && (typeof author!=='string' || !/^[a-z0-9._]{1,30}$/i.test(author)))return false;
  if(kind==='comments' && (!Number.isInteger(count) || Number(count)<1 || Number(count)>100))return false;
  const vid=await usageVisitor(request,env);
  if(!vid)return false;
  const profile=kind==='more' ? (await sha256Hex(`usage-profile|${vid}|${String(author).toLowerCase()}`)).slice(0,24) : '-';
  await insertEvents(env,[["web_usage",JSON.stringify({v:vid,k:kind,p:profile,n:kind==='comments'?count:1})]]);
  return true;
}

// A hosting provider alone is not evidence of automation. Keep short, bounded
// per-isolate windows, using only the existing pseudonymous visitor key.
const bursts=new WeakMap<object,Map<string,{until:number; authors:Set<string>}>>();
export async function bulkTraffic(req:Request,env:Env,author="",now=Date.now()):Promise<boolean>{
  if(env.WEB_BROWSER_ECONOMY!=="1" || !env.DB || !req.headers.get("cf-connecting-ip") ||
     !isDatacenterOrg((req as any).cf?.asOrganization))return false;
  const key=await visitorId(req,env);
  let entries=bursts.get(env.DB);
  if(!entries){entries=new Map();bursts.set(env.DB,entries)}
  let row=entries.get(key);
  if(row && row.until<=now){entries.delete(key);row=undefined}
  if(!row && author){
    if(entries.size>=2000)entries.delete(entries.keys().next().value!);
    row={until:now+300000,authors:new Set()};
    entries.set(key,row);
  }
  if(!row)return false;
  if(author && row.authors.size<=20)row.authors.add(author.toLowerCase());
  return row.authors.size>20;
}
