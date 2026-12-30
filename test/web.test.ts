import { describe, expect, it, vi } from "vitest";
import {
  detectLanguage,
  FALLBACK_JS,
  renderFallbackScript,
  handleImageProxy,
  renderHomePage,
  renderNotFoundPage,
  renderPrivacyPage,
  renderProfilePage,
  renderRobotsTxt,
  renderSitemap,
  renderTermsPage,
} from "../src/web";
import type { Env } from "../src/config";

const mockEnv: Env = {
  DB: {} as any,
  BROWSER: {} as any,
  UPDATES: {} as any,
  TELEGRAM_TOKEN: "123456:ABC-DEF",
  CRYPTO_BOT_TOKEN: "crypto_token",
  WEBHOOK_SECRET: "secret123",
  ADMIN_IDS: "123",
  BASE_URL: "https://www.threads.com",
  SITE_URL: "https://threadsviewer.online",
  SITE_DOMAIN: "threadsviewer.online",
};

describe("Language Detection", () => {
  it("detects language from query param", () => {
    expect(detectLanguage(new Request("https://site.com/?lang=en"))).toBe("en");
    expect(detectLanguage(new Request("https://site.com/?lang=ru"))).toBe("ru");
  });

  it("detects language from cookie", () => {
    const req = new Request("https://site.com/", {
      headers: { cookie: "lang=en; other=123" },
    });
    expect(detectLanguage(req)).toBe("en");
  });

  it("detects Russian from accept-language or CIS country", () => {
    const reqRu = new Request("https://site.com/", {
      headers: { "accept-language": "ru-RU,ru;q=0.9" },
    });
    expect(detectLanguage(reqRu)).toBe("ru");

    const reqBy = new Request("https://site.com/", {
      headers: { "cf-ipcountry": "BY" },
    });
    expect(detectLanguage(reqBy)).toBe("ru");
  });

  it("defaults to Russian without an explicit choice (one language per URL for search engines)", () => {
    const reqUs = new Request("https://site.com/", {
      headers: { "accept-language": "en-US,en;q=0.9", "cf-ipcountry": "US" },
    });
    expect(detectLanguage(reqUs)).toBe("ru");
    expect(detectLanguage(new Request("https://site.com/?lang=en"))).toBe("en");
    expect(detectLanguage(new Request("https://site.com/", { headers: { cookie: "a=1; lang=en" } }))).toBe("en");
  });
});

