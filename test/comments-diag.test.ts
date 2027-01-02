import { beforeEach, describe, expect, it, vi } from "vitest";

// Скрапер замокан: проверяем маршрутизацию, кэш, статусы и диагностику, а не живой Threads
const threadsMock = vi.hoisted(() => ({
  fetchComments: vi.fn(),
  fetchCommentsByCode: vi.fn(),
  fetchProfileWithPosts: vi.fn(),
  fetchPublicProfile: vi.fn(),
}));
vi.mock("../src/threads", async (orig) => ({ ...(await orig<any>()), ...threadsMock, logSystem: async () => {} }));

import worker from "../src/index";
import { hasReplies, isPostCode, postCodeFromUrl, postCodeOf } from "../src/postCode";
import { diagDue, formatDiagTelegram, lastCronAt, parseCount, pickPostForComments, runDiagnostics } from "../src/diagnostics";
import { renderDiagSection, renderScrapeErrors } from "../src/admin";
import { Database } from "../src/db";
import { commentRefreshScope } from "../src/commentCache";

const ctx: any = { waitUntil: (p: Promise<unknown>) => { p?.catch?.(() => {}); }, passThroughOnException() {} };

function makeEnv(scrapeRows: Array<{ k: string; ts: string }> = [], alive = 2) {
  const events: Array<{ type: string; data: string }> = [];
  const state = new Map<string, string>();
  const cacheSets: string[] = [];
  const v2Cache = new Map<string, { data: string; cached_at: string }>();
  const DB: any = {
    prepare(sql: string) {
      let args: any[] = [];
      const stmt: any = {
        bind: (...a: any[]) => { args = a; return stmt; },
        run: async () => {
          if (/DELETE FROM bot_state WHERE scope=/.test(sql)) state.delete(`${args[0]}|${args[1]}`);
          if (/INSERT INTO user_events/.test(sql)) events.push({ type: String(args[args.length - 3] ?? args[1]), data: String(args[args.length - 2] ?? args[2]) });
          if (/INSERT INTO bot_state/.test(sql) && /WHERE CAST\(bot_state.value AS INTEGER\) < \?/.test(sql)) {
            const k=`${args[0]}|${args[1]}`, old=state.get(k);
            if (old == null || Number(old) < Number(args[4])) {state.set(k,String(args[2]));return {meta:{changes:1}};}
            return {meta:{changes:0}};
          }
          if (/INSERT INTO bot_state/.test(sql)) state.set(`${args[0]}|${args[1]}`, String(args[2]));
          if (/INTO cache/i.test(sql)) {
            cacheSets.push(String(args[0]));
            if (sql.includes("'comments_v2'")) {
              const prev=v2Cache.get(args[0]);
              const [key,data,ts,kind,started,,cutoff]=args;
              const prevKind=prev ? JSON.parse(prev.data).kind : "";
              if (!prev || kind === "invalid" || (prev.cached_at < started && (kind === "complete" || prev.cached_at < cutoff || prevKind !== "complete"))) v2Cache.set(key,{data,cached_at:ts});
            }
          }
          return { meta: { changes: 0 } };
        },
        first: async () => {
          if (sql.includes("web_browser_ms")) return {value:state.get("eco-ms")||"0"};
          if (/SELECT 1 AS x/.test(sql)) return { x: 1 };
          if (/FROM cache/i.test(sql) && args[1] === "comments_v2") return v2Cache.get(args[0]) || null;
          if (/FROM bot_state/.test(sql)) { const v = state.get(`${args[0]}|${args[1]}`); return v == null ? null : { value: v }; }
          if (/FROM threads_accounts/.test(sql) && /SUM\(enabled/.test(sql)) return { total: 3, enabled: 3, alive };
          return null;
        },
        all: async () => {
          if (/event_type='scrape'/.test(sql)) return { results: scrapeRows };
          return { results: [] };
        },
      };
      return stmt;
    },
    async batch(stmts: any[]) { for (const s of stmts) await s.run(); return []; },
  };
  const env: any = { DB, BROWSER: {}, WEBHOOK_SECRET: "s", BOT_USERNAME: "threadsreaderbot" };
  return { env, events, state, cacheSets };
}

beforeEach(() => {
  for (const f of Object.values(threadsMock)) f.mockReset();
});

describe("post code helpers", () => {
  it("extracts the post code from links and ids", () => {
    expect(postCodeFromUrl("https://www.threads.com/@zuck/post/DAbc_12-xY")).toBe("DAbc_12-xY");
    expect(postCodeFromUrl("/@zuck/post/DAbc_12-xY/media")).toBe("DAbc_12-xY");
    expect(postCodeFromUrl("https://www.threads.com/@zuck")).toBeNull();
    expect(postCodeOf({ id: "DPhoto123" })).toBe("DPhoto123");
    expect(postCodeOf({ id: "1" })).toBe("");
    expect(isPostCode("a/b")).toBe(false);
    expect(hasReplies("12")).toBe(true);
    expect(hasReplies("0")).toBe(false);
    expect(hasReplies("")).toBe(false);
  });
});

describe("/api/comments", () => {
  it("opens comments by post code directly, not by guessing the post number", async () => {
    const { env } = makeEnv();
    threadsMock.fetchCommentsByCode.mockResolvedValue({ status: "ok", data: [{ author: "@a", text: "привет" }], account: "1" });
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/comments/zuck/3?code=DAbc_12-xY&r=1"), env, ctx);
    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.comments).toHaveLength(1);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledWith(env, "zuck", "DAbc_12-xY", 30, 1);
    expect(threadsMock.fetchComments).not.toHaveBeenCalled();
  });

  it("a scraper failure is an error, not 'no comments', and is logged with details", async () => {
    const { env, events } = makeEnv();
    threadsMock.fetchCommentsByCode.mockResolvedValue({ status: "service_error", data: null, error: "[1] страница поста пустая" });
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/comments/zuck/0?code=DAbc_12-xY"), env, ctx);
    expect(res.status).toBe(503);
    const body: any = await res.json();
    expect(body.ok).toBe(false);
    expect(body.status).toBe("service_error");
    expect(body.comments).toBeUndefined();
    await new Promise((r) => setTimeout(r, 0));
    const scrape = events.find((e) => e.type === "scrape");
    expect(scrape?.data).toContain("comments|service_error|0|");
    expect(scrape?.data).toContain("@zuck/post/DAbc_12-xY");
    expect(scrape?.data).toContain("страница поста пустая");
  });

  it("an empty result is not cached and is flagged when the counter shows replies", async () => {
    const { env, events, cacheSets } = makeEnv();
    threadsMock.fetchCommentsByCode.mockResolvedValue({ status: "ok", data: [], account: "2" });
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/comments/zuck/0?code=DAbc_12-xY&r=1"), env, ctx);
    const body: any = await res.json();
    expect(body).toMatchObject({ ok: true, comments: [], expected: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(cacheSets).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(events.find((e) => e.type === "scrape")?.data).toContain("comments|empty_but_replies|0|");
  });

  it("1 из ~40 - статус partial, не кэшируется и передаётся число ответов (pr86)", async () => {
    const { env, events, cacheSets } = makeEnv();
    threadsMock.fetchCommentsByCode.mockResolvedValue({ status: "ok", data: [{ author: "@a", text: "hi" }], account: "2", partial: true, error: "[2] собрано 1 из ~40" });
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/comments/zuck/0?code=DAbc_12-xY&r=40"), env, ctx);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledWith(env, "zuck", "DAbc_12-xY", 30, 40);
    const body: any = await res.json();
    expect(body).toMatchObject({ ok: true, partial: true, expected: 40 });
    expect(body.comments).toHaveLength(1);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(cacheSets).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 0));
    const scrape = events.find((e) => e.type === "scrape")?.data || "";
    expect(scrape).toContain("comments|partial|1|");
    expect(scrape).toContain("Собрано 1 из ~40 по счётчику");
  });

  it("с флагом объединяет 10 одновременных запросов к коду поста, но не повтор после завершения", async () => {
    const { env, events } = makeEnv(); env.COMMENTS_SINGLEFLIGHT = "1";
    let finish!: (value: any) => void;
    threadsMock.fetchCommentsByCode.mockImplementationOnce(() => new Promise(r => { finish = r; }));
    const req = () => new Request("https://threadsviewer.online/api/comments/zuck/3?code=DAbc_12-xY&r=2");
    const calls = Array.from({length: 10}, () => worker.fetch(req(), env, ctx));
    // Разрешаем асинхронным проверкам и mock D1 дойти до сборщика.
    for (let i=0; i<50 && !finish; i++) await new Promise(r => setTimeout(r, 0));
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(1);
    finish({status:"ok", data:[{author:"a",text:"hello"}]});
    const responses = await Promise.all(calls);
    expect(responses.map(r => r.status)).toEqual(Array(10).fill(200));
    await new Promise(r=>setTimeout(r,0));
    expect(events.filter(e=>e.type==="scrape")).toHaveLength(1);
    threadsMock.fetchCommentsByCode.mockResolvedValueOnce({status:"ok",data:[]});
    await worker.fetch(req(), env, ctx);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(2);
  });
  it("старый путь без флага не объединяет обращения", async () => {
    const { env } = makeEnv();
    threadsMock.fetchCommentsByCode.mockResolvedValue({status:"ok",data:[]});
    const req = () => new Request("https://threadsviewer.online/api/comments/zuck/0?code=DAbc_12-xY");
    await Promise.all([worker.fetch(req(),env,ctx), worker.fetch(req(),env,ctx)]);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(2);
  });
  it("v2: результат кешируется по коду, а изменение индекса не меняет пост", async () => {
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1";
    threadsMock.fetchCommentsByCode.mockResolvedValue({status:"ok",data:[{author:"a",text:"x"}],expected:1,expectedConfirmed:true});
    const req=(index:number) => new Request(`https://threadsviewer.online/api/comments/zuck/${index}?code=DAbc_12-xY&r=1`);
    const a=await worker.fetch(req(1),env,ctx); expect((await a.json() as any).cached).toBe(false);
    const b=await worker.fetch(req(9),env,ctx); expect((await b.json() as any).cached).toBe(true);
    expect(b.headers.get("cache-control")).toBe("no-store");
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(1);
  });
  it("v2: отсутствующий r не является нулём; устаревшие индексы не кешируются", async () => {
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1";
    threadsMock.fetchCommentsByCode.mockResolvedValue({status:"ok",data:[],expected:0});
    const req=()=>new Request("https://threadsviewer.online/api/comments/zuck/1?code=DAbc_12-xY");
    expect(await (await worker.fetch(req(),env,ctx)).json()).toMatchObject({unknown:true,comments:[]});
    await worker.fetch(req(),env,ctx); expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(2);
    threadsMock.fetchComments.mockResolvedValue({status:"ok",data:[{author:"a",text:"x"}]});
    const index=()=>new Request("https://threadsviewer.online/api/comments/zuck/1");
    await worker.fetch(index(),env,ctx); await worker.fetch(index(),env,ctx);
    expect(threadsMock.fetchComments).toHaveBeenCalledTimes(2);
  });
  it("v2 refresh: общий таймер сохраняет ответ и позволяет обновить по истечении", async () => {
    const {env,state}=makeEnv(); env.COMMENTS_CACHE_V2="1"; env.COMMENTS_REFRESH_COOLDOWN_SECONDS="120";
    threadsMock.fetchCommentsByCode.mockResolvedValue({status:"ok",data:[{author:"a",text:"x"}],expected:1,expectedConfirmed:true});
    const makeReq=()=>new Request("https://threadsviewer.online/api/comments/zuck/1?code=DAbc_12-xY&r=1&refresh=1", {headers:{"cf-connecting-ip":"203.0.113.7"}});
    const first:any=await (await worker.fetch(makeReq(),env,ctx)).json();
    expect(first).toMatchObject({ok:true,cached:false}); expect(first.retryAfter).toBeGreaterThan(0);
    const second:any=await (await worker.fetch(makeReq(),env,ctx)).json();
    expect(second).toMatchObject({ok:true,cached:true}); expect(second.retryAfter).toBeGreaterThan(0);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(1);
    const scope=await commentRefreshScope("zuck","DAbc_12-xY");
    expect(scope).not.toContain("zuck"); expect(scope).not.toContain("DAbc_12-xY");
    state.set(`${scope}|comment_refresh`,String(Date.now()-121_000));
    await worker.fetch(makeReq(),env,ctx); expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(2);
  });
  it("v2: неполный сбор не перезаписывает свежий полноценный ответ", async () => {
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1";
    threadsMock.fetchCommentsByCode.mockResolvedValueOnce({status:"ok",data:[{author:"a",text:"x"},{author:"b",text:"y"}],expected:2,expectedConfirmed:true})
      .mockResolvedValueOnce({status:"ok",data:[{author:"a",text:"x"}],expected:2,expectedConfirmed:true,partial:true});
    const url="https://threadsviewer.online/api/comments/zuck/1?code=DAbc_12-xY&r=2";
    await worker.fetch(new Request(url,{headers:{"cf-connecting-ip":"203.0.113.3"}}),env,ctx);
    await new Promise(r=>setTimeout(r,2));
    const partial:any=await (await worker.fetch(new Request(url+"&refresh=1",{headers:{"cf-connecting-ip":"203.0.113.3"}}),env,ctx)).json();
    expect(partial.partial).toBe(true);
    const cached:any=await (await worker.fetch(new Request(url,{headers:{"cf-connecting-ip":"203.0.113.3"}}),env,ctx)).json();
    expect(cached).toMatchObject({quality:"complete",cached:true}); expect(cached.comments).toHaveLength(2);
  });
  it("v2: ограничения автора инвалидируют сохранённый ответ",async()=>{
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1";
    threadsMock.fetchCommentsByCode.mockResolvedValueOnce({status:"ok",data:[{author:"a",text:"x"}],expected:1,expectedConfirmed:true})
      .mockResolvedValue({status:"access_restricted",data:null});
    const url="https://threadsviewer.online/api/comments/zuck/1?code=DAbc_12-xY&r=1";
    const request=(suffix="")=>new Request(url+suffix,{headers:{"cf-connecting-ip":"203.0.113.4"}});
    await worker.fetch(request(),env,ctx);
    expect((await worker.fetch(request("&refresh=1"),env,ctx)).status).toBe(403);
    expect((await worker.fetch(request(),env,ctx)).status).toBe(403);
  });
  it("v2: известный запрет возвращается без нового запуска браузера",async()=>{
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1";
    threadsMock.fetchCommentsByCode.mockResolvedValueOnce({status:"access_restricted",data:null});
    const req=()=>new Request("https://threadsviewer.online/api/comments/zuck/1?code=DeniedPost123",{headers:{"cf-connecting-ip":"203.0.113.22"}});
    expect((await worker.fetch(req(),env,ctx)).status).toBe(403);
    env.BROWSER=undefined;
    expect((await worker.fetch(req(),env,ctx)).status).toBe(403);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(1);
  });
  it("v2: старый параллельный сбор не выдаётся после обнаруженного ограничения",async()=>{
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1";
    let finish!: (value:any)=>void;
    threadsMock.fetchCommentsByCode.mockImplementationOnce(()=>new Promise(r=>{finish=r;}))
      .mockResolvedValueOnce({status:"access_restricted",data:null});
    const url="https://threadsviewer.online/api/comments/zuck/1?code=RacePost123&r=1";
    const request=(suffix="")=>new Request(url+suffix,{headers:{"cf-connecting-ip":"203.0.113.21"}});
    const older=worker.fetch(request(),env,ctx);
    for(let i=0;i<50&&!finish;i++) await new Promise(r=>setTimeout(r,0));
    expect(finish).toBeDefined();
    await new Promise(r=>setTimeout(r,3));
    const denied=await worker.fetch(request("&refresh=1"),env,ctx);
    expect(denied.status).toBe(403);
    finish({status:"ok",data:[{author:"a",text:"stale"}],expected:1,expectedConfirmed:true});
    const result=await older; expect(result.status).toBe(403);
    expect(JSON.stringify(await result.json())).not.toContain("stale");
  });
  it("v2: одновременные обычный запрос и refresh могут ожидать один сбор",async()=>{
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1"; env.COMMENTS_SINGLEFLIGHT="1";
    let finish!: (value:any)=>void; threadsMock.fetchCommentsByCode.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
    const url="https://threadsviewer.online/api/comments/zuck/1?code=DAbc_12-xY&r=1";
    const request=(suffix="")=>new Request(url+suffix,{headers:{"cf-connecting-ip":"203.0.113.5"}});
    const calls=[worker.fetch(request(),env,ctx),worker.fetch(request("&refresh=1"),env,ctx)];
    for(let i=0;i<50&&!finish;i++) await new Promise(r=>setTimeout(r,0));
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(1);
    finish({status:"ok",data:[{author:"a",text:"x"}],expected:1,expectedConfirmed:true});
    expect((await Promise.all(calls)).map(r=>r.status)).toEqual([200,200]);
  });
  it("v2: таймер не скрывает известное ограничение автора от другого клиента",async()=>{
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1";env.COMMENTS_REFRESH_COOLDOWN_SECONDS="120";
    threadsMock.fetchCommentsByCode.mockResolvedValueOnce({status:"ok",data:[{author:"a",text:"x"}],expected:1,expectedConfirmed:true})
      .mockResolvedValueOnce({status:"access_restricted",data:null});
    const url="https://threadsviewer.online/api/comments/zuck/1?code=DAbc_12-xY&r=1";
    const request=(suffix="")=>new Request(url+suffix,{headers:{"cf-connecting-ip":"203.0.113.6"}});
    await worker.fetch(request(),env,ctx);
    expect((await worker.fetch(request("&refresh=1"),env,ctx)).status).toBe(403);
    const again=await worker.fetch(request("&refresh=1"),env,ctx);
    expect(again.status).toBe(403);expect(await again.json()).toMatchObject({status:"access_restricted"});
  });
  it("v2: после подтверждённого 404 сохранённый результат не выдаётся", async () => {
    const {env}=makeEnv(); env.COMMENTS_CACHE_V2="1";
    threadsMock.fetchCommentsByCode.mockResolvedValueOnce({status:"ok",data:[{author:"a",text:"x"}],expected:1,expectedConfirmed:true})
      .mockResolvedValueOnce({status:"post_not_found",data:null}).mockResolvedValueOnce({status:"post_not_found",data:null});
    const url="https://threadsviewer.online/api/comments/zuck/1?code=DAbc_12-xY&r=1";
    await worker.fetch(new Request(url),env,ctx);
    expect((await worker.fetch(new Request(url+"&refresh=1"),env,ctx)).status).toBe(404);
    expect((await worker.fetch(new Request(url),env,ctx)).status).toBe(404);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(2);
  });
  it("without a code falls back to the old index-based path", async () => {
    const { env } = makeEnv();
    threadsMock.fetchComments.mockResolvedValue({ status: "post_not_found", data: null });
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/comments/zuck/5", {headers:{"cf-connecting-ip":"203.0.113.9"}}), env, ctx);
    expect(res.status).toBe(404);
    expect(threadsMock.fetchComments).toHaveBeenCalledWith(env, "zuck", 5, 30);
  });
});

