import { describe, expect, it } from "vitest";
import type { Env } from "../src/config";
import { adsterraConfig, adsterraEnabled, adsterraScript } from "../src/adsterra";
import { renderHomePage, renderProfilePage, renderPrivacyPage } from "../src/web";

const KEYS = {
  ADSTERRA_728X90: "577c1f273d7cb031706aad21c805ed95",
  ADSTERRA_320X50: "52bcf21440462e22c2753ec34a9d98b2",
  ADSTERRA_160X600: "7554e8ac371e7493b3aa56e725132c28",
  ADSTERRA_300X250: "129aec1f59853873e7b8c1e9684b87a7",
};
const env = (extra: Record<string, unknown> = {}) => ({ BOT_USERNAME: "threadsreaderbot", ...KEYS, ...extra }) as unknown as Env;
const profile = { username: "zuck", displayName: "Z", bio: "", avatar: "", followers: "", verified: false };
const posts = [1, 2, 3, 4].map((i) => ({ id: "C" + i, text: "p" + i, has_image: false, has_video: false, postUrl: "/@zuck/post/C" + i }));

describe("pr111: баннеры Adsterra", () => {
  it("ключи проверяются, мусор и чужой хост не проходят", () => {
    const c = adsterraConfig(env({ ADSTERRA_728X90: "bad<script>", ADSTERRA_HOST: "javascript:alert(1)" }));
    expect(c.k728).toBe("");
    expect(c.k320).toBe(KEYS.ADSTERRA_320X50);
    expect(c.host).toBe("https://bicea.org/22");
    expect(adsterraEnabled({} as Env)).toBe(false);
  });

  it("главная: слот вместо заглушки, колонки 160x600, ленты нет; скрипт сети не грузится напрямую", async () => {
    const html = await renderHomePage(env(), "ru").text();
    expect(html).toContain('class="ax-slot ax-main" data-k728="577c1f273d7cb031706aad21c805ed95" data-k320="52bcf21440462e22c2753ec34a9d98b2"');
    expect(html).not.toContain("Здесь может быть ваша реклама");
    expect(html.match(/class="ax-rail ax-rail-(left|right)"/g)).toHaveLength(2);
    expect(html).toContain('var K300 = ""');
    // скрипт Adsterra только внутри изолированной рамки (srcdoc), не на самой странице
    expect(html).not.toMatch(/<script[^>]+src="https:\/\/bicea\.org/);
    expect(html).toContain("allow-popups-to-escape-sandbox");
    expect(html).not.toContain("allow-top-navigation");
    expect(html).toContain("показа рекламы");
  });

  it("профиль: 300x250 в ленте после 3-го поста (на узких экранах)", async () => {
    const html = await renderProfilePage(env(), "zuck", { profile, posts } as any, null, "ru").text();
    expect(html).toContain(`var K300 = "${KEYS.ADSTERRA_300X250}"`);
    expect(html).toContain("cards[2].parentNode.insertBefore");
    expect(html).toContain("ax-main");
  });

  it("подписчикам бота рекламы нет; при включённой РСЯ Adsterra не показывается", async () => {
    const prem = await renderProfilePage(env(), "zuck", { profile, posts } as any, null, "ru", true).text();
    expect(prem).not.toContain('class="ax-slot ax-main"');
    expect(prem).not.toContain('class="ax-rail');
    expect(prem).not.toContain("var K300");
    expect(adsterraScript(env(), "ru", true, true)).toBe("");
    const withRtb = env({ YANDEX_RTB_MAIN: "R-A-20435188-1" });
    expect(adsterraEnabled(withRtb)).toBe(false);
    const html = await renderHomePage(withRtb, "ru").text();
    expect(html).not.toContain('class="ax-slot ax-main"');
    expect(html).toContain("yandex_rtb_R-A-20435188-1");
  });

  it("без ключей - прежняя заглушка", async () => {
    const html = await renderHomePage({ BOT_USERNAME: "threadsreaderbot" } as Env, "ru").text();
    expect(html).toContain("Здесь может быть ваша реклама");
    expect(html).not.toContain('class="ax-slot ax-main"');
  });

  it("политика конфиденциальности называет Adsterra", async () => {
    const html = await renderPrivacyPage("ru", "https://threadsviewer.online", true, "adsterra").text();
    expect(html).toContain("рекламную сеть Adsterra");
    expect(html).not.toContain("Рекламную сеть Яндекса");
  });

  it("pr113: в wrangler.toml Adsterra выключена - на сайте заглушка с Telegram", async () => {
    // @ts-ignore
    const fs = await import("node:fs");
    const toml = fs.readFileSync("wrangler.toml", "utf8");
    for (const k of ["ADSTERRA_728X90", "ADSTERRA_320X50", "ADSTERRA_160X600", "ADSTERRA_300X250"]) {
      expect(toml).toMatch(new RegExp(`^${k} = ""$`, "m"));
    }
    const html = await renderHomePage({ BOT_USERNAME: "threadsreaderbot" } as Env, "ru").text();
    expect(html).toContain("Здесь может быть ваша реклама");
    expect(html).toContain('href="https://t.me/olekksiy"');
    expect(html).not.toContain("bicea.org");
  });
});
