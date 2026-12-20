import { commentRefreshScope } from "./commentCache";
import type { HttpFirstObservation } from "./threads";
import type { LifecycleRow } from "./browserMetrics";
import type { Env } from "./config";
import { classifyTraffic, percentile } from "./analytics";

export type ExperimentCategory = "profile" | "more" | "comments" | "bot_posts" | "bot_comments";
export type ExperimentMetric = {v:string; c:ExperimentCategory; traffic:string; ms:number; status:number; ok:boolean; success:boolean; quality:string; posts:number; source:string; refresh:boolean; joined:boolean; httpReason:string; httpCount:number; httpPausedAfter:boolean; repeatAgeMs:number | null; result:string};

const requestDetails = new WeakMap<Request, {joined?: boolean; http?:HttpFirstObservation; repeatAgeMs?:number | null}>();
/** Служебное состояние одного запроса живёт только до завершения Worker. */
export function markJoined(request:Request, enabled:boolean): void {
  if (enabled) requestDetails.set(request, {...requestDetails.get(request), joined:true});
}

export function markHttpFirst(request:Request, observation:HttpFirstObservation): void {
  requestDetails.set(request, {...requestDetails.get(request), http:observation});
}

const recentPosts = new WeakMap<object, Map<string, number>>();
/** Только локальный экземпляр, не пользовательский ID; ключи и история не пишутся в D1. */
export async function markCommentRepeat(request:Request, binding:object, username:string, code:string, now=Date.now()):Promise<void> {
  const key=await commentRefreshScope(username,code);
  let map=recentPosts.get(binding); if (!map) { map=new Map(); recentPosts.set(binding,map); }
  const previous=map.get(key);
  map.delete(key); map.set(key,now);
  while (map.size > 5000) { const first=map.keys().next().value as string | undefined; if (!first) break; map.delete(first); }
  const age=previous === undefined || now < previous || now-previous > 3*60*60_000 ? null : now-previous;
  requestDetails.set(request,{...requestDetails.get(request),repeatAgeMs:age});
}

/** No identifiers, URLs, content, cookies or error text are retained. */
export async function makeRequestMetric(request: Request, response: Response, startedAt: number, version: string): Promise<ExperimentMetric | null> {
  const url = new URL(request.url);
  let c:ExperimentCategory;
  if (/^\/api\/profile\/[A-Za-z0-9._%]+$/.test(url.pathname)) c=url.searchParams.get("more")==="1"?"more":"profile";
  else if (/^\/api\/comments\/[A-Za-z0-9._]+\/\d+$/.test(url.pathname)) c="comments";
  else return null;
  let body:any = {};
  try { body = await response.clone().json(); } catch { /* non-JSON failures */ }
  const ok = body.ok === true;
  const partial = body.partial === true;
  const knownQuality = ["complete","partial","confirmed_empty","expected_empty"];
  const quality = c === "comments" ? (knownQuality.includes(body.quality) ? body.quality : (partial ? "partial" : "unknown")) : "unknown";
  const success = ok && (c !== "comments" || (quality === "complete" || quality === "confirmed_empty" || (Array.isArray(body.comments) && body.comments.length > 0)));
  const edge = response.headers.get("X-Viewer-Cache") === "HIT";
  const source = edge ? "edge" : body.cached === true ? "d1_or_shared" : body.source === "http" ? "http" : body.source === "browser" ? "browser" : (c === "comments" && ok && body.cached === false ? "browser" : "unknown");
  const list = c === "comments" ? body.comments : body.posts;
  const knownStatuses = ["post_not_found","user_not_found","access_restricted","session_expired","all_dead","browser_busy","service_error","refresh_cooldown"];
  const result = knownStatuses.includes(body.status) ? body.status : (typeof body.quality === "string" && ["complete","partial","confirmed_empty","expected_empty"].includes(body.quality) ? body.quality : "unknown");
  return {v:version.slice(0,80), c, traffic:classifyTraffic(request.headers.get("user-agent") || "").kind,
    ms:Math.max(0,Date.now()-startedAt), status:response.status, ok, success, quality, posts:Array.isArray(list)?list.length:0,
    source, refresh:url.searchParams.get("refresh")==="1" || url.searchParams.get("nocache")==="1", joined:requestDetails.get(request)?.joined === true, httpReason:requestDetails.get(request)?.http?.reason || "unknown",
    httpCount:Math.max(0,Math.min(1000,requestDetails.get(request)?.http?.count || 0)), httpPausedAfter:requestDetails.get(request)?.http?.pausedAfter === true,
    repeatAgeMs:requestDetails.get(request)?.repeatAgeMs ?? null, result};
}

