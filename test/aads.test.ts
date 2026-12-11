import { describe, expect, it } from "vitest";
import type { Env } from "../src/config";
import { aadsEnabled, aadsId } from "../src/aads";
import { renderHomePage, renderProfilePage, renderPrivacyPage } from "../src/web";
const env = (extra: object = {}) => ({ AADS_MAIN: "2465143", BOT_USERNAME: "threadsreaderbot", ...extra }) as Env;
const profile = { username: "zuck", displayName: "Z", bio: "", avatar: "", followers: "", verified: false };
describe("AADS adaptive banner", () => {
  it("configured, exactly one supplied iframe on home and profile, no Adsterra even with old keys", async () => {
    const e = env({ ADSTERRA_160X600: "7554e8ac371e7493b3aa56e725132c28", ADSTERRA_728X90: "577c1f273d7cb031706aad21c805ed95" });
    const pages = [await renderHomePage(e, "ru").text(), await renderProfilePage(e,"zuck",{profile,posts:[]} as any,null,"ru").text()];
    for (const html of pages) {
      expect(html.match(/data-aa="2465143"/g)).toHaveLength(1);
      expect(html).toContain('src="https://acceptable.a-ads.com/2465143/?size=Adaptive"');
      expect(html).not.toContain('class="ax-slot ax-main"');
      expect(html).not.toContain('class="ax-rail ax-rail-left"');
      expect(html).not.toContain('var K300');
    }
  });
  it("premium is ad-free and RTB has precedence", async () => {
    expect(await renderHomePage(env(), "ru", true).text()).not.toContain('data-aa="');
    expect(await renderProfilePage(env(),"zuck",{profile,posts:[]} as any,null,"ru",true).text()).not.toContain('data-aa="');
    const rtb = env({YANDEX_RTB_MAIN:"R-A-20435188-1"});
    expect(aadsEnabled(rtb)).toBe(false);
    expect(await renderHomePage(rtb,"ru").text()).not.toContain('data-aa="');
  });
  it("validates ID, missing ID falls back, policy names AADS", async () => {
    expect(aadsId(env({AADS_MAIN:'1" onload="evil'}))).toBe("");
    expect(await renderHomePage(env({AADS_MAIN:""}),"ru").text()).toContain("Здесь может быть ваша реклама");
    expect(await renderPrivacyPage("ru", "https://threadsviewer.online", false, "aads").text()).toContain("AADS (A-ADS)");
  });
  it("deploy configuration enables AADS and disables Adsterra", async () => {
    // @ts-ignore
    const fs = await import("node:fs"); const toml = fs.readFileSync("wrangler.toml", "utf8");
    expect(toml).toMatch(/^AADS_MAIN = "2465143"$/m);
    for (const k of ["ADSTERRA_728X90", "ADSTERRA_320X50", "ADSTERRA_160X600", "ADSTERRA_300X250"]) expect(toml).toMatch(new RegExp(`^${k} = ""$`, "m"));
  });
});