describe("admin: what the errors are", () => {
  it("groups 24h scraper errors by kind and keeps recent cases with details", async () => {
    const ts = new Date().toISOString();
    const { env } = makeEnv([
      { k: "comments|service_error|0|31000|@a/post/X1|[fer] страница поста пустая (body=172)", ts },
      { k: "comments|service_error|0|29000|@b/post/X2|[2] страница поста пустая (body=180)", ts },
      { k: "profile|browser_busy|0|500|@c|", ts },
      { k: "profile|ok|20|9000|@d|", ts },
      { k: "profile|user_not_found|0|9000", ts }, // старый формат без target/error
      { k: "diag|ok|10|9000|@zuck|", ts },
    ]);
    const t = await new Database(env).siteTruth();
    expect(t.scrape.profile).toMatchObject({ total: 3, ok: 1, failed: 1, notFound: 1 });
    expect(t.scrape.diag).toBeUndefined();
    expect(t.scrapeErrors).toHaveLength(4);
    expect(t.scrapeErrorGroups[0]).toMatchObject({ kind: "comments", status: "service_error", count: 2 });
    const html = renderScrapeErrors(t);
    expect(html).toContain("Что за ошибки (24ч)");
    expect(html).toContain("Сбой: аккаунты не смогли открыть страницу");
    expect(html).toContain("страница поста пустая");
    expect(html).toContain("Браузер Cloudflare занят");
    expect(html).toContain("@b/post/X2");
  });
});

