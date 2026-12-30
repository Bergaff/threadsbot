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
