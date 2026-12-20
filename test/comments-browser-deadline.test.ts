import { beforeEach, describe, expect, it, vi } from "vitest";
const mock=vi.hoisted(()=>({launch:vi.fn()}));
vi.mock("@cloudflare/playwright",()=>({launch:mock.launch}));
import { fetchCommentsByCode } from "../src/threads";
function env() {
  const account={name:"test",cookies:JSON.stringify([{name:"sessionid",value:"test-only",domain:".threads.com",path:"/"}]),hourly_requests:0,hourly_reset:""};
  const DB:any={prepare(sql:string){const stmt:any={bind(){return stmt;},async first(){return /SELECT name,cookies,hourly_requests,hourly_reset FROM threads_accounts/.test(sql)?account:null;},async run(){return {meta:{changes:1}}},async all(){return {results:[]}}};return stmt;}};
  return {DB,BROWSER:{},COMMENTS_DEADLINE_SECONDS:"1"} as any;
}
function browser() {
  const page={on:vi.fn(),goto:vi.fn(()=>new Promise(()=>{}))};
  const context={addCookies:vi.fn(async()=>{}),newPage:vi.fn(async()=>page)};
  return {newContext:vi.fn(async()=>context),close:vi.fn(async()=>{})};
}
beforeEach(()=>mock.launch.mockReset());
describe("deadline Playwright mock",()=>{
  it("зависший переход отменяется, браузер закрывается, пустота не выдаётся за ноль",async()=>{
    const b=browser(); mock.launch.mockResolvedValue(b);
    const result=await fetchCommentsByCode(env(),"user","CODE123",30,1,"comments",true);
    expect(result).toMatchObject({status:"service_error",data:null});expect(b.close).toHaveBeenCalledTimes(1);
  },5000);
  it("поздно открывшийся браузер закрывается после истечения срока",async()=>{
    const b=browser();mock.launch.mockImplementation(()=>new Promise(r=>setTimeout(()=>r(b),1200)));
    const result=await fetchCommentsByCode(env(),"user","CODE123",30,1,"comments",true);
    expect(result.status).toBe("service_error");
    await new Promise(r=>setTimeout(r,350));expect(b.close).toHaveBeenCalledTimes(1);
  },5000);
});