describe("daily diagnostics", () => {
  it("helpers: counts, picking a post with replies, schedule", () => {
    expect(parseCount("1,2K")).toBe(1200);
    expect(parseCount("12")).toBe(12);
    const pick = pickPostForComments([
      { text: "a", has_image: false, has_video: false, postUrl: "/@zuck/post/AAAAA1", replies: "3" },
      { text: "b", has_image: false, has_video: false, postUrl: "/@zuck/post/BBBBB2", replies: "1,5K" },
      { text: "c", has_image: false, has_video: false, replies: "99" },
    ]);
    expect(pick?.code).toBe("BBBBB2");
    const six = Date.UTC(2026, 9, 6, 6, 0);
    expect(diagDue(six, null)).toBe(true);
    expect(diagDue(six, new Date(six - 3600_000).toISOString())).toBe(false);
    expect(diagDue(Date.UTC(2026, 9, 6, 12, 0), new Date(six - 3600_000 * 20).toISOString())).toBe(false);
    expect(diagDue(Date.UTC(2026, 9, 6, 12, 0), new Date(six - 3600_000 * 30).toISOString())).toBe(true);
    expect(lastCronAt([{ at: "m", ok: true, fails: [], trigger: "manual" }, { at: "c", ok: true, fails: [] }])).toBe("c");
  });

  it("runs posts + comments checks and reports a broken comments collector", async () => {
    const { env, state } = makeEnv();
    threadsMock.fetchProfileWithPosts.mockResolvedValue({
      status: "ok", account: "1",
      data: { profile: {}, posts: Array.from({ length: 10 }, (_, i) => ({ text: `p${i}`, has_image: false, has_video: false, postUrl: `/@zuck/post/CODE${i}x`, replies: String(i) })) },
    });
    threadsMock.fetchCommentsByCode.mockResolvedValue({ status: "ok", data: [], account: "2" });
    threadsMock.fetchPublicProfile.mockResolvedValue({ exists: true, profile: {}, posts: [] });
    const r = await runDiagnostics(env, "manual");
    const by = Object.fromEntries(r.checks.map((c) => [c.id, c]));
    expect(by.db.status).toBe("ok");
    expect(by.posts.status).toBe("ok");
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledWith(env, "zuck", "CODE9x", 10, 0, "diagnostics");
    expect(by.comments.status).toBe("fail");
    expect(by.comments.detail).toContain("собрано 0");
    expect(r.ok).toBe(false);
    expect(state.get("0|diag_last")).toContain("comments");
    expect(JSON.parse(state.get("0|diag_history")!)[0]).toMatchObject({ ok: false, trigger: "manual", fails: ["Комментарии"] });

    const tg = formatDiagTelegram(r);
    expect(tg).toContain("Ежедневная диагностика");
    expect(tg).toContain("❌ <b>Комментарии</b>");
    expect(tg).toContain("✅ <b>Загрузка постов</b>");
    const html = renderDiagSection(r, [{ at: r.at, ok: false, fails: ["Комментарии"], trigger: "manual" }]);
    expect(html).toContain('id="diag"');
    expect(html).toContain("Запустить сейчас");
    expect(html).toContain("есть проблемы");
  });

  it("all green when posts and comments load", async () => {
    const { env } = makeEnv();
    threadsMock.fetchProfileWithPosts.mockResolvedValue({
      status: "ok", account: "1",
      data: { profile: {}, posts: [{ text: "x", has_image: false, has_video: false, postUrl: "/@zuck/post/ABCDE1", replies: "40" }, { text: "y", has_image: false, has_video: false }, { text: "z", has_image: false, has_video: false }] },
    });
    threadsMock.fetchCommentsByCode.mockResolvedValue({ status: "ok", data: [{ author: "@a", text: "hi" }], account: "2" });
    threadsMock.fetchPublicProfile.mockResolvedValue({ exists: true, profile: {}, posts: [] });
    const r = await runDiagnostics(env, "cron");
    expect(r.checks.find((c) => c.id === "comments")?.status).toBe("ok");
    expect(r.ok).toBe(true);
  });
});

