import {expect, it, vi} from "vitest";
import {storeAdmin} from "../src/storeAdmin";
import type {Env} from "../src/config";

it("keeps missing settings visible when D1 is unavailable, without exposing secrets",async()=>{
  const html=await (await storeAdmin(new Request("https://x.test/admin/store"),{
    SITE_AUTH_SECRET:"secret-hidden", ROLLYPAY_API_KEY:"secret-hidden",
  } as Env)).text();
  expect(html).toContain("STORE_ENABLED=1");
  expect(html).toContain("history,day,export,watch,premium");
  expect(html).toContain("Проверьте привязку DB");
  expect(html).not.toContain("secret-hidden");
});

it("flags a stalled cron and an incomplete Telegram update list only on demand",async()=>{
  const env={STORE_ENABLED:"1",WEBHOOK_SECRET:"secret-hidden",TELEGRAM_TOKEN:"secret-hidden",
    DB:{prepare:()=>({all:async()=>({results:[]}),bind:()=>({first:async()=>({value:String(Date.now()-1200000)})})})}} as unknown as Env;
  const fetch=vi.fn(async()=>Response.json({ok:true,result:{url:"https://x.test/telegram/secret-hidden",allowed_updates:["message"]}}));
  vi.stubGlobal("fetch",fetch);
  try {
    const page=async(query:string)=>(await storeAdmin(new Request("https://x.test/admin/store"+query),env)).text();
    expect(await page("")).toContain("Проверьте расписание");
    expect(fetch).not.toHaveBeenCalled();
    const html=await page("?telegram=1");
    expect(html).toContain("Неполный список событий");
    expect(html).not.toContain("secret-hidden");
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {vi.unstubAllGlobals()}
});
