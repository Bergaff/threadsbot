import { beforeEach, describe, expect, it, vi } from "vitest";

// Скрапер замокан, ожидание - мгновенное
const threadsMock = vi.hoisted(() => ({
  fetchComments: vi.fn(),
  fetchCommentsByCode: vi.fn(),
  fetchProfileWithPosts: vi.fn(),
  fetchPublicProfile: vi.fn(),
}));
vi.mock("../src/threads", async (orig) => ({ ...(await orig<any>()), ...threadsMock, logSystem: async () => {}, sleep: async () => {} }));

import worker from "../src/index";
import { Database } from "../src/db";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36";
const ctx: any = { waitUntil: (p: Promise<unknown>) => { p?.catch?.(() => {}); }, passThroughOnException() {} };

/**
 * Мок D1 с честным upsert блокировки (как в SQLite: обновление только если старая блокировка протухла)
 * и кешем, который «другой сервер» заполняет через cacheAfterPolls опросов.
 */
function makeEnv(opts: { lockHeldBy?: number; cacheAfterPolls?: number; cacheValue?: any; dropLockAfterPolls?: number; cacheAt?: string } = {}) {
  const state = new Map<string, string>();
  if (opts.lockHeldBy) state.set("scrape:zuck|scrape_lock", String(opts.lockHeldBy));
  let cachePolls = 0;
  let lockPolls = 0;
  const DB: any = {
    prepare(sql: string) {
      let args: any[] = [];
      const stmt: any = {
        bind: (...a: any[]) => { args = a; return stmt; },
        run: async () => {
          if (/INSERT INTO bot_state/.test(sql) && /WHERE CAST\(bot_state.value AS INTEGER\) < \?/.test(sql)) {
            const k = `${args[0]}|${args[1]}`;
            const cur = state.get(k);
            if (cur == null || Number(cur) < Number(args[4])) { state.set(k, String(args[2])); return { meta: { changes: 1 } }; }
            return { meta: { changes: 0 } };
          }
          if (/INSERT INTO bot_state/.test(sql)) state.set(`${args[0]}|${args[1]}`, String(args[2]));
          if (/DELETE FROM bot_state/.test(sql)) state.delete(`${args[0]}|${args[1]}`);
          return { meta: { changes: 1 } };
        },
        first: async () => {
          if (/FROM bot_state/.test(sql)) {
            if (String(args[1]) === "scrape_lock") {
              lockPolls++;
              if (opts.dropLockAfterPolls && lockPolls >= opts.dropLockAfterPolls) state.delete(`${args[0]}|${args[1]}`);
            }
            const v = state.get(`${args[0]}|${args[1]}`);
            return v == null ? null : { value: v };
          }
          if (/FROM cache/i.test(sql)) {
            cachePolls++;
            if (opts.cacheAfterPolls && cachePolls > opts.cacheAfterPolls) return { data: JSON.stringify(opts.cacheValue), cached_at: opts.cacheAt || new Date().toISOString() };
            return null;
          }
          if (/FROM threads_accounts/.test(sql) && /SUM\(enabled/.test(sql)) return { total: 3, enabled: 3, alive: 3 };
          return null;
        },
        all: async () => ({ results: [] }),
      };
      return stmt;
    },
    async batch(stmts: any[]) { for (const s of stmts) await s.run(); return []; },
  };
  const env: any = { DB, BROWSER: {}, WEBHOOK_SECRET: "s", BOT_USERNAME: "threadsreaderbot" };
  return { env, state };
}

const req = () => new Request("https://threadsviewer.online/api/profile/zuck", { headers: { "user-agent": CHROME, "cf-connecting-ip": "1.2.3.4" } });
const profileData = { profile: { username: "zuck" }, posts: [{ id: "A1", text: "hi", author: "zuck" }] };

beforeEach(() => {
  for (const f of Object.values(threadsMock)) f.mockReset();
});

describe("межсерверная защита от двойной загрузки профиля", () => {
  it("D1-блокировка: берётся один раз, повторно - только когда протухла", async () => {
    const { env } = makeEnv();
    const db = new Database(env);
    expect(await db.tryLock("scrape:x", "scrape_lock", 90_000)).toBe(true);
    expect(await db.tryLock("scrape:x", "scrape_lock", 90_000)).toBe(false);
    expect(await db.tryLock("scrape:x", "scrape_lock", -1)).toBe(true);
  });

  it("90 минут только для сайта: не продлевает Edge и не меняет TTL бота", async () => {
    const cacheAt = new Date(Date.now() - 45 * 60_000).toISOString();
    const {env} = makeEnv({cacheAfterPolls: -1, cacheValue: profileData, cacheAt});
    env.WEB_PROFILE_CACHE_MINUTES = "90";
    const db = new Database(env);
    expect(await db.cache("zuck", "web_profile")).toBeNull();
    expect(await db.cache("zuck", "web_profile", 0, 90)).toMatchObject(profileData);
    const res = await worker.fetch(req(), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json() as any).cached).toBe(true);
    expect(threadsMock.fetchProfileWithPosts).not.toHaveBeenCalled();
  });

  it("90 минут не продлевают отрицательный кеш", async () => {
    const {env} = makeEnv({cacheAfterPolls:-1, cacheAt:new Date(Date.now()-3*60_000).toISOString(), cacheValue:{notFound:true}});
    expect(await new Database(env).cache("zuck","web_profile",0,90)).toBeNull();
  });

  it("свободно: качаем сами и снимаем блокировку", async () => {
    const { env, state } = makeEnv();
    threadsMock.fetchProfileWithPosts.mockResolvedValue({ status: "ok", data: profileData, account: "1" });
    const res = await worker.fetch(req(), env, ctx);
    expect(res.status).toBe(200);
    expect(threadsMock.fetchProfileWithPosts).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(state.has("scrape:zuck|scrape_lock")).toBe(false);
  });

  it("профиль уже качает другой сервер: ждём его результат, второй браузер не запускаем", async () => {
    const { env } = makeEnv({ lockHeldBy: Date.now(), cacheAfterPolls: 3, cacheValue: profileData });
    const res = await worker.fetch(req(), env, ctx);
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.posts).toHaveLength(1);
    expect(threadsMock.fetchProfileWithPosts).not.toHaveBeenCalled();
  });

  it("у другого сервера не вышло (блокировка снята, кеша нет) - качаем сами", async () => {
    const { env } = makeEnv({ lockHeldBy: Date.now(), dropLockAfterPolls: 2 });
    threadsMock.fetchProfileWithPosts.mockResolvedValue({ status: "ok", data: profileData, account: "2" });
    const res = await worker.fetch(req(), env, ctx);
    expect(res.status).toBe(200);
    expect(threadsMock.fetchProfileWithPosts).toHaveBeenCalledTimes(1);
  });

  it("протухшая блокировка (упавший сервер) не мешает", async () => {
    const { env } = makeEnv({ lockHeldBy: Date.now() - 5 * 60_000 });
    threadsMock.fetchProfileWithPosts.mockResolvedValue({ status: "ok", data: profileData, account: "1" });
    expect((await worker.fetch(req(), env, ctx)).status).toBe(200);
    expect(threadsMock.fetchProfileWithPosts).toHaveBeenCalledTimes(1);
  });
});

