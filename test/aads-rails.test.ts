import { describe, expect, it } from "vitest";
import { aadsRails, aadsConfig, AADS_CSS } from "../src/aads";
import { renderHomePage, renderProfilePage } from "../src/web";
import type { Env } from "../src/config";
const env = (extra: object = {}) => ({ AADS_MAIN:"2465143", AADS_LEFT:"2465145", AADS_RIGHT:"2465146", ...extra }) as Env;

describe("AADS боковые баннеры", () => {
  it("на обеих страницах по отдельному блоку, в премиуме и при РСЯ нет", async () => {
    const pages = [renderHomePage(env(), "ru"), renderProfilePage(env(), "zuck", null, null, "ru")];
    for (const page of pages) {
      const html = await page.text();
      expect(html).toContain('class="aads-rail aads-rail-left"');
      expect(html).toContain('data-aads-rail="2465145"');
      expect(html).toContain('data-aads-rail="2465146"');
      expect(html).toContain('data-aa="2465143"');
    }
    expect(aadsRails(env(), "ru", true)).toBe("");
    expect(aadsRails(env({ YANDEX_RTB_MAIN: "R-A-20435188-1" }), "ru")).toBe("");
    expect(await renderHomePage(env(), "ru", true).text()).not.toContain('data-aads-rail="2465145"');
  });
  it("ID проверяются и один блок не дублируется", () => {
    expect(aadsConfig(env({ AADS_LEFT: "2465143", AADS_RIGHT: '1" onload="evil' }))).toEqual({main:"2465143",left:"",right:""});
    expect(aadsConfig(env({ AADS_LEFT: "2465145", AADS_RIGHT: "2465145" })).right).toBe("");
  });
  it("рамки не создаются на телефоне, появляются на широком экране и удаляются при сужении", async () => {
    // @ts-ignore
    const vm = await import("node:vm");
    const boxes = ["2465145", "2465146"].map(id => ({ id, iframe: null as any, getAttribute() { return this.id; }, querySelector() { return this.iframe; }, appendChild(f: any) { this.iframe = f; f.remove = () => { this.iframe = null; }; } }));
    let change: any;
    const media = { matches: false, addEventListener: (_: string, cb: any) => { change = cb; } };
    const document = { readyState: "complete", querySelectorAll: () => boxes, createElement: () => ({style:{cssText:""},setAttribute(k: string, v: string) {(this as any)[k]=v;} }) };
    const script = aadsRails(env(), "ru").match(/<script>([\s\S]*?)<\/script>/)![1];
    vm.runInNewContext(script, { document, window: { matchMedia: () => media } });
    expect(boxes.map(b => b.iframe)).toEqual([null,null]);
    media.matches = true; change();
    expect(boxes.map(b => b.iframe.src)).toEqual(["https://acceptable.a-ads.com/2465145/?size=Adaptive", "https://acceptable.a-ads.com/2465146/?size=Adaptive"]);
    change(); expect(boxes.every(b => !!b.iframe)).toBe(true);
    media.matches = false; change(); expect(boxes.map(b => b.iframe)).toEqual([null,null]);
  });
  it("закрепляет боковые блоки за пределами центральной ленты только на широких экранах", () => {
    expect(AADS_CSS).toContain("@media (min-width: 1024px)");
    expect(AADS_CSS).toMatch(/\.aads-rail \{[^}]*position: fixed;[^}]*top: 72px;/);
    expect(AADS_CSS).toContain("calc((100vw - 620px) / 2 - 32px)");
    expect(AADS_CSS).toContain(".aads-rail-left { left: 16px; }");
    expect(AADS_CSS).toContain(".aads-rail-right { right: 16px; }");
    expect(AADS_CSS).toContain(".aads-rails, .aads-rail { display: none; }");
  });
  it("в конфигурации деплоя оба боковых ID", async () => {
    // @ts-ignore
    const fs = await import("node:fs"); const toml = fs.readFileSync("wrangler.toml", "utf8");
    expect(toml).toMatch(/^AADS_LEFT = "2465145"$/m);
    expect(toml).toMatch(/^AADS_RIGHT = "2465146"$/m);
  });
});