export async function writeRequestMetric(env:Env, metric:ExperimentMetric | null):Promise<void> {
  if (!metric || !env.DB?.prepare) return;
  try {
    await env.DB.prepare("INSERT INTO user_events(user_id,event_type,event_data,timestamp) VALUES(0,'experiment_request_v1',?,?)")
      .bind(JSON.stringify(metric),new Date().toISOString()).run();
  } catch { /* метрики не изменяют ответ сайта или обработку Telegram */ }
}
export interface RequestMetricRow {c:ExperimentCategory; ts:string; ms:number; ok:boolean; success:boolean; quality:string; posts:number; source:string; traffic:string; refresh:boolean; joined?:boolean}
export interface RequestSummary {category:ExperimentCategory; period:"24h"|"7d"; requests:number; successes:number; errors:number; full:number; partial:number; unknown:number; posts:number; p50:number; p95:number; edge:number; d1:number; http:number; browser:number; refresh:number; joined:number; human:number; robots:number; telegram:number; first:string;
  httpSuccess?:number; httpFew?:number; httpUnavailable?:number; httpException?:number; httpPaused?:number; httpPauseStarts?:number;
  feed0?:number; feed1to4?:number; feed5to9?:number; feed10to19?:number; feed20?:number;
  repeat5m?:number; repeat1h?:number; repeat3h?:number;
  removed?:number; restricted?:number; auth?:number; technical?:number; confirmedEmpty?:number; expectedEmpty?:number}
/** Summaries intentionally keep unknown quality separate from complete. */
export function summarizeRequestMetrics(rows:RequestMetricRow[], now:number):RequestSummary[] {
  const result:RequestSummary[]=[];
  for (const period of ["24h","7d"] as const) for (const category of ["profile","more","comments","bot_posts","bot_comments"] as const) {
    const begin=now-(period === "24h"?1:7)*86_400_000;
    const subset=rows.filter(r=>r.c===category && Date.parse(r.ts)>=begin && Date.parse(r.ts)<=now);
    if (!subset.length) continue;
    const ms=subset.map(r=>Math.max(0,Number(r.ms)||0)).sort((a,b)=>a-b);
    result.push({category,period,requests:subset.length,successes:subset.filter(r=>r.success).length,errors:subset.filter(r=>!r.ok).length,
      full:subset.filter(r=>r.quality==="complete"||r.quality==="confirmed_empty").length,
      partial:subset.filter(r=>r.quality==="partial"||r.quality==="expected_empty").length,
      unknown:subset.filter(r=>r.quality==="unknown").length,posts:subset.reduce((a,r)=>a+(Number(r.posts)||0),0),
      p50:percentile(ms,50),p95:percentile(ms,95),edge:subset.filter(r=>r.source==="edge").length,
      d1:subset.filter(r=>r.source==="d1_or_shared").length,http:subset.filter(r=>r.source==="http").length,
      browser:subset.filter(r=>r.source==="browser").length,refresh:subset.filter(r=>r.refresh).length,joined:subset.filter(r=>r.joined).length,
      human:subset.filter(r=>r.traffic==="human").length,robots:subset.filter(r=>r.traffic!=="human" && r.traffic!=="telegram").length,telegram:subset.filter(r=>r.traffic==="telegram").length,
      first:subset.map(r=>r.ts).sort()[0]});
  }
  return result;
}

