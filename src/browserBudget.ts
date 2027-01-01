import type { Env } from "./config";

// Free website traffic only. Reserve before launch so cancelled requests still
// count. Replace the estimate with observed time when the browser closes.
export const moscowDay = (now:number) => new Date(now + 10800000).toISOString().slice(0,10);
export class BudgetReached extends Error {}
type Reservation = {scope:string; held:number};
export function budgetMs(env:Env) {
  const minutes=Number(env.FREE_WEB_BROWSER_MINUTES);
  return Number.isInteger(minutes)&&minutes>0&&minutes<=1440 ? minutes*60000 : 0;
}
export async function reserveBrowser(env:Env, free:boolean, now=Date.now()):Promise<Reservation|undefined>{
  const limit=budgetMs(env);
  if(!free||!limit)return;
  const held=10000, scope="web-browser:"+moscowDay(now);
  const result=await env.DB.prepare(`INSERT INTO bot_state(scope,state_key,value,updated_at)
    VALUES(?,'web_browser_ms',?,?)
    ON CONFLICT(scope,state_key) DO UPDATE SET
      value=CAST(bot_state.value AS INTEGER)+?,updated_at=excluded.updated_at
    WHERE CAST(bot_state.value AS INTEGER)+?<=?`)
    .bind(scope,String(held),new Date(now).toISOString(),held,held,limit).run();
  if(!result.meta.changes)throw new BudgetReached();
  return {scope,held};
}
export async function settleBrowser(env:Env,r:Reservation|undefined,ms:number){
  if(!r)return;
  await env.DB.prepare(`UPDATE bot_state SET value=MAX(0,CAST(value AS INTEGER)+?)
    WHERE scope=? AND state_key='web_browser_ms'`).bind(Math.max(0,ms)-r.held,r.scope)
    .run().catch(()=>console.warn("[BROWSER] reservation retained"));
}
export function nextReset(now=Date.now()){
  return Date.parse(moscowDay(now)+"T00:00:00+03:00")+86400000;
}

export function budgetResponse(reason="daily",now=Date.now()){
  const resetAt=nextReset(now);
  return Response.json({ok:false,status:"web_budget",reason,resetAt},{
    status:429,headers:{"cache-control":"private, no-store","retry-after":String(Math.ceil((resetAt-now)/1000))}
  });
}

async function usedMs(env:Env,now:number){
  const row=await env.DB.prepare("SELECT value FROM bot_state WHERE scope=? AND state_key='web_browser_ms'")
    .bind("web-browser:"+moscowDay(now)).first<{value:string}>();
  return Number(row?.value||0);
}

function mode(env:Env,used:number){
  const cap=budgetMs(env), soft=Number(env.FREE_WEB_ECONOMY_MINUTES)*60000;
  if(cap && used+10000>cap)return "blocked";
  return cap && soft>0 && soft<cap && used>=soft ? "economy" : "normal";
}

// Called only after cache / public HTTP misses. The atomic reservation still
// enforces the ceiling when concurrent requests see the same snapshot.
export async function browserMode(env:Env,free:boolean,now=Date.now()){
  if(!free||!budgetMs(env))return "normal";
  return mode(env,await usedMs(env,now));
}

export async function budgetReport(env:Env){
  const limit=budgetMs(env);
  if(!limit)return "";
  const used=await usedMs(env,Date.now());
  const label={normal:"обычный режим",economy:"экономный режим",blocked:"новые запуски приостановлены"};
  return "Бесплатный сайт с 00:00 МСК — "+(used/60000).toFixed(1)+" / "+limit/60000+" мин · "+label[mode(env,used)];
}

const moreScope=(author:string,now:number)=>"more:"+moscowDay(now)+":"+author.toLowerCase().replace(/^@/,"");

// A fast rejection avoids waiting for a browser slot. The insert below still
// decides who may launch when two requests race.
export async function economyMoreUsed(env:Env,author:string,now=Date.now()){
  return !!await env.DB.prepare("SELECT 1 FROM bot_state WHERE scope=? AND state_key='web_eco_more'")
    .bind(moreScope(author,now)).first();
}

// One shared attempt per author per Moscow calendar day, across Worker isolates.
// Use an atomic insert instead of a read followed by a write.
export async function claimEconomyMore(env:Env,author:string,now=Date.now()){
  const scope=moreScope(author,now);
  const result=await env.DB.prepare(`INSERT INTO bot_state(scope,state_key,value,updated_at)
    VALUES(?,'web_eco_more','1',?) ON CONFLICT(scope,state_key) DO NOTHING`)
    .bind(scope,new Date(now).toISOString()).run();
  return result.meta.changes===1;
}