it("counts access restrictions separately from scraper failures",async()=>{
  const ts=new Date().toISOString();
  const {env}=makeEnv([
    {k:"profile|access_restricted|0|120|@a|Это закрытый профиль.",ts},
    {k:"comments|replies_unavailable|0|100|@b/post/ABCDE|",ts},
    {k:"comments|partial|5|100|@a/post/ABCDE|",ts},
  ]);
  const t=await new Database(env).siteTruth();
  expect(t.scrape.profile).toMatchObject({restricted:1,failed:0});
  expect(t.scrape.comments).toMatchObject({restricted:1,incomplete:1,failed:0});
  expect(renderScrapeErrors(t)).toContain("Threads ограничил доступ к ответам");
});

it("recognizes explicit hidden replies without inferring access from the count",async()=>{
  const {repliesUnavailable}=await import("../src/threads");
  expect(repliesUnavailable("Reply to sineemssw_... Some additional replies aren’t available. Learn more © 2026")).toBe(true);
  expect(repliesUnavailable("post\nSome additional replies aren't available.\nLearn more\n©")).toBe(true);
  expect(repliesUnavailable("Некоторые ответы недоступны. Подробнее")).toBe(true);
  expect(repliesUnavailable("I wonder why some replies aren't available.")).toBe(false);
  expect(repliesUnavailable("19 replies")).toBe(false);
});