export function formatRequestSummary(rows: RequestSummary[] | null, version:string, lifecycle: LifecycleRow[] | null = null):string {
  if (!rows) return "Метрики запросов недоступны";
  if (!rows.length) return `Версия ${version}: метрик запросов пока нет`;
  return [`Версия ${version}; web API и Telegram, скользящие окна UTC:`, ...rows.map(r => {
    const pct=(x:number)=>r.requests ? (x*100/r.requests).toFixed(1) : "-";
    const sessions = lifecycle?.filter(s => s.period === r.period && s.purpose === r.category) || [];
    const seconds = sessions.reduce((n,s) => n + s.seconds,0);
    const ratio = sessions.length ? `; браузер ≈${(seconds*100/r.requests).toFixed(1)} с/100 запросов, ${r.successes ? (seconds*100/r.successes).toFixed(1) : "-"} с/100 успехов` : "; браузер/100: нет данных";
    const httpProbe = r.category === "profile" && r.httpSuccess !== undefined
      ? `; HTTP-first: успех ${r.httpSuccess}, мало постов ${r.httpFew}, нет данных ${r.httpUnavailable}, исключения ${r.httpException}, пауза ${r.httpPaused}, новых пауз ${r.httpPauseStarts}; постов 0/1–4/5–9/10–19/20+: ${r.feed0}/${r.feed1to4}/${r.feed5to9}/${r.feed10to19}/${r.feed20}` : "";
    const statuses = (r.category === "comments" || r.category === "bot_comments") && r.removed !== undefined
      ? `; удалено/не найдено ${r.removed}, ограничение ${r.restricted}, явная авторизация ${r.auth}, технический сбой ${r.technical}, подтверждённый ноль ${r.confirmedEmpty}, пусто при ожидаемых ${r.expectedEmpty}` : "";
    const repeat = r.category === "comments" && r.repeat5m !== undefined
      ? `; локальные повторы до 5 мин/1 ч/3 ч: ${r.repeat5m}/${r.repeat1h}/${r.repeat3h}` : "";
    return `${r.period} ${r.category}: запросы ${r.requests}; успех ${r.successes}; ошибки ${r.errors} (${pct(r.errors)}%); полно по счётчику ${r.full} (${pct(r.full)}%), частично ${r.partial}, неизвестно ${r.unknown}; элементов в результатах ${r.posts}; ожидание p50/p95 ${(r.p50/1000).toFixed(1)}/${(r.p95/1000).toFixed(1)} с; Edge ${r.edge}, D1/ожидание ${r.d1}, HTTP ${r.http}, браузер ${r.browser}, объединено ${r.joined}, refresh ${r.refresh}; UA: люди ${r.human}, прочие ${r.robots}, Telegram ${r.telegram}${ratio}${httpProbe}${statuses}${repeat}; первый учтённый ${r.first}`;
  }), "Только завершённые запросы после включения; неизвестное качество не считается полным. Время ответа не равно времени браузера; задержка TG включает отправку сообщений. Расчёт браузера приблизительный: только завершённые сессии этой версии, охват может быть неполным. Повторы видны только внутри одного экземпляра Worker."].join("\n");
}

/** Telegram outcomes contain no message text, account names, user IDs or post IDs. */
export function newBotMetric(env:Env, category:"bot_posts"|"bot_comments"):ExperimentMetric {
  return {v:String(env.VERSION||"unknown").slice(0,80),c:category,traffic:"telegram",ms:0,status:0,ok:false,success:false,
    quality:"unknown",posts:0,source:"unknown",refresh:false,joined:false,httpReason:"unknown",httpCount:0,httpPausedAfter:false,repeatAgeMs:null,result:"unknown"};
}