describe("Web Viewer SSR & Routing", () => {
  it("renders Russian homepage with blue zuck example and search fill", async () => {
    const res = renderHomePage(mockEnv, "ru");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("Threads Viewer");
    expect(html).toContain("Читайте Threads без VPN");
    expect(html).toContain("heroSearchInput");
    expect(html).toContain("exampleZuck");
    expect(html).toContain("fillSearch('zuck')");
    expect(html).toContain("blue-example-link");
    expect(html).toContain("zuck</span>");
    expect(html).toContain('data-theme="light"');
    expect(html).toContain('--c1: #d3cbbe');
    expect(html).toMatch(/html\[data-theme="light"\] \.notice-bar \{\s*background: #e9e3d6/);
    expect(html).toMatch(/html\[data-theme="light"\] \.tg-callout-btn \{\s*background: #466361/);
    expect(html).toContain('background: #dbd3c5');
    expect(html).toContain("themeToggleBtn");
    expect(html).toContain('content="no-referrer"');
    expect(html).toContain("https://t.me/threadsreaderbot");
  });

  it("uses threadsviewer.online domain in canonical and og tags", async () => {
    const resHome = renderHomePage(mockEnv, "ru");
    const htmlHome = await resHome.text();
    expect(htmlHome).toContain('href="https://threadsviewer.online/"');
    expect(htmlHome).toContain('content="https://threadsviewer.online/"');

    const resProf = renderProfilePage(mockEnv, "zuck", null, null, "ru");
    const htmlProf = await resProf.text();
    expect(htmlProf).toContain('href="https://threadsviewer.online/@zuck"');
    expect(htmlProf).toContain('content="https://threadsviewer.online/@zuck"');
  });

  it("renders English homepage when requested", async () => {
    const res = renderHomePage(mockEnv, "en");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Read Threads without VPN");
    expect(html).toContain("For example");
    expect(html).toContain("fillSearch('zuck')");
    expect(html).toContain("exampleZuck");
  });

  it("renders profile page with SSR data and escapes XSS", async () => {
    const initialData = {
      profile: {
        username: "testuser",
        displayName: "<script>alert(1)</script>Test",
        bio: "Bio with link https://example.com and @mention",
        avatar: "https://cdn.example.com/avatar.jpg",
        followers: "15K",
        verified: true,
      },
      posts: [
        {
          text: "First post text <alert>",
          has_image: true,
          has_video: false,
          imageUrl: "https://scontent.cdninstagram.com/pic.jpg",
          date: "2h",
          author: "testuser",
        },
      ],
    };

    const res = renderProfilePage(mockEnv, "testuser", initialData, null, "ru");
    expect(res.status).toBe(200);
    const html = await res.text();

    // Check escaping
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("@testuser");
    expect(html).toContain("First post text &lt;alert&gt;");
    expect(html).toContain("https://scontent.cdninstagram.com/pic.jpg");
    expect(html).toContain("post-mention");
    expect(html).toContain('referrerpolicy="no-referrer"');
    expect(html).toContain('post-metric');
    expect(html).toContain('comment-btn');
    expect(html).toContain('comments-loading');
    expect(html).toContain('status-card');
    expect(html).toContain('comment-author-avatar');
    expect(html).toContain('btn-nav-tg');
    expect(html).toContain('btn-lang-toggle');
    expect(html).toContain('btn-theme-toggle');
    expect(html).toContain('height: 32px');
    expect(html).toContain('min-height: 32px');
    expect(html).toContain('max-height: 32px');
  });

  it("renders video element when post has videoUrl", async () => {
    const dataWithVideo = {
      profile: {
        username: "testuser",
        displayName: "Test",
        bio: "Bio",
        avatar: "",
        followers: "100",
        verified: false,
      },
      posts: [
        {
          text: "Post with video",
          has_image: true,
          has_video: true,
          videoUrl: "https://scontent.cdninstagram.com/v/video.mp4",
          imageUrl: "https://scontent.cdninstagram.com/v/poster.jpg",
          date: "2026-09-15T23:01:39.000Z",
          author: "testuser",
          likes: "142",
          replies: "35",
        },
      ],
    };

    const res = renderProfilePage(mockEnv, "testuser", dataWithVideo, null, "ru");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<video");
    expect(html).toContain("/api/media?url=");
    expect(html.match(/<video [^>]*preload="none"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).not.toContain('preload="metadata"');
    expect(html).toContain("142");
    expect(html).toContain("(35)");
    expect(html).toContain("2026-09-15 23:01");
    expect(html).not.toContain("2026-09-15T23:01:39.000Z");
  });

  it("renders prominent error status card when profile is not found or error occurred", async () => {
    const res = renderProfilePage(mockEnv, "nonexistent_user", null, "Профиль не найден в Threads", "ru");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("status-card-error");
    expect(html).toContain("Профиль не найден в Threads");
    expect(html).toContain("loadingStatusAction");
  });

  it("renders terms and privacy policy pages", async () => {
    const termsRes = renderTermsPage("ru");
    expect(termsRes.status).toBe(200);
    const termsText = await termsRes.text();
    expect(termsText).toContain("Пользовательское соглашение");
    expect(termsText).toContain("Политика лимитов на сайте");
    expect(termsText).toContain("cookieBanner");

    const privRes = renderPrivacyPage("ru");
    expect(privRes.status).toBe(200);
    const privText = await privRes.text();
    expect(privText).toContain("Политика конфиденциальности");
    expect(privText).toContain("152-ФЗ");
    expect(privText).toContain("cookieBanner");

    const termsEn = renderTermsPage("en");
    expect(termsEn.status).toBe(200);
    const termsEnText = await termsEn.text();
    expect(termsEnText).toContain("Terms of Service");
    expect(termsEnText).toContain("Website Usage Limits");
    expect(termsEnText).toContain("cookieBanner");
  });

  it("renders cookie banner and ad-free upgrade link on pages", async () => {
    const homeRes = renderHomePage(mockEnv, "ru");
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain("cookieBanner");
    expect(homeHtml).toContain("Политика конфиденциальности");
    expect(homeHtml).toContain('href="/donate?lang=ru"');
    expect(homeHtml).toContain('id="adPlaceholder"');
    expect(homeHtml).not.toContain('id="pricing"');

    const profileRes = renderProfilePage(mockEnv, "zuck", null, null, "ru");
    const profileHtml = await profileRes.text();
    expect(profileHtml).toContain("cookieBanner");
    expect(profileHtml).toContain('href="/donate?lang=ru"');
    expect(profileHtml).toContain('id="adPlaceholder"');
  });

  it("renders robots.txt and sitemap.xml for SEO", async () => {
    const robotsRes = renderRobotsTxt("https://mythreads.workers.dev");
    expect(robotsRes.status).toBe(200);
    const robotsTxt = await robotsRes.text();
    expect(robotsTxt).toContain("Allow: /");
    expect(robotsTxt).toContain("Sitemap: https://mythreads.workers.dev/sitemap.xml");

    const sitemapRes = renderSitemap("https://mythreads.workers.dev", ["durov", "zuck"]);
    expect(sitemapRes.status).toBe(200);
    const xml = await sitemapRes.text();
    expect(xml).toContain("<loc>https://mythreads.workers.dev/@durov</loc>");
    expect(xml).toContain("<loc>https://mythreads.workers.dev/@zuck</loc>");
  });

  it("serves Yandex and Google webmaster verification files and meta tags", async () => {
    const worker = (await import("../src/index")).default;
    const fakeCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

    // Yandex verification HTML file
    const reqYandex = new Request("https://threadsviewer.online/yandex_f2e3a97ba3ea12b6.html");
    const resYandex = await worker.fetch(reqYandex, mockEnv, fakeCtx);
    expect(resYandex.status).toBe(200);
    expect(resYandex.headers.get("content-type")).toContain("text/html");
    expect(await resYandex.text()).toContain("Verification: f2e3a97ba3ea12b6");

    // Google verification HTML file
    const reqGoogle = new Request("https://threadsviewer.online/google3ae2b24cd673c270.html");
    const resGoogle = await worker.fetch(reqGoogle, mockEnv, fakeCtx);
    expect(resGoogle.status).toBe(200);
    expect(await resGoogle.text()).toContain("google-site-verification: google3ae2b24cd673c270.html");

    // Verification meta tags on home page
    const resHome = renderHomePage(mockEnv, "ru");
    const htmlHome = await resHome.text();
    expect(htmlHome).toContain('<meta name="yandex-verification" content="f2e3a97ba3ea12b6">');
    expect(htmlHome).toContain('<meta name="google-site-verification" content="cgAMWfV193QZiRMRVEtwzGA4JFcCR6sfixu2ws2TLBg">');
    expect(htmlHome).toContain('<meta name="google-site-verification" content="google3ae2b24cd673c270">');
    expect(htmlHome).toContain('<meta name="mitgo-verification" content="29cab922-c980-4a1e-befe-778cda341cad">');
    expect(htmlHome).toContain('<meta name="octoclick-verification" content="d5d73c85da6094ca132849a4fc7b3a67">');
    expect(htmlHome).toContain('<meta name="octoclick-verification" content="606e95d69781b66aad762b85526bb4eb">');
    for (const path of ["/606e95d69781b66aad762b85526bb4eb.html", "//606e95d69781b66aad762b85526bb4eb.html"]) {
      const octo = await worker.fetch(new Request("https://threadsviewer.online" + path), mockEnv, fakeCtx);
      expect(octo.status).toBe(200);
      expect(await octo.text()).toBe("606e95d69781b66aad762b85526bb4eb");
    }
  });

  it("serves Threads favicon, OpenGraph banner, and SEO rich snippet markup", async () => {
    const worker = (await import("../src/index")).default;
    const fakeCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

    // Favicon SVG (custom user SVG)
    const favReq = new Request("https://threadsviewer.online/favicon.svg");
    const favRes = await worker.fetch(favReq, mockEnv, fakeCtx);
    expect(favRes.status).toBe(200);
    expect(favRes.headers.get("content-type")).toBe("image/svg+xml");
    const favSvg = await favRes.text();
    expect(favSvg).toContain("<svg");

    // Favicon ICO (binary icon)
    const icoReq = new Request("https://threadsviewer.online/favicon.ico");
    const icoRes = await worker.fetch(icoReq, mockEnv, fakeCtx);
    expect(icoRes.status).toBe(200);
    expect(icoRes.headers.get("content-type")).toBe("image/x-icon");

    // OpenGraph banner SVG with centered search button
    const ogReq = new Request("https://threadsviewer.online/og-image.svg");
    const ogRes = await worker.fetch(ogReq, mockEnv, fakeCtx);
    expect(ogRes.status).toBe(200);
    expect(ogRes.headers.get("content-type")).toBe("image/svg+xml");
    const ogSvg = await ogRes.text();
    expect(ogSvg).toContain("Threads Viewer");
    expect(ogSvg).toContain("threadsviewer.online");
    expect(ogSvg).toContain('text-anchor="middle"');
    expect(ogSvg).toContain('dominant-baseline="central"');
    expect(ogSvg).toContain('<image href="data:image/png;base64');

    // Home page meta tags, favicon links, and JSON-LD structured data
    const homeRes = renderHomePage(mockEnv, "ru");
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg?v=');
    expect(homeHtml).toContain('<meta name="keywords"');
    expect(homeHtml).toContain("threads без впн");
    expect(homeHtml).toContain('<meta property="og:image" content="https://threadsviewer.online/og-image.svg?v=');
    expect(homeHtml).toContain('"@type": "WebSite"');
    expect(homeHtml).toContain('"@type": "SearchAction"');
  });

  it("renders ad-free premium state when isPremium is true", async () => {
    const resHome = renderHomePage(mockEnv, "ru", true);
    const htmlHome = await resHome.text();
    expect(htmlHome).not.toContain('<div class="sponsor-card">');
    expect(htmlHome).toContain("Премиум активен");

    const resProfile = renderProfilePage(mockEnv, "zuck", null, null, "ru", true);
    const htmlProfile = await resProfile.text();
    expect(htmlProfile).not.toContain('<div class="sponsor-card">');
    expect(htmlProfile).toContain("Премиум активен");
  });

  it("renders the own 'your ad here' placeholder instead of third-party ads", async () => {
    const htmlRu = await renderHomePage(mockEnv, "ru", false, "RU").text();
    expect(htmlRu).toContain('id="adPlaceholder"');
    expect(htmlRu).toContain("Здесь может быть ваша реклама");
    expect(htmlRu).not.toContain("Быстрый VPN и приватный доступ");

    const htmlUs = await renderHomePage(mockEnv, "en", false, "US").text();
    expect(htmlUs).toContain("Your ad could be here");
    expect(htmlUs).not.toContain("Anonymous Social Feed Proxy");
    // подписчикам бота блок не показываем
    expect(await renderHomePage(mockEnv, "ru", true, "RU").text()).not.toContain('id="adPlaceholder"');
  });

  it("creates and verifies web auth tokens", async () => {
    const { createAuthToken, verifyAuthToken } = await import("../src/auth");
    const token = await createAuthToken(777, "secret_key_123");
    expect(token).toContain("777.");

    const verified = await verifyAuthToken(token, "secret_key_123");
    expect(verified).toBe(777);

    const wrongKey = await verifyAuthToken(token, "wrong_secret");
    expect(wrongKey).toBeNull();
  });

  it("renders support form on home and profile pages", async () => {
    const resHomeRu = renderHomePage(mockEnv, "ru");
    const htmlHomeRu = await resHomeRu.text();
    expect(htmlHomeRu).toContain('id="supportSection"');
    expect(htmlHomeRu).toContain("Остались вопросы? Напишите нам");
    expect(htmlHomeRu).toContain('id="supportContact"');
    expect(htmlHomeRu).toContain('id="supportMessage"');
    expect(htmlHomeRu).toContain('id="supportSubmitBtn"');

    const resHomeEn = renderHomePage(mockEnv, "en");
    const htmlHomeEn = await resHomeEn.text();
    expect(htmlHomeEn).toContain('id="supportSection"');
    expect(htmlHomeEn).toContain("Have questions? Contact us");
    expect(htmlHomeEn).toContain("Telegram @username or email (optional)");

    const resProfRu = renderProfilePage(mockEnv, "zuck", null, null, "ru");
    const htmlProfRu = await resProfRu.text();
    expect(htmlProfRu).toContain('id="supportSection"');
    expect(htmlProfRu).toContain("Остались вопросы? Напишите нам");
  });

  it("handles /api/support endpoint validations", async () => {
    const worker = (await import("../src/index")).default;
    const fakeCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

    // Too short message
    const reqShort = new Request("https://site.com/api/support", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "hi" }),
    });
    const resShort = await worker.fetch(reqShort, mockEnv, fakeCtx);
    expect(resShort.status).toBe(400);

    // Empty body
    const reqEmpty = new Request("https://site.com/api/support", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const resEmpty = await worker.fetch(reqEmpty, mockEnv, fakeCtx);
    expect(resEmpty.status).toBe(400);
  });

  it("renders popular creators and favorites on home page", async () => {
    const res = renderHomePage(mockEnv, "ru");
    const html = await res.text();
    expect(html).toContain("Популярные авторы");
    expect(html).toContain("/@durov");
    expect(html).toContain("/@zuck");
    expect(html).toContain("/@mrbeast");
    expect(html).toContain('id="favoritesSection"');
    expect(html).toContain("Закладки");
  });

  it("renders single thread view with rich OpenGraph tags and post highlighting", async () => {
    const data = {
      profile: {
        username: "zuck",
        displayName: "Mark Zuckerberg",
        bio: "Building Meta",
        avatar: "https://scontent.cdninstagram.com/avatar.jpg",
        followers: "15M",
        verified: true,
      },
      posts: [
        {
          id: "post_101",
          text: "Excited to launch our newest AI model today across all platforms!",
          has_image: true,
          has_video: false,
          imageUrl: "https://scontent.cdninstagram.com/post_101.jpg",
          date: "1h",
          author: "zuck",
        },
      ],
    };

    const res = renderProfilePage(mockEnv, "zuck", data, null, "ru", false, "RU", "post_101", "https://threads-viewer.com");
    const html = await res.text();
    expect(html).toContain('<meta property="og:title" content="@zuck: &quot;Excited to launch our newest AI model today across all platforms!&quot;">');
    expect(html).toContain('<meta property="og:description" content="Excited to launch our newest AI model today across all platforms!">');
    expect(html).toContain('content="https://threads-viewer.com/api/img?url=https%3A%2F%2Fscontent.cdninstagram.com%2Fpost_101.jpg"');
    expect(html).toContain('post-highlighted');
    expect(html).toContain('id="post-post_101"');
    expect(html).toContain('id="favToggleBtn"');
    expect(html).toContain('start=track_zuck');
  });

  it("contains syntactically valid JavaScript scripts on profile and home pages", async () => {
    const pages = [
      renderProfilePage(mockEnv, "zuck", null, null, "ru"),
      renderProfilePage(mockEnv, "zuck", { profile: { username: "zuck", displayName: "Mark", bio: "Bio", avatar: "https://example.com/a.jpg", followers: "10M", verified: true }, posts: [] }, null, "ru"),
      renderHomePage(mockEnv, "ru"),
      renderHomePage(mockEnv, "en"),
    ];

    for (const res of pages) {
      const html = await res.text();
      const matches = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
      expect(matches.length).toBeGreaterThan(0);
      for (const scriptTag of matches) {
        const code = scriptTag.replace(/<\/?script>/g, "");
        expect(() => new Function(code)).not.toThrow();
      }
    }
  });

  describe("Anonymous Creator Tracking", () => {
    it("enforces free vs premium limits for tracking", async () => {
      const { Database } = await import("../src/db");
      const fakeDb = {
        prepare: (q: string) => ({
          bind: (..._args: any[]) => ({
            first: async () => {
              if (q.includes("FROM subscriptions")) return null; // free user
              if (q.includes("COUNT(*) c FROM user_tracks")) return { c: 0 };
              return null;
            },
            all: async () => ({ results: [] }),
            run: async () => ({ meta: { changes: 1 } }),
          }),
        }),
        batch: async () => [],
      };
      const db = new Database({ DB: fakeDb as any } as any);
      const freeRes = await db.addTrack(12345, "zuck");
      expect(freeRes.ok).toBe(false);
      expect(freeRes.error).toBe("free_limit");
    });
  });

  describe("Image Proxy Security", () => {
    it("rejects missing url parameter", async () => {
      const req = new Request("https://worker.dev/api/img");
      const res = await handleImageProxy(req);
      expect(res.status).toBe(400);
    });

    it("rejects forbidden SSRF hostnames", async () => {
      const req = new Request("https://worker.dev/api/img?url=https://internal-service.local/secret");
      const res = await handleImageProxy(req);
      expect(res.status).toBe(403);
    });

    it("accepts valid Instagram CDN hostnames", async () => {
      const req = new Request("https://worker.dev/api/img?url=https://scontent.cdninstagram.com/notfound.jpg");
      const upstream = vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response(null,{status:404}));
      try {
        const res = await handleImageProxy(req);
        expect(upstream).toHaveBeenCalledWith("https://scontent.cdninstagram.com/notfound.jpg",expect.anything());
        expect(res.status).toBe(404);
      } finally { upstream.mockRestore(); }
    });
  });

  describe("SEO & Edge Caching Routing", () => {
    it("handles /ru/ and /en/ language roots and /user/:username paths", async () => {
      const worker = (await import("../src/index")).default;
      const fakeCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

      const ruReq = new Request("https://threadsviewer.online/ru/");
      const ruRes = await worker.fetch(ruReq, mockEnv, fakeCtx);
      expect(ruRes.status).toBe(301);
      expect(ruRes.headers.get("location")).toBe("https://threadsviewer.online/");
      expect(ruRes.headers.get("set-cookie")).toContain("lang=ru");

      const enReq = new Request("https://threadsviewer.online/en/");
      const enRes = await worker.fetch(enReq, mockEnv, fakeCtx);
      expect(enRes.status).toBe(200);
      const enHtml = await enRes.text();
      expect(enHtml).toContain('lang="en"');

      // /user/zuck should render profile
      const userReq = new Request("https://threadsviewer.online/user/zuck");
      const userRes = await worker.fetch(userReq, mockEnv, fakeCtx);
      expect(userRes.status).toBe(200);
      const userHtml = await userRes.text();
      expect(userHtml).toContain("@zuck");

      // /zuck should 301 redirect to /@zuck
      const directReq = new Request("https://threadsviewer.online/zuck");
      const directRes = await worker.fetch(directReq, mockEnv, fakeCtx);
      expect(directRes.status).toBe(301);
      expect(directRes.headers.get("location")).toBe("https://threadsviewer.online/@zuck");

      // Scanner probes should return 404 immediately and NOT be treated as usernames
      const phpReq = new Request("https://threadsviewer.online/xmlrpc.php");
      const phpRes = await worker.fetch(phpReq, mockEnv, fakeCtx);
      expect(phpRes.status).toBe(404);

      const wpReq = new Request("https://threadsviewer.online/wp-login.php");
      const wpRes = await worker.fetch(wpReq, mockEnv, fakeCtx);
      expect(wpRes.status).toBe(404);

      const feedReq = new Request("https://threadsviewer.online/feed");
      const feedRes = await worker.fetch(feedReq, mockEnv, fakeCtx);
      expect(feedRes.status).toBe(404);
    });

    it("renders prominent Telegram callout card on homepage and notice bar", async () => {
      const homeRes = renderHomePage(mockEnv, "ru");
      const html = await homeRes.text();
      expect(html).toContain("tg-callout-card");
      expect(html).toContain("Читайте Threads прямо в Telegram");
      expect(html).toContain("tg-callout-btn");
      expect(html).toContain("notice-bar-highlight");

      const profileRes = renderProfilePage(mockEnv, "zuck", null, null, "ru");
      const profileHtml = await profileRes.text();
      expect(profileHtml).toContain("btn-sharp-tg");
      expect(profileHtml).toContain("notice-bar-highlight");
      expect(profileHtml).toContain("@zuck в Telegram");
    });

    it("includes language roots and cache-control in sitemap", async () => {
      const res = renderSitemap("https://threadsviewer.online", ["zuck", "durov"]);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("public, max-age=3600");
      const xml = await res.text();
      expect(xml).not.toContain("<loc>https://threadsviewer.online/ru/</loc>");
      expect(xml).toContain("<loc>https://threadsviewer.online/</loc>");
      expect(xml).toContain("<loc>https://threadsviewer.online/en/</loc>");
      expect(xml).toContain("<loc>https://threadsviewer.online/@zuck</loc>");
    });

    it("verifies edge cache helper fail-open behavior", async () => {
      const { matchEdgeCache, putEdgeCache } = await import("../src/cache");
      const req = new Request("https://threadsviewer.online/@zuck");
      const match = await matchEdgeCache(req);
      expect(match).toBeNull();

      const testRes = new Response("ok", { status: 200 });
      expect(() => putEdgeCache(req, testRes)).not.toThrow();
    });

    it("serves merchant payment verification meta tags, endpoints, and result.php callback", async () => {
      // 1. Meta tag on homepage
      const homeRes = renderHomePage(mockEnv, "ru");
      const homeHtml = await homeRes.text();
      expect(homeHtml).toContain('<meta name="verification" content="7d97667a3e056acab9aaf653807b4a03">');

      // 2. Direct verification endpoint
      const worker = (await import("../src/index")).default;
      const verifyReq = new Request("https://threadsviewer.online/7d97667a3e056acab9aaf653807b4a03");
      const verifyRes = await worker.fetch(verifyReq, mockEnv, {} as any);
      expect(verifyRes.status).toBe(200);
      expect(await verifyRes.text()).toBe("7d97667a3e056acab9aaf653807b4a03");

      const mitgoReq = new Request("https://threadsviewer.online/29cab922-c980-4a1e-befe-778cda341cad");
      const mitgoRes = await worker.fetch(mitgoReq, mockEnv, {} as any);
      expect(mitgoRes.status).toBe(200);
      expect(await mitgoRes.text()).toBe("29cab922-c980-4a1e-befe-778cda341cad");

      // 3. result.php GET ping
      const pingReq = new Request("https://threadsviewer.online/result.php");
      const pingRes = await worker.fetch(pingReq, mockEnv, {} as any);
      expect(pingRes.status).toBe(200);
      expect(await pingRes.text()).toBe("OK");

      // 4. result.php POST payment callback (RuKassa JSON format)
      const postReq = new Request("https://threadsviewer.online/result.php", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: 123456,
          order_id: 998877,
          amount: 99,
          in_amount: 99,
          data: JSON.stringify({ uid: 99999, days: 7 }),
          status: "PAID"
        }),
      });
      const postRes = await worker.fetch(postReq, mockEnv, {} as any);
      expect(postRes.status).toBe(200);
      expect(await postRes.text()).toBe("OK");

      // 5. Homepage payment success banner
      const successHome = renderHomePage(mockEnv, "ru", false, "RU", "https://threadsviewer.online", "success");
      const successHtml = await successHome.text();
      expect(successHtml).toContain("Оплата успешно завершена!");

      // 6. Homepage FAQ block & FAQPage Schema.org markup
      expect(homeHtml).toContain("faq-card");
      expect(homeHtml).toContain("Часто задаваемые вопросы");
      expect(homeHtml).toContain('"@type": "FAQPage"');

      // 7. ProfilePage & BreadcrumbList Schema.org markup
      const profileRes = renderProfilePage(mockEnv, "durov", null, null, "ru");
      const profileHtml = await profileRes.text();
      expect(profileHtml).toContain('"@type": "ProfilePage"');
      expect(profileHtml).toContain('"@type": "BreadcrumbList"');
      expect(profileHtml).toContain("@durov");
      expect(profileHtml).toContain('hreflang="ru"');
      expect(profileHtml).toContain('hreflang="en"');

      // 8. Hreflang on homepage & English SEO title
      expect(homeHtml).toContain('hreflang="ru"');
      expect(homeHtml).toContain('hreflang="en"');
      const enHome = renderHomePage(mockEnv, "en");
      const enHtml = await enHome.text();
      expect(enHtml).toContain("Anonymous Threads Viewer");

      // 9. Terms: free site, voluntary donations, bot subscription prices (Stars/USDT)
      const termsHtml = await renderTermsPage("ru", "https://threadsviewer.online").text();
      expect(termsHtml).toContain("Добровольные пожертвования");
      expect(termsHtml).toContain("не открывает никаких функций");
      expect(termsHtml).toContain("90 Stars");
      expect(termsHtml).toContain("590 Stars");
      expect(termsHtml).toContain('href="/donate?lang=ru"');
      expect(termsHtml).not.toContain("отключение рекламы");
      expect(termsHtml).toContain('threadsreaderbot');

      const termsEnHtml = await renderTermsPage("en", "https://threadsviewer.online").text();
      expect(termsEnHtml).toContain('25 Telegram Stars');
      expect(termsEnHtml).toContain('210 Stars');
      expect(termsEnHtml).toContain('590 Stars');
      expect(termsEnHtml).toContain("does not unlock any features");
      expect(termsEnHtml).toContain('threadsreaderbot');

      const payRes = await worker.fetch(new Request("https://threadsviewer.online/pay?plan=90"), mockEnv, {} as any);
      expect(payRes.status).toBe(301);
      expect(payRes.headers.get("location")).toBe("/donate");
    });

    it("serves custom styled 404 page for unknown URLs and avoids soft-404 redirects", async () => {
      const worker = (await import("../src/index")).default;
      const fakeCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

      // 1. Direct standalone 404 renderer
      const notFoundResRu = renderNotFoundPage("ru");
      expect(notFoundResRu.status).toBe(404);
      const notFoundHtmlRu = await notFoundResRu.text();
      expect(notFoundHtmlRu).toContain("404");
      expect(notFoundHtmlRu).toContain("Страница не найдена");
      expect(notFoundHtmlRu).toContain('content="noindex, follow"');
      expect(notFoundHtmlRu).toContain('<meta name="description"');

      const notFoundResEn = renderNotFoundPage("en");
      expect(notFoundResEn.status).toBe(404);
      const notFoundHtmlEn = await notFoundResEn.text();
      expect(notFoundHtmlEn).toContain("Page Not Found (404)");

      // 2. Unknown random URL should NOT 301 redirect and must return HTTP 404
      const unknownReq = new Request("https://threadsviewer.online/random_non_existent_page_123");
      const unknownRes = await worker.fetch(unknownReq, mockEnv, fakeCtx);
      expect(unknownRes.status).toBe(404);
      const unknownHtml = await unknownRes.text();
      expect(unknownHtml).toContain("404");

      // 3. Known creator /zuck should still 301 redirect to /@zuck
      const zuckReq = new Request("https://threadsviewer.online/zuck");
      const zuckRes = await worker.fetch(zuckReq, mockEnv, fakeCtx);
      expect(zuckRes.status).toBe(301);
      expect(zuckRes.headers.get("location")).toBe("https://threadsviewer.online/@zuck");

      // 4. Terms and Privacy meta descriptions for SEO
      const termsRes = renderTermsPage("ru");
      const termsHtml = await termsRes.text();
      expect(termsHtml).toContain('<meta name="description"');
      expect(termsHtml).toContain('<meta property="og:description"');
      expect(termsHtml).toContain('<meta property="og:locale" content="ru_RU"');

      const privacyRes = renderPrivacyPage("en");
      const privacyHtml = await privacyRes.text();
      expect(privacyHtml).toContain('<meta name="description"');
      expect(privacyHtml).toContain('<meta property="og:description"');
      expect(privacyHtml).toContain('<meta property="og:locale" content="en_US"');

      // 5. Clean-param and disallow directives in robots.txt
      const robotsRes = renderRobotsTxt("https://threadsviewer.online");
      const robotsTxt = await robotsRes.text();
      expect(robotsTxt).toContain("Clean-param: ref&auth&payment&v&utm_source&utm_medium&utm_campaign /");
      expect(robotsTxt).toContain("Disallow: /admin");
      expect(robotsTxt).toContain("Disallow: /pay");
    });

    it("filters out stranger / suggested feed posts that do not belong to the requested profile", async () => {
      // Simulate profile data where Threads served suggested posts from random users (e.g. dianarosli_)
      const profileData = {
        profile: {
          username: "4a.cev",
          displayName: "4a.cev",
          bio: "",
          avatar: "",
          followers: "",
          verified: false,
        },
        posts: [
          {
            text: "From 176 Netflix episodes to depan mata guehhhh",
            author: "dianarosli_",
            has_image: false,
            has_video: false,
          },
          {
            text: "他是覺得我在開玩笑吧？",
            author: "tp19990525",
            has_image: false,
            has_video: false,
          },
          {
            text: "My own valid post by 4a.cev",
            author: "4a.cev",
            has_image: false,
            has_video: false,
          },
        ],
      };

      const res = renderProfilePage(mockEnv, "4a.cev", profileData as any, null, "ru");
      const html = await res.text();

      // Foreign posts from dianarosli_ and tp19990525 must be discarded
      expect(html).not.toContain("dianarosli_");
      expect(html).not.toContain("tp19990525");
      expect(html).not.toContain("From 176 Netflix episodes");

      // The valid post by 4a.cev must be displayed
      expect(html).toContain("My own valid post by 4a.cev");
    });
  });
});

