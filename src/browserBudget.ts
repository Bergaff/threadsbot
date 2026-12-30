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
export async function budgetReport(env:Env){
  const limit=budgetMs(env);
  if(!limit)return "";
  const row=await env.DB.prepare("SELECT value FROM bot_state WHERE scope=? AND state_key='web_browser_ms'")
    .bind("web-browser:"+moscowDay(Date.now())).first<{value:string}>();
  return "Бесплатный сайт с 00:00 МСК — "+(Number(row?.value||0)/60000).toFixed(1)+" / "+limit/60000+" мин";
}