it("counts usable tail posts after merging, including the end of the network batch",async()=>{
  const {paginationReady}=await import("../src/threads");
  const {mergePostLists}=await import("../src/profile");
  const make=(i:number)=>({id:"CODE_"+i,text:"text "+i,author:"temalebedev",has_image:false,has_video:false,date:new Date(1760000000000-i*60000).toISOString()});
  const base=Array.from({length:29},(_,i)=>make(i));
  const candidates=[make(-2),make(-1),...base,make(29),make(30),make(31)];
  expect(paginationReady(base,candidates.slice(0,31),31,"temalebedev")).toBe(false);
  expect(paginationReady(base,candidates,31,"temalebedev")).toBe(true);
  expect(mergePostLists(base,candidates).slice(29).map(p=>p.id)).toEqual(["CODE_29","CODE_30","CODE_31"]);
  expect(mergePostLists(base,[{...base[0],postUrl:"/@temalebedev/post/CODE_0",date:undefined}])).toHaveLength(29);
});

it("backs off a stalled page without declaring the feed exhausted",async()=>{
  const posts=Array.from({length:29},(_,i)=>({id:"CODE_"+i,text:"post "+i,author:"zuck"}));
  const {env}=makeEnv({cacheAfterPolls:1,cacheValue:{posts,moreRetryAt:Date.now()+90000}});
  await new Database(env).cache("zuck","web_profile");
  const res=await worker.fetch(new Request(req().url+"?more=1&have=29",{headers:req().headers}),env,ctx);
  const data=await res.json<any>();
  expect(data.hasMore).toBe(true);
  expect(data.retryAfter).toBeGreaterThan(0);
  expect(threadsMock.fetchProfileWithPosts).not.toHaveBeenCalled();
});

it("keeps Worker exceptions out of profile responses and releases the lock",async()=>{
 const {env,state}=makeEnv();
 threadsMock.fetchProfileWithPosts.mockRejectedValueOnce(new Error("internal Worker failure"));
 const response=await worker.fetch(req(),env,ctx);
 expect(response.status).toBe(500);
 expect(await response.text()).not.toContain("internal Worker failure");
 expect(state.has("scrape:zuck|scrape_lock")).toBe(false);
});
