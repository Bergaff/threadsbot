import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/config";
import { rollySignature, setRollyCallbackUrl, parseOrderId } from "../src/rollypay";
import { parseAdsAmount, cleanAdsField } from "../src/adsPay";
import { renderRollySection } from "../src/admin";
import { renderHomePage } from "../src/web";

const SECRET = "test_signing_secret_123456";

function makeEnv(extra: Record<string, unknown> = {}) {
  const state = new Map<string, string>();
  const events: Array<{ uid: number; type: string; data: string }> = [];
  const DB: any = {
    prepare(sql: string) {
      let args: any[] = [];
      const stmt: any = {
        bind: (...a: any[]) => { args = a; return stmt; },
        run: async () => {
          if (/INSERT INTO bot_state/.test(sql)) state.set(`${args[0]}|${args[1]}`, String(args[2]));
          if (/INSERT INTO user_events/.test(sql) && args.length >= 3) events.push({ uid: Number(args[0]), type: String(args[1]), data: String(args[2]) });
          return { meta: {} };
        },
        first: async () => {
          if (/FROM bot_state/.test(sql)) { const v = state.get(`${args[0]}|${args[1]}`); return v == null ? null : { value: v }; }
          return null;
        },
        all: async () => ({ results: [] }),
      };
      return stmt;
    },
    async batch(stmts: any[]) { for (const s of stmts) await s.run(); return []; },
  };
  const env = {
    DB, WEBHOOK_SECRET: "test-secret", TELEGRAM_TOKEN: "t", BOT_USERNAME: "threadsreaderbot", BROWSER: undefined,
    ADMIN_IDS: "111", SITE_URL: "https://threadsviewer.online", ...extra,
  } as unknown as Env;
  return { env, events };
}
const ctx: any = { waitUntil() {}, passThroughOnException() {} };

function stubFetch(rolly: (url: string, init: RequestInit) => Response) {
  const tg: Array<{ method: string; body: any }> = [];
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: any = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("api.telegram.org")) {
      tg.push({ method: url.split("/").pop() || "", body: init.body ? JSON.parse(String(init.body)) : null });
      return Response.json({ ok: true, result: { message_id: 1 } });
    }
    calls.push({ url, init });
    return rolly(url, init);
  }));
  return { tg, calls };
}

const post = (body: string) => new Request("https://threadsviewer.online/ads/pay", {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body,
});

afterEach(() => vi.unstubAllGlobals());