describe("fallback.js for ad network", () => {
  it("serves a harmless JS stub with JS content-type", async () => {
    const res = renderFallbackScript(new Request("https://threadsviewer.online/fallback.js"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    expect(res.headers.get("cache-control")).toContain("max-age=");
    const body = await res.text();
    expect(body).toBe(FALLBACK_JS);
    expect(() => new Function(body)).not.toThrow();
  });

  it("answers HEAD without a body", async () => {
    const res = renderFallbackScript(new Request("https://threadsviewer.online/fallback.js", { method: "HEAD" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });
});

describe("Load more posts (profile page)", () => {
  const data: any = {
    profile: { username: "testuser", displayName: "Test </script><b>", avatar: "https://cdn/x.jpg" },
    posts: [
      { text: "first post", has_image: false, has_video: false, author: "testuser" },
      { text: "second post", has_image: false, has_video: false, author: "testuser" },
      { text: "third post", has_image: false, has_video: false, author: "testuser" },
    ],
  };

  function inlineScripts(html: string): string[] {
    return Array.from(html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi))
      .map(m => m[1])
      .filter(code => code.trim() && !code.trim().startsWith("{"));
  }

  it("button really requests more posts and appends them, scripts parse", async () => {
    for (const initial of [data, null]) {
      const html = await renderProfilePage(mockEnv, "testuser", initial, null, "ru").text();
      expect(html).toContain("?more=1&have=");
      expect(html).toContain("insertAdjacentHTML('beforeend'");
      expect(html).toContain('id="loadMoreBtn"');
      // раньше у секции было два атрибута style, и второй (display:none) игнорировался
      expect(html).not.toMatch(/id="loadMoreSection" style="[^"]*"\s+style=/);
      expect(html).toContain(`var loadedPostCount = ${initial ? 3 : 0};`);
      for (const code of inlineScripts(html)) {
        expect(() => new Function(code)).not.toThrow();
      }
    }
  });

  it("does not let profile data break out of the script tag", async () => {
    const html = await renderProfilePage(mockEnv, "testuser", data, null, "ru").text();
    const line = html.split("\n").find(l => l.includes("var currentProfile ="))!;
    expect(line).not.toContain("</script>");
    expect(line).toContain("\\u003c/script>");
  });
});

describe("/api/profile ?more=1 endpoint", () => {
  function envWithCache(posts: any[], extra: Record<string, unknown> = {}) {
    const writes: string[] = [];
    const row = { data: JSON.stringify({ profile: { username: "testuser" }, posts, ...extra }), cached_at: new Date().toISOString() };
    const DB: any = {
      prepare(sql: string) {
        const stmt: any = {
          bind: () => stmt,
          first: async () => (/FROM cache/i.test(sql) ? row : null),
          run: async () => { writes.push(sql); return {}; },
          all: async () => ({ results: [] }),
        };
        return stmt;
      },
    };
    return { env: { ...mockEnv, DB } as Env, writes };
  }
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `post ${i}`, author: "testuser", postUrl: `https://www.threads.com/@testuser/post/P${i}` }));

  it("returns cached posts beyond what the client already shows", async () => {
    const worker = (await import("../src/index")).default;
    const { env } = envWithCache(mk(8));
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/profile/testuser?more=1&have=3"), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.posts.length).toBe(8);
    expect(body.posts.slice(3).map((p: any) => p.text)).toEqual(["post 3", "post 4", "post 5", "post 6", "post 7"]);
  });

  it("ignores the old unconfirmed exhaustedAt flag (it was set by mistake in pr63)", async () => {
    const worker = (await import("../src/index")).default;
    const { env: base } = envWithCache(mk(5), { exhaustedAt: 5 });
    const env = { ...base, BROWSER: undefined } as any;
    // BROWSER убран: значит эндпоинт дошёл до запуска скрапера, а не ответил «конец ленты»
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/profile/testuser?more=1&have=5"), env, ctx);
    const body: any = await res.json();
    expect(res.status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.hasMore).not.toBe(false);
  });

  it("reports the end of the feed (confirmed by Threads) without launching the scraper", async () => {
    const worker = (await import("../src/index")).default;
    const { env } = envWithCache(mk(5), { endReachedAt: 5 });
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/profile/testuser?more=1&have=5"), env, ctx);
    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.hasMore).toBe(false);
    expect(body.posts.length).toBe(5);
  });
});
