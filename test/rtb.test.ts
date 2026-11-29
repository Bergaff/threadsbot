import { describe, expect, it } from "vitest";
import { rtbBlock, rtbConfig, rtbId, RTB_LOADER } from "../src/rtb";
import { renderHomePage, renderPrivacyPage, renderProfilePage } from "../src/web";

const base: any = { BOT_USERNAME: "threadsreaderbot", WEBHOOK_SECRET: "s", SITE_URL: "https://threadsviewer.online" };
const env = (extra: any = {}): any => ({ ...base, YANDEX_RTB_MAIN: "R-A-20435188-1", ...extra });
const count = (s: string, part: string) => s.split(part).length - 1;

describe("pr94: Рекламная сеть Яндекса", () => {
  it("ID блока только формата R-A-…; одинаковые ID на одной странице не повторяются", () => {
    expect(rtbId(" R-A-20435188-1 ")).toBe("R-A-20435188-1");
    expect(rtbId("R-A-1<script>")).toBe("");
    expect(rtbConfig(env({ YANDEX_RTB_LEFT: "R-A-20435188-1", YANDEX_RTB_RIGHT: "R-A-20435188-2" })))
      .toEqual({ main: "R-A-20435188-1", left: "", right: "R-A-20435188-2" });
  });

  it("код блока - как выдал кабинет РСЯ", () => {
    expect(rtbBlock("R-A-20435188-1")).toBe(`<!-- Yandex.RTB R-A-20435188-1 -->
<div id="yandex_rtb_R-A-20435188-1"></div>
<script>
window.yaContextCb.push(() => {
    Ya.Context.AdvManager.render({
        "blockId": "R-A-20435188-1",
        "renderTo": "yandex_rtb_R-A-20435188-1"
    })
})
</script>`);
  });

  it("главная и профиль: загрузчик один раз в <head>, блок на месте заглушки, ссылка для рекламодателей", async () => {
    const pages = [
      await renderHomePage(env(), "ru", false).text(),
      await renderProfilePage(env(), "zuck", null, null, "ru").text(),
    ];
    for (const html of pages) {
      expect(count(html, "yandex.ru/ads/system/context.js")).toBe(1);
      expect(html.indexOf(RTB_LOADER)).toBeLessThan(html.indexOf("</head>"));
      expect(html).toContain(rtbBlock("R-A-20435188-1"));
      expect(count(html, 'id="yandex_rtb_R-A-20435188-1"')).toBe(1);
      expect(html).not.toContain("Здесь может быть ваша реклама");
      // pr96: кнопка в шапке сразу справа от «Telegram Бот», под блоком ссылки больше нет
      const tg = html.indexOf('class="btn-nav-tg"');
      const ads = html.indexOf('href="https://t.me/olekksiy"');
      expect(tg).toBeGreaterThan(0);
      expect(ads).toBeGreaterThan(tg);
      expect(html.slice(tg, ads).split("<a ").length - 1).toBe(1);
      expect(html.slice(ads, ads + 300)).toContain("Реклама на сайте");
      expect(html).not.toContain('class="rtb-contact"');
      expect(html).toContain("показа рекламы");
    }
  });

  it("подписчикам (режим без рекламы) - ни загрузчика, ни блока", async () => {
    const html = await renderHomePage(env(), "ru", true).text();
    expect(html).not.toContain("yandex.ru/ads/system/context.js");
    expect(html).not.toContain("yandex_rtb_");
  });

  it("без ID РСЯ - прежняя заглушка, без загрузчика", async () => {
    const html = await renderHomePage({ ...base }, "ru", false).text();
    expect(html).not.toContain("context.js");
    expect(html).toContain("Здесь может быть ваша реклама");
  });

  it("боковые колонки - только если заданы, и рендерятся только на широком экране", async () => {
    const html = await renderHomePage(env({ YANDEX_RTB_LEFT: "R-A-20435188-2", YANDEX_RTB_RIGHT: "R-A-20435188-3" }), "ru", false).text();
    expect(html).toContain('class="rtb-rail rtb-rail-left"');
    expect(html).toContain('id="yandex_rtb_R-A-20435188-2"');
    expect(html).toContain('id="yandex_rtb_R-A-20435188-3"');
    expect(html).toContain('matchMedia("(min-width: 1024px)")');
    expect(count(html, "context.js")).toBe(1);
    expect(await renderHomePage(env(), "ru", false).text()).not.toContain('class="rtb-rail rtb-rail-left"');
  });

  it("политика конфиденциальности упоминает РСЯ, когда реклама включена", async () => {
    const ru = await renderPrivacyPage("ru", "https://threadsviewer.online", true, true).text();
    expect(ru).toContain("Рекламную сеть Яндекса");
    expect(ru).not.toContain("пиксели рекламных сетей");
    const en = await renderPrivacyPage("en", "https://threadsviewer.online", true, true).text();
    expect(en).toContain("Yandex Advertising Network");
    expect(await renderPrivacyPage("ru", "https://threadsviewer.online", true, false).text()).not.toContain("Рекламную сеть Яндекса");
  });

  it("главная: блок 1 стоит прямо перед «Часто задаваемые вопросы», колонки 2 и 3 по бокам", async () => {
    const html = await renderHomePage(env({ YANDEX_RTB_LEFT: "R-A-20435188-2", YANDEX_RTB_RIGHT: "R-A-20435188-3" }), "ru", false).text();
    const b1 = html.indexOf('id="yandex_rtb_R-A-20435188-1"');
    const faq = html.indexOf('class="faq-card"');
    expect(b1).toBeGreaterThan(0);
    expect(faq).toBeGreaterThan(b1);
    expect(html.slice(b1, faq)).not.toContain("<section");
    expect(html).toMatch(/rtb-rail-left[\s\S]*yandex_rtb_R-A-20435188-2/);
    expect(html).toMatch(/rtb-rail-right[\s\S]*yandex_rtb_R-A-20435188-3/);
  });

  it("pr97: колонки - в якоре в начале ленты (ниже шапки и плашки бота), стоят на месте в странице, у краёв окна", async () => {
    const e = env({ YANDEX_RTB_LEFT: "R-A-20435188-2", YANDEX_RTB_RIGHT: "R-A-20435188-3" });
    for (const html of [await renderHomePage(e, "ru", false).text(), await renderProfilePage(e, "zuck", null, null, "ru").text()]) {
      const main = html.indexOf('<main class="container">');
      const rails = html.indexOf('<div class="rtb-rails">');
      expect(main).toBeGreaterThan(html.indexOf('class="notice-bar'));
      expect(rails).toBeGreaterThan(main);
      expect(html.slice(main, rails).trim()).toBe('<main class="container">');
      expect(html.split('class="rtb-rails"').length - 1).toBe(1);
    }
    const { RTB_CSS } = await import("../src/rtb");
    expect(RTB_CSS).toContain("position: absolute");
    expect(RTB_CSS).not.toContain("position: fixed");
    expect(RTB_CSS).toContain("left: calc(16px - (100vw - 100%) / 2)");
  });

  it("pr98: основной блок запрашивается раньше боковых, хотя колонки выше в разметке", async () => {
    const e = env({ YANDEX_RTB_LEFT: "R-A-20435188-2", YANDEX_RTB_RIGHT: "R-A-20435188-3" });
    const html = await renderHomePage(e, "ru", false).text();
    const body = html.slice(html.indexOf("<body"));
    const scripts = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.includes("yaContextCb.push"));
    expect(scripts.length).toBe(3);
    const order: string[] = [];
    const listeners: Array<() => void> = [];
    const win: any = {
      matchMedia: () => ({ matches: true }),
      yaContextCb: { push: (fn: () => void) => fn() },
    };
    const doc: any = { readyState: "loading", addEventListener: (_: string, fn: () => void) => listeners.push(fn) };
    const Ya = { Context: { AdvManager: { render: (o: any) => order.push(o.blockId) } } };
    for (const src of scripts) new Function("window", "document", "Ya", src)(win, doc, Ya);
    listeners.forEach((fn) => fn());
    expect(order).toEqual(["R-A-20435188-1", "R-A-20435188-2", "R-A-20435188-3"]);
  });

  it("pr99: на телефоне - ссылка на Telegram под блоком и в подвале; страница не шире экрана", async () => {
    const html = await renderHomePage(env(), "ru", false).text();
    expect(html).toContain('<div class="rtb-contact rtb-contact-mobile"><a href="https://t.me/olekksiy"');
    expect(html).toMatch(/@media \(max-width: 480px\) \{ \.rtb-contact-mobile \{ display: block; \} \}/);
    const footer = html.slice(html.indexOf('class="footer-links-row"'));
    expect(footer.slice(0, 900)).toContain('href="https://t.me/olekksiy"');
    expect(html).toContain("@supports (overflow: clip) { body { overflow-x: clip; } }");
    expect(html).toMatch(/\.footer-links-row \{[^}]*flex-wrap: wrap/);
    expect(html).toMatch(/\.rtb-slot \{[^}]*overflow: hidden/);
  });

  it("pr103: РСЯ в wrangler.toml отключена, ID для включения записаны в комментарии", async () => {
    // @ts-ignore - в проекте нет типов Node
    const fs: any = await import("node:fs");
    const toml: string = fs.readFileSync("wrangler.toml", "utf8");
    expect(toml).toMatch(/^YANDEX_RTB_MAIN = ""$/m);
    expect(toml).toMatch(/^YANDEX_RTB_LEFT = ""$/m);
    expect(toml).toMatch(/^YANDEX_RTB_RIGHT = ""$/m);
    expect(toml).toContain('MAIN = "R-A-20435188-1", LEFT = "R-A-20435188-2", RIGHT = "R-A-20435188-3"');
  });

  it("pr103: без ID РСЯ - ни скрипта Яндекса, ни колонок, вместо блока заглушка с Telegram", async () => {
    const html = await renderHomePage({ BOT_USERNAME: "threadsreaderbot" } as any, "ru", false).text();
    expect(html).not.toContain("yandex.ru/ads/system/context.js");
    expect(html).not.toContain('class="rtb-rails"');
    expect(html).toContain('id="adPlaceholder"');
    expect(html).toContain('href="https://t.me/olekksiy"');
  });
});
