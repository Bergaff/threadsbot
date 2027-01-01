import { afterEach, describe, expect, it, vi } from "vitest";
import { _resetHttpFirstHealth, fetchProfileWithPosts, httpFirstEnabled, httpFirstEnough, webHttpFirstMinimum } from "../src/threads";
import { cacheTtlMinutes, LIMITS } from "../src/config";

/** Публичная страница профиля: метаданные + встроенный JSON ленты (как отдаёт Threads краулерам) */
function profileHtml(user: string, n: number, opts: { otherAuthor?: boolean; end?: boolean } = {}) {
  const post = (i: number, author = user) => ({
    post: {
      code: `C${i}xx`, pk: `${i}`, user: { username: author, profile_pic_url: "https://cdn.example/a.jpg" },
      caption: { text: `post ${i}` }, taken_at: 1764000000 - i * 3600, like_count: i, text_post_app_info: { direct_reply_count: 2, reply_to_author: null },
      image_versions2: { candidates: [{ url: `https://scontent.cdninstagram.com/img${i}.jpg`, width: 1080 }] },
    },
  });
  const edges = Array.from({ length: n }, (_, i) => ({ node: { thread_items: [post(i + 1)] } }));
  if (opts.otherAuthor) edges.push({ node: { thread_items: [post(99, "stranger")] } });
  const json = { require: [["ScheduledServerJS", "handle", null, [{ __bbox: { result: { data: { mediaData: { edges, page_info: { has_next_page: !opts.end, end_cursor: "abc" } } } } } }]]] };
  return `<!DOCTYPE html><html><head><title>Mark Zuckerberg (@${user}) • Threads</title>
<meta property="og:title" content="Mark Zuckerberg (@${user}) • Threads, Say more">
<meta property="og:image" content="https://cdn.example/avatar.jpg"></head><body>
<script type="application/json" data-sjs>${JSON.stringify(json)}</script></body></html>`;
}

const env = (extra: Record<string, unknown> = {}) => ({ DB: { prepare: () => { const s: any = { bind: () => s, run: async () => ({}), first: async () => null, all: async () => ({ results: [] }) }; return s; } }, ...extra }) as any;

afterEach(() => { vi.unstubAllGlobals(); _resetHttpFirstHealth(); });