it("reports visible replies without caching a restricted result as complete", async()=>{
  const {env,events,cacheSets}=makeEnv();
  const comments=[{author:"@reader",text:"public"}];
  threadsMock.fetchCommentsByCode.mockResolvedValue({status:"ok",data:comments,repliesUnavailable:true,partial:true,expected:19});
  const res=await worker.fetch(new Request("https://threadsviewer.online/api/comments/zuck/0?code=DAbc_12-xY&r=19"),env,ctx);
  expect(await res.json()).toMatchObject({comments,repliesUnavailable:true,partial:true});
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(cacheSets).toHaveLength(0);
  expect(events.find(e=>e.type==="scrape")?.data).toContain("comments|replies_unavailable|1|");
});

describe("экономия Browser Run для сайта",()=>{
  beforeEach(()=>vi.clearAllMocks());
  const get=(env:any,path:string,ua="Mozilla/5.0")=>worker.fetch(new Request("https://threadsviewer.online/api/"+path,{headers:{"user-agent":ua,"cf-connecting-ip":"192.0.2.156"}}),env,ctx);
  it("поисковику достаточно HTTP, догрузка и комментарии только из кеша",async()=>{
    const {env}=makeEnv();env.WEB_BROWSER_ECONOMY="1";
    const ua="Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
    threadsMock.fetchPublicProfile.mockResolvedValueOnce({exists:true,profile:{username:"test"},feedPosts:[{text:"ok"}]});
    expect((await get(env,"profile/test",ua)).status).toBe(200);
    expect((await get(env,"profile/test?more=1&have=20",ua)).status).toBe(503);
    expect((await get(env,"comments/test/0?code=CODE123",ua)).status).toBe(503);
    expect(threadsMock.fetchProfileWithPosts).not.toHaveBeenCalled();
    expect(threadsMock.fetchCommentsByCode).not.toHaveBeenCalled();
  });
  it("отдаёт продолжение HTTP и не обрезает уже показанные посты до десяти",async()=>{
    const {env,state}=makeEnv();
    Object.assign(env,{WEB_BROWSER_ECONOMY:"1",FREE_WEB_BROWSER_MINUTES:"90",FREE_WEB_ECONOMY_MINUTES:"40"});
    state.set("eco-ms","5400000");
    const posts=Array.from({length:24},(_,i)=>({text:"post "+i,author:"test",postUrl:"/@test/post/CODE"+i}));
    const prepare=env.DB.prepare;
    env.DB.prepare=(q:string)=>/SELECT data,cached_at FROM cache/.test(q)?{
      bind:(_u:string,_m:string,page:number)=>({first:async()=>page===0?
        {data:JSON.stringify({posts:posts.slice(0,23)}),cached_at:new Date().toISOString()}:null})
    }:prepare(q);
    const cached=await get(env,"profile/test?more=1&have=20");
    expect((await cached.json<any>()).posts).toHaveLength(23);
    expect(threadsMock.fetchProfileWithPosts).not.toHaveBeenCalled();
    threadsMock.fetchProfileWithPosts.mockResolvedValueOnce({status:"ok",moreLimit:30,data:{source:"http",posts}});
    const fresh=await get(env,"profile/test?more=1&have=23");
    expect((await fresh.json<any>()).posts).toEqual(posts);
    expect(threadsMock.fetchProfileWithPosts).toHaveBeenCalledWith(env,"test",expect.any(Number),expect.objectContaining({freeWeb:true,paginationHave:23}));
  });
  it("не кеширует отказ бюджета как пустую ветку",async()=>{
    const {env,cacheSets}=makeEnv();env.WEB_BROWSER_ECONOMY="1";env.COMMENTS_CACHE_V2="1";
    threadsMock.fetchCommentsByCode.mockResolvedValueOnce({data:null,status:"web_budget"});
    const res=await get(env,"comments/test/0?code=CODE123");
    expect(res.status).toBe(429);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledWith(env,"test","CODE123",30,0,"comments",true,true);
    expect(cacheSets).toHaveLength(0);
  });
  it("returns an economy slot when a comment lookup has no replies",async()=>{
    const {env,state}=makeEnv();
    Object.assign(env,{WEB_BROWSER_ECONOMY:"1",FREE_WEB_BROWSER_MINUTES:"90",FREE_WEB_ECONOMY_MINUTES:"65"});
    state.set("eco-ms","3900000");
    threadsMock.fetchCommentsByCode.mockResolvedValueOnce({data:[],status:"ok",expected:0});
    await get(env,"comments/test/0?code=EMPTY123");
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(1);
    expect([...state.keys()].filter(k=>k.endsWith("|web_eco_comments"))).toHaveLength(0);
  });
  it("allows three new threads per visitor and cached rereads in economy mode",async()=>{
    const {env,state}=makeEnv();
    Object.assign(env,{WEB_BROWSER_ECONOMY:"1",FREE_WEB_BROWSER_MINUTES:"90",FREE_WEB_ECONOMY_MINUTES:"65",COMMENTS_CACHE_V2:"1"});
    state.set("eco-ms","3900000");
    threadsMock.fetchCommentsByCode.mockResolvedValue({data:[{author:"a",text:"hello"}],status:"ok",expected:1,expectedConfirmed:true});
    const path="comments/test/0?code=THREAD123";
    expect((await get(env,path)).status).toBe(200);
    expect((await get(env,path)).status).toBe(200);
    expect((await get(env,"comments/test/2?code=THREAD222")).status).toBe(200);
    expect((await get(env,"comments/test/3?code=THREAD333")).status).toBe(200);
    expect(await (await get(env,"comments/test/1?code=THREAD456")).json()).toMatchObject({status:"web_budget",reason:"comments"});
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(3);
    expect((await get(env,path)).status).toBe(200);
    expect(threadsMock.fetchCommentsByCode).toHaveBeenCalledTimes(3);
  });
});

it("reports the 1 January sample without treating manual loads or budget limits as incidents",async()=>{
 const entries=(status:string,n:number)=>Array.from({length:n},()=>({k:"profile|"+status+"|0|120",ts:new Date().toISOString()}));
 const {env}=makeEnv([...entries("web_manual",463),...entries("web_budget",27),...entries("ok",1636),
   ...entries("user_not_found",62),...entries("service_error",5)]);
 const truth=await new Database(env).siteTruth();
 expect(truth.scrape.profile).toMatchObject({total:2193,manual:463,budget:27,failed:5});
 expect(truth.scrapeErrorGroups.map(g=>g.status)).not.toContain("web_manual");
 expect(truth.scrapeErrors.some(g=>g.status==="web_budget")).toBe(false);
 const {outcomeText,failureLevel}=await import("../src/economyReport");
 expect(outcomeText(truth.scrape.profile)).toContain("5 (0,23%)");
 expect(failureLevel(truth.scrape.profile)).toBe("ok");
 expect([3,4,10,11].map(failed=>failureLevel({total:100,failed}))).toEqual(["ok","warn","warn","fail"]);
});
