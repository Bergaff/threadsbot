// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { renderProfilePage } from "../src/web";
import type { Env } from "../src/config";

it("offers plans at 30 without another scrape and hides history on short profiles", async () => {
  const html = await renderProfilePage({STORE_ENABLED:"1",STORE_LIMITS:"1"} as Env,"mosseri",null,null,"ru").text();
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m=>m[1]);
  const store = scripts.find(s=>s.includes("window.shopOpen=async"))!;
  const client = scripts.find(s=>s.includes("function loadMorePosts()"))!;
  document.body.innerHTML = html.slice(html.indexOf('<div id="store-toolbar"'),html.indexOf('<script>',html.indexOf('<div id="store-toolbar"'))) +
    '<div id="loadMoreSection"><button id="loadMoreBtn"></button></div>';
  expect(document.querySelector("#store-toolbar")!.textContent).toContain("Тарифы");
  const modal = document.querySelector("dialog")!;
  modal.showModal = () => {modal.open=true};
  let count=22;
  const fetch=vi.fn(async (url:string)=>({json:async()=>url==="/store/api"
    ? {ok:true,active:["history","day","premium"],plans:[],stars:{},web:["history","day","premium"],count}
    : {ok:true,posts:Array(30).fill({}),historyAvailable:true}}));
  new Function("fetch",store)(fetch);
  const open=(window as any).shopOpen;
  try {
    await open("prices");
    expect(modal.textContent).not.toContain("29 ₽");
    expect(modal.textContent).toContain("49 ₽");
    count=31;
    const load=new Function("fetch","renderPostsClient","shopOpen",`
      var currentLang="ru",currentUsername="mosseri",currentProfile={},loadedPostCount=22,
          moreBusy=false,moreExhausted=false,historyAvailable=false;
      ${client.slice(client.indexOf("function setMoreButton("))}
      return loadMorePosts;`)(fetch,vi.fn(),open);
    load();
    await vi.waitFor(()=>expect(document.querySelector<HTMLElement>("#loadMoreBtn")!.innerText).toContain("Читать дальше"));
    load();
    await vi.waitFor(()=>expect(modal.textContent).toContain("29 ₽"));
    expect(fetch.mock.calls.filter(([url])=>url.startsWith("/api/profile/"))).toHaveLength(1);
  } finally {
    delete (window as any).shopOpen;
    delete (window as any).shopInit;
    document.body.replaceChildren();
  }
});