describe("pr105: профиль сначала без браузера", () => {
  it("порог: 10 постов для обычной загрузки, полная глубокая пагинация требует браузера", () => {
    expect(httpFirstEnough(20, 20)).toBe(true);
    expect(httpFirstEnough(10, 20)).toBe(true);
    expect(httpFirstEnough(9, 20)).toBe(false);
    expect(httpFirstEnough(3, 3)).toBe(true); // проверка новых постов у отслеживаемых авторов
    expect(httpFirstEnough(20, 40)).toBe(false);
    expect(httpFirstEnabled({})).toBe(true);
    expect(httpFirstEnabled({ HTTP_FIRST: "0" })).toBe(false);
  });

  it("порог 5 применяется только к первому экрану сайта и не отмечает конец ленты", async () => {
    expect(webHttpFirstMinimum(undefined)).toBe(10);
    expect(webHttpFirstMinimum("4")).toBe(10);
    expect(webHttpFirstMinimum("5")).toBe(5);
    for (const count of [0, 4, 5, 9, 10, 20]) {
      expect(httpFirstEnough(count, 20, webHttpFirstMinimum("5"))).toBe(count >= 5);
      expect(httpFirstEnough(count, 20)).toBe(count >= 10);
    }
    expect(httpFirstEnough(20, 40, 5)).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(profileHtml("zuck", 5, {end:true}), {status:200})));
    const expEnv = env({ WEB_HTTP_FIRST_MIN_POSTS:"5" });
    const web = await fetchProfileWithPosts(expEnv, "zuck", 20, {webFirstScreen:true});
    expect(web.data).toMatchObject({source:"http"});
    expect(web.data?.posts).toHaveLength(5);
    expect(web.data?.endReached).toBeUndefined();
    const bot = await fetchProfileWithPosts(expEnv, "zuck", 20, {browserPurpose:"bot_posts"});
    expect(bot.data?.partial).toBe(true);
    const tracking = await fetchProfileWithPosts(expEnv, "zuck", 20, {browserPurpose:"tracking"});
    expect(tracking.data?.partial).toBe(true);
  });

  it("публичная страница дала ленту - браузер не запускается, посты только автора, с картинками", async () => {
    const fetchMock = vi.fn(async () => new Response(profileHtml("zuck", 12, { otherAuthor: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await fetchProfileWithPosts(env(), "zuck", 20);
    expect(r.status).toBe("ok");
    expect(r.account).toBe("public-http");
    expect(r.data?.source).toBe("http");
    expect(r.data?.partial).toBeUndefined();
    expect(r.data?.profile.displayName).toBe("Mark Zuckerberg");
    expect(r.data?.posts.length).toBe(12);
    expect(r.data?.posts.every((p) => p.author === "zuck")).toBe(true);
    expect(r.data?.posts[0]).toMatchObject({ id: "C1xx", text: "post 1", has_image: true, imageUrl: "https://scontent.cdninstagram.com/img1.jpg", likes: "1", replies: "2" });
    // одна быстрая попытка, без перебора хостов
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("анонимная диагностика HTTP-first различает мало постов и успешный обход браузера", async () => {
    const seen:any[]=[];
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(profileHtml("zuck",9),{status:200})));
    await fetchProfileWithPosts(env(),"zuck",20,{webFirstScreen:true,onHttpFirst:x=>seen.push(x)});
    expect(seen[0]).toMatchObject({reason:"few_posts",count:9});
    await fetchProfileWithPosts(env({WEB_HTTP_FIRST_MIN_POSTS:"5"}),"zuck",20,{webFirstScreen:true,onHttpFirst:x=>seen.push(x)});
    expect(seen[1]).toMatchObject({reason:"success",count:9});
  });

  it("постов мало - идём обычным путём (через аккаунты)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(profileHtml("zuck", 4), { status: 200 })));
    const r = await fetchProfileWithPosts(env(), "zuck", 20);
    // В тесте нет живых аккаунтов: дошли до финального HTTP-фолбэка, а не вернули 4 поста как полный ответ
    expect(r.data?.partial).toBe(true);
  });

  it("HTTP_FIRST=0 и ежедневная диагностика (browserOnly) - публичную страницу заранее не спрашиваем", async () => {
    const fetchMock = vi.fn(async () => new Response(profileHtml("zuck", 12), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const a = await fetchProfileWithPosts(env({ HTTP_FIRST: "0" }), "zuck", 20);
    expect(a.data?.partial).toBe(true); // только финальный фолбэк
    const b = await fetchProfileWithPosts(env(), "zuck", 20, { browserOnly: true });
    expect(b.data?.partial).toBe(true);
  });
});

describe("pr106: «Загрузить ещё» после загрузки без браузера", () => {
  it("гостевая страница пишет has_next_page=false - конец ленты НЕ отмечаем", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(profileHtml("zuck", 13, { end: true }), { status: 200 })));
    const r = await fetchProfileWithPosts(env(), "zuck", 20);
    expect(r.data?.source).toBe("http");
    expect(r.data?.posts.length).toBe(13);
    expect(r.data?.endReached).toBeUndefined();
  });
  it("страница профиля: копия без браузера с endReached не прячет кнопку", async () => {
    const { renderProfilePage } = await import("../src/web");
    const profile = { username: "zuck", displayName: "Z", bio: "", avatar: "", followers: "", verified: false };
    const posts = [{ id: "C1xx", text: "post", has_image: false, has_video: false, postUrl: "/@zuck/post/C1xx" }];
    const http = await renderProfilePage({} as any, "zuck", { profile, posts, source: "http", endReached: true } as any, null, "ru").text();
    expect(http).toContain("var moreExhausted = false;");
    const browser = await renderProfilePage({} as any, "zuck", { profile, posts, source: "browser", endReached: true } as any, null, "ru").text();
    expect(browser).toContain("var moreExhausted = true;");
  });
});

