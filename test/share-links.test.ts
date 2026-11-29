import { describe, expect, it } from "vitest";
import { siteProfileButton, siteProfileUrl } from "../src/siteLinks";
import { renderProfilePage, renderRobotsTxt, telegramShareUrl } from "../src/web";

describe("pr104: ссылки бот -> сайт", () => {
  it("UTM-метки и язык", () => {
    expect(siteProfileUrl({ SITE_URL: "https://threadsviewer.online/" }, "@Zuck", "limit", "ru"))
      .toBe("https://threadsviewer.online/@zuck?utm_source=telegram_bot&utm_medium=bot&utm_campaign=limit");
    expect(siteProfileUrl({}, "zuck", "posts", "de")).toBe("https://threadsviewer.online/@zuck?lang=en&utm_source=telegram_bot&utm_medium=bot&utm_campaign=posts");
  });
  it("кнопка при исчерпанном лимите зовёт смотреть бесплатно на сайте", () => {
    expect(siteProfileButton({}, "zuck", "ru", "limit").text).toBe("🌐 Смотреть @zuck бесплатно на сайте");
    expect(siteProfileButton({}, "zuck", "en", "comments_limit").text).toBe("🌐 View @zuck free on the website");
  });
});

describe("pr104: «Поделиться» на странице профиля", () => {
  it("ссылка t.me/share с чистым адресом профиля и меткой источника", () => {
    const u = telegramShareUrl("https://threadsviewer.online", "Zuck", "ru");
    expect(u.startsWith("https://t.me/share/url?url=")).toBe(true);
    const target = decodeURIComponent(u.split("url=")[1].split("&text=")[0]);
    expect(target).toBe("https://threadsviewer.online/@zuck?utm_source=share&utm_medium=telegram");
    expect(decodeURIComponent(u.split("&text=")[1])).toBe("@zuck в Threads - читать без регистрации");
  });
  it("на странице профиля - кнопка «Отправить в Telegram» и системное «Поделиться»", async () => {
    const html = await renderProfilePage({ BOT_USERNAME: "threadsreaderbot" } as any, "zuck", null, null, "ru").text();
    expect(html).toContain("Отправить в Telegram");
    expect(html).toContain("https://t.me/share/url?url=" + encodeURIComponent("https://threadsviewer.online/@zuck?utm_source=share&utm_medium=telegram").replace(/&/g, "&amp;"));
    expect(html).toContain("navigator.share");
    expect(html).toContain("out.set('utm_source', 'share')");
  });
  it("robots.txt: Яндекс склеивает адреса с UTM-метками", async () => {
    const txt = await renderRobotsTxt("https://threadsviewer.online").text();
    expect(txt).toContain("Clean-param: ref&auth&payment&v&utm_source&utm_medium&utm_campaign /");
  });
});