describe("pr108: скрытая оплата рекламы /ads/pay", () => {
  it("сумма и поля проверяются", () => {
    expect(parseAdsAmount("5000")).toBe(5000);
    expect(parseAdsAmount("5 000")).toBe(5000);
    expect(parseAdsAmount("99")).toBeNull();
    expect(parseAdsAmount("300001")).toBeNull();
    expect(parseAdsAmount("abc")).toBeNull();
    expect(parseAdsAmount("-500")).toBeNull();
    expect(cleanAdsField("  @shop\n\tтест ", 64)).toBe("@shop тест");
    expect(parseOrderId("ads-5000-x-y")).toEqual({ kind: "ads", rub: 5000 });
  });

  it("страница скрыта: noindex, без кеша, на главной ссылки нет; сумма и назначение из ссылки подставлены", async () => {
    const { env } = makeEnv({ ROLLYPAY_API_KEY: "k" });
    const res = await worker.fetch(new Request("https://threadsviewer.online/ads/pay?amount=5000&for=%D0%91%D0%B0%D0%BD%D0%BD%D0%B5%D1%80%207%20%D0%B4%D0%BD%D0%B5%D0%B9"), env as any, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const html = await res.text();
    expect(html).toContain('method="POST" action="/ads/pay"');
    expect(html).toContain('value="5000"');
    expect(html).toContain('value="Баннер 7 дней"');
    expect(html).toContain("t.me/olekksiy");
    const home = await renderHomePage({ BOT_USERNAME: "threadsreaderbot" } as Env, "ru").text();
    expect(home).not.toContain("/ads/pay");
  });

  it("POST создаёт платёж ads-... и ведёт на pay_url; назначение и контакт уходят в metadata", async () => {
    const { env } = makeEnv({ ROLLYPAY_API_KEY: "k" });
    const { calls } = stubFetch(() => Response.json({ payment_id: "pay_a", pay_url: "https://pay.rollypay.io/pay/tok_a" }));
    const res = await worker.fetch(post("lang=ru&amount=5000&for=Баннер 7 дней&contact=@shop"), env as any, ctx);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://pay.rollypay.io/pay/tok_a");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.amount).toBe("5000.00");
    expect(body.order_id).toMatch(/^ads-5000-/);
    expect(body.description).toBe("Реклама на threadsviewer.online: Баннер 7 дней");
    expect(body.metadata).toMatchObject({ kind: "ads", for: "Баннер 7 дней", contact: "@shop" });
    expect(body.success_redirect_url).toBe("https://threadsviewer.online/ads/pay/thanks?amount=5000&lang=ru");
    expect(body.test).toBeUndefined();
  });

  it("неверная сумма или нет контакта - форма с ошибкой, платёж не создаётся", async () => {
    const { env } = makeEnv({ ROLLYPAY_API_KEY: "k" });
    const { calls } = stubFetch(() => Response.json({}));
    const r1 = await worker.fetch(post("amount=10&contact=@a"), env as any, ctx);
    expect(r1.status).toBe(400);
    expect(await r1.text()).toContain("Укажите сумму от 100");
    const r2 = await worker.fetch(post("amount=1000&contact="), env as any, ctx);
    expect(r2.status).toBe(400);
    expect(await r2.text()).toContain("Укажите контакт");
    expect(calls).toHaveLength(0);
  });

  it("без ключа кассы кнопка оплаты выключена", async () => {
    const { env } = makeEnv();
    const html = await (await worker.fetch(new Request("https://threadsviewer.online/ads/pay?amount=1000"), env as any, ctx)).text();
    expect(html).toContain("Приём карт ещё подключается");
    expect(html).toMatch(/class="pay-submit" disabled/);
  });

  it("вебхук оплаты рекламы: уведомление админу с назначением и контактом", async () => {
    const { env, events } = makeEnv({ ROLLYPAY_SIGNING_SECRET: SECRET });
    const { tg } = stubFetch(() => Response.json({}));
    const raw = JSON.stringify({ event_type: "payment.paid", payment_id: "pay_ad1", order_id: "ads-5000-x-y", status: "paid", amount: "5000.00", currency: "RUB", test: false, metadata: { kind: "ads", for: "Баннер 7 дней", contact: "@shop" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await worker.fetch(new Request("https://threadsviewer.online/api/payment/rollypay", {
      method: "POST", headers: { "content-type": "application/json", "x-timestamp": ts, "x-signature": await rollySignature(SECRET, ts, raw) }, body: raw,
    }), env as any, ctx);
    expect(res.status).toBe(200);
    const msg = tg.find((m) => m.method === "sendMessage");
    expect(msg?.body.text).toContain("оплата рекламы");
    expect(msg?.body.text).toContain("Баннер 7 дней");
    expect(msg?.body.text).toContain("@shop");
    expect(msg?.body.text).toContain("5000 RUB");
    expect(events.some((e) => e.type === "ads_paid")).toBe(true);
    expect(events.some((e) => e.type === "donation")).toBe(false);
  });

  it("адрес вебхуков прописывается в кассе через PUT /api/v1/terminals/{id}", async () => {
    const { env } = makeEnv({ ROLLYPAY_API_KEY: "k", ROLLYPAY_TERMINAL_ID: "term-1" });
    const { calls } = stubFetch(() => Response.json({ ok: true }));
    const r = await setRollyCallbackUrl(env, "https://threadsviewer.online/api/payment/rollypay");
    expect(r.ok).toBe(true);
    expect(calls[0].url).toBe("https://api.rollypay.io/api/v1/terminals/term-1");
    expect(calls[0].init.method).toBe("PUT");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ callback_url: "https://threadsviewer.online/api/payment/rollypay" });
    expect((calls[0].init.headers as any)["X-API-Key"]).toBe("k");
  });

  it("админка: кнопки теста и генератор ссылки; строка «реклама» в таблице", () => {
    const { env } = makeEnv({ ROLLYPAY_API_KEY: "k" });
    const html = renderRollySection(env, [{ ts: "2026-12-04T10:00:00Z", data: JSON.stringify({ p: "pay_1", o: "ads-5000-a-b", s: "paid", a: 5000, c: "RUB", t: 0, k: "ads" }) }]);
    expect(html).toContain("Тестовый платёж: пожертвование 100 ₽");
    expect(html).toContain("Прописать адрес вебхуков в кассе");
    expect(html).toContain("Ссылка на оплату рекламы");
    expect(html).toContain(">реклама<");
  });
});
