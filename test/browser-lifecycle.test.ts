import { beforeEach, describe, expect, it, vi } from "vitest";
const mocked = vi.hoisted(() => ({launch:vi.fn()}));
vi.mock("@cloudflare/playwright", () => ({launch:mocked.launch}));
import { _openBrowserForTest, _closeBrowserForTest } from "../src/threads";
import { formatBrowserLifecycle } from "../src/browserMetrics";

function setup(flag = "1") {
  const events: Array<{type:string;data:string}> = [];
  const DB = {prepare(sql:string) { let args:any[]=[]; const stmt = {
    bind(...v:any[]) { args=v; return stmt; },
    async first() {return null;},
    async run() { if (sql.includes("VALUES(0,?,?,?)")) events.push({type:args[0], data:args[1]}); return {}; }
  }; return stmt; }};
  const env:any={DB,BROWSER:{},VERSION:"test-version",BROWSER_LIFECYCLE_METRICS:flag};
  const account:any={name:"mock",cookies:JSON.stringify([{name:"sessionid",value:"test-only",domain:".threads.com",path:"/"}]),hourly_requests:0,hourly_reset:""};
  return {env,account,events};
}
function browser(closeFails=false) {
  return {newContext:vi.fn(async()=>({addCookies:vi.fn(async()=>{}),newPage:vi.fn(async()=>({}))})),
    close:vi.fn(async()=>{if(closeFails) throw Error("close error");})};
}
beforeEach(()=>mocked.launch.mockReset());
describe("учёт жизненного цикла браузера",()=>{
  it("успешный launch и close: одна агрегированная запись без данных аккаунта",async()=>{
    const {env,account,events}=setup(); const b=browser(); mocked.launch.mockResolvedValue(b);
    const opened=await _openBrowserForTest(env,account,"comments"); await _closeBrowserForTest(env,opened);
    const entries=events.filter(e=>e.type==="browser_lifecycle_v1"); expect(entries).toHaveLength(1);
    expect(JSON.parse(entries[0].data)).toMatchObject({v:"test-version",p:"comments",o:"opened",a:1,c:"ok"});
    expect(entries[0].data).not.toContain("mock"); expect(b.close).toHaveBeenCalledTimes(1);
  });
  it("ошибка до launch отличается от ошибки инициализации после launch",async()=>{
    const first=setup(); mocked.launch.mockRejectedValueOnce(Error("launch failed"));
    await expect(_openBrowserForTest(first.env,first.account,"profile")).rejects.toThrow();
    expect(JSON.parse(first.events.find(e=>e.type==="browser_lifecycle_v1")!.data)).toMatchObject({o:"launch_error",c:"not_opened"});
    const second=setup(); const b=browser(); b.newContext.mockRejectedValueOnce(Error("init failed")); mocked.launch.mockResolvedValueOnce(b);
    await expect(_openBrowserForTest(second.env,second.account,"profile")).rejects.toThrow();
    expect(b.close).toHaveBeenCalledTimes(1);
    expect(JSON.parse(second.events.find(e=>e.type==="browser_lifecycle_v1")!.data)).toMatchObject({o:"init_error",c:"ok"});
  });
  it("ошибка close учитывается, а при выключенном флаге запись отсутствует",async()=>{
    const a=setup(); mocked.launch.mockResolvedValueOnce(browser(true));
    const opened=await _openBrowserForTest(a.env,a.account,"comments"); await _closeBrowserForTest(a.env,opened);
    expect(JSON.parse(a.events.find(e=>e.type==="browser_lifecycle_v1")!.data)).toMatchObject({o:"opened",c:"error"});
    const b=setup("0"); mocked.launch.mockResolvedValueOnce(browser());
    await _closeBrowserForTest(b.env,await _openBrowserForTest(b.env,b.account,"comments"));
    expect(b.events.some(e=>e.type==="browser_lifecycle_v1")).toBe(false);
  });
  it("повтор после лимита учитывается отдельно, с причиной предыдущей неудачи", async () => {
    const {env,account,events}=setup();
    mocked.launch.mockRejectedValueOnce(Error("429")).mockResolvedValueOnce(browser());
    const opened=await _openBrowserForTest(env,account,"comments"); await _closeBrowserForTest(env,opened);
    const records=events.filter(e=>e.type==="browser_lifecycle_v1").map(e=>JSON.parse(e.data));
    expect(records).toEqual([expect.objectContaining({o:"launch_error",a:1,r:"rate_limit"}),expect.objectContaining({o:"opened",a:2,c:"ok"})]);
  }, 10_000);
  it("отчёт не выдаёт отсутствие данных за ноль и показывает ограничение охвата",()=>{
    expect(formatBrowserLifecycle([],"v")).toContain("данных пока нет");
    expect(formatBrowserLifecycle([{purpose:"comments",period:"24h",attempts:3,launched:2,launchErrors:1,initErrors:1,closed:2,closeErrors:0,retries:1,rateLimits:1,seconds:24}],"v")).toContain("Незавершённые попытки");
  });
});