describe("pr105: кэш и Keep-Alive", () => {
  it("профиль свежий 30 мин, комментарии 60, остальное 15", () => {
    expect(cacheTtlMinutes("web_profile")).toBe(30);
    expect(cacheTtlMinutes("comments")).toBe(60);
    expect(cacheTtlMinutes("text")).toBe(LIMITS.cacheMinutes);
  });
  it("wrangler.toml: Keep-Alive раз в 24 часа, HTTP_FIRST включён", async () => {
    // @ts-ignore - в проекте нет типов Node
    const fs: any = await import("node:fs");
    const toml: string = fs.readFileSync("wrangler.toml", "utf8");
    expect(toml).toMatch(/^KEEPALIVE_HOURS = "24"$/m);
    expect(toml).toMatch(/^HTTP_FIRST = "1"$/m);
  });
});

it("accepts a single verified author post on the web without a browser",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>new Response(profileHtml("zuck",1,{otherAuthor:true}))));
  const res=await fetchProfileWithPosts(env({WEB_HTTP_FIRST_MIN_POSTS:"1"}),"zuck",20,{webFirstScreen:true});
  expect(res.data?.source).toBe("http");
  expect(res.data?.posts).toHaveLength(1);
  expect(res.data?.partial).toBeUndefined();
  expect(res.data?.endReached).toBeUndefined();
});

it("offers manual loading after 40 minutes, while HTTP posts survive the hard cap",async()=>{
  let used=40;
  const e=env({FREE_WEB_BROWSER_MINUTES:"90",FREE_WEB_ECONOMY_MINUTES:"40",WEB_HTTP_FIRST_MIN_POSTS:"1"});
  const prepare=e.DB.prepare;
  e.DB.prepare=(q:string)=>q.includes("web_browser_ms")?{bind:()=>({first:async()=>({value:String(used*60000)})})}:prepare();
  const load=()=>fetchProfileWithPosts(e,"zuck",20,{webFirstScreen:true,freeWeb:true});
  vi.stubGlobal("fetch",vi.fn(async()=>new Response(profileHtml("zuck",0))));
  expect((await load()).status).toBe("web_manual");
  used=90;
  expect((await load()).status).toBe("web_budget");
  vi.stubGlobal("fetch",vi.fn(async()=>new Response(profileHtml("zuck",1))));
  expect((await load()).data?.source).toBe("http");
});

it("keeps the HTTP tail and serves even one new author post after the daily cap",async()=>{
 const e=env({FREE_WEB_BROWSER_MINUTES:"90",FREE_WEB_ECONOMY_MINUTES:"40",WEB_BROWSER_ECONOMY:"1"});
 const prepare=e.DB.prepare;
 e.DB.prepare=(q:string)=>q.includes("web_browser_ms")?{bind:()=>({first:async()=>({value:String(90*60000)})})}:prepare();
 let count=23;
 vi.stubGlobal("fetch",vi.fn(async()=>new Response(profileHtml("zuck",count,{otherAuthor:true,end:true}))));
 const first=await fetchProfileWithPosts(e,"zuck",20,{webFirstScreen:true,freeWeb:true});
 expect(first.data?.posts.length).toBe(23);
 const more=()=>fetchProfileWithPosts(e,"zuck",31,{browserPurpose:"more",paginationBase:first.data!.posts,paginationHave:23,freeWeb:true});
 expect((await more()).status).toBe("web_budget");
 count=24;
 const next=await more();
 expect(next).toMatchObject({status:"ok",moreLimit:30,data:{source:"http"}});
 expect(next.data?.posts.length).toBe(24);
 expect(next.data?.endReached).toBeUndefined();
 expect(next.data?.posts.every(p=>p.author==="zuck")).toBe(true);
 count=36;
 expect((await fetchProfileWithPosts(e,"zuck",20,{webFirstScreen:true,freeWeb:true})).data?.posts.length).toBe(30);
});

it("limits the economy increment, not the total number of cached cards",async()=>{
 const {economyMoreTarget}=await import("../src/threads");
 expect([1,10,15,23,29,30].map(have=>economyMoreTarget(have,have+20))).toEqual([11,20,25,30,30,30]);
});
