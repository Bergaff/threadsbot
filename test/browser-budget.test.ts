import {it,expect} from "vitest";
import { DatabaseSync } from "node:sqlite";
import { reserveBrowser, settleBrowser, BudgetReached, moscowDay } from "../src/browserBudget";
import type {Env} from "../src/config";

it("reserves atomically, accounts for cancellations, bypasses paid work and resets at midnight MSK",async()=>{
  const sql=new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE bot_state(scope TEXT,state_key TEXT,value TEXT,updated_at TEXT,PRIMARY KEY(scope,state_key))");
  const env={FREE_WEB_BROWSER_MINUTES:"1",DB:{prepare(q:string){
    return {bind(...args:any[]){return {async run(){return {meta:sql.prepare(q).run(...args)}}}}}
  }}} as unknown as Env;
  const now=Date.parse("2026-12-30T20:59:59Z");
  const reservations=await Promise.all(Array.from({length:6},()=>reserveBrowser(env,true,now)));
  await expect(reserveBrowser(env,true,now)).rejects.toBeInstanceOf(BudgetReached);
  expect(await reserveBrowser(env,false,now)).toBeUndefined();
  await settleBrowser(env,reservations[0],0);
  const last=await reserveBrowser(env,true,now);
  await settleBrowser(env,last,15000);
  expect(moscowDay(now+1000)).toBe("2026-12-31");
  expect(await reserveBrowser(env,true,now+1000)).toBeDefined();
  await expect(reserveBrowser(env,true,now)).rejects.toBeInstanceOf(BudgetReached);
  expect(sql.prepare("SELECT value FROM bot_state ORDER BY scope").all().map((row:{value?:unknown})=>Number(row.value))).toEqual([65000,10000]);
  sql.close();
});

import {browserMode, budgetResponse, nextReset} from "../src/browserBudget";
it("changes mode at 40 and stops new reservations near 90, preserving paid access",async()=>{
  let minutes=39;
  const env={FREE_WEB_BROWSER_MINUTES:"90",FREE_WEB_ECONOMY_MINUTES:"40",
    DB:{prepare:()=>({bind:()=>({first:async()=>({value:String(minutes*60000)})})})}} as unknown as Env;
  expect(await browserMode(env,true)).toBe("normal");
  minutes=40;
  expect(await browserMode(env,true)).toBe("economy");
  minutes=90;
  expect(await browserMode(env,true)).toBe("blocked");
  expect(await browserMode(env,false)).toBe("normal");
});
it("sends a single absolute reset instant across the year boundary",async()=>{
  const now=Date.parse("2026-12-31T20:59:58.500Z");
  const res=budgetResponse("daily",now);
  expect(res.headers.get("retry-after")).toBe("2");
  expect(await res.json()).toMatchObject({resetAt:Date.parse("2027-01-01T00:00:00+03:00")});
  expect(nextReset(now+1500)).toBe(nextReset(now)+86400000);
});

it("shares an atomic economy continuation across readers, resets it at midnight MSK",async()=>{
 const {claimEconomyMore,economyMoreUsed}=await import("../src/browserBudget");
 const sql=new DatabaseSync(":memory:");
 sql.exec("CREATE TABLE bot_state(scope TEXT,state_key TEXT,value TEXT,updated_at TEXT,PRIMARY KEY(scope,state_key))");
 const env={DB:{prepare(q:string){return {bind(...args:any[]){return {
   async run(){return {meta:sql.prepare(q).run(...args)}},
   async first(){return sql.prepare(q).get(...args)}
 }}}}}} as unknown as Env;
 const now=Date.parse("2027-01-01T20:59:59Z");
 const attempts=await Promise.all(["@Zuck","zuck","ZUCK"].map(author=>claimEconomyMore(env,author,now)));
 expect(attempts.filter(Boolean)).toHaveLength(1);
 expect(await economyMoreUsed(env,"Zuck",now)).toBe(true);
 expect(await economyMoreUsed(env,"Zuck",now+1000)).toBe(false);
 expect(await claimEconomyMore(env,"other",now)).toBe(true);
 expect(await claimEconomyMore(env,"zuck",now+1000)).toBe(true);
 sql.close();
});
