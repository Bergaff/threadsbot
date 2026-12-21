import { describe, it, expect, vi } from "vitest";
import { storePanel } from "../src/storeUi";
import { storeApi, products, snapshot } from "../src/store";
import { starUpdate } from "../src/storeStars";
import type { Env } from "../src/config";
// @ts-ignore Node runner only
import { execFileSync } from "node:child_process";

describe("opt-in storefront", () => {
  it("keeps all new sales off by default and rejects unknown prices", () => {
    expect(products({} as Env)).toEqual([]);
    expect(
      products({
        STORE_ENABLED: "1",
        SITE_AUTH_SECRET: "test", TELEGRAM_TOKEN:"test", WEBHOOK_SECRET:"test",
        STORE_PRODUCTS: "day,watch",
        STORE_STARS: '{"day":20,"watch":-1,"premium":1}',
      } as Env),
    ).toEqual(["day"]);
  });
  it("renders parsable RU and EN scripts", () => {
    for (const lang of ["ru", "en"]) {
      const html = storePanel("author", lang);
      const script = html.split("<script>")[1].split("</script>")[0];
      expect(() => new Function(script)).not.toThrow();
      expect(html).toContain("threadsreaderbot");
      expect(html).toContain("30 additional posts per author");
      expect(html).toContain("30 дополнительных постов каждого автора");
    }
  });
  it("checks origin before creating a session", async () => {
    const req = new Request("https://site.test/store/api", {
      method: "POST",
      headers: {
        origin: "https://other.test",
        "Content-Type": "application/json",
      },
      body: '{"action":"init"}',
    });
    expect((await storeApi(req, {} as Env)).status).toBe(403);
  });
  it("normalizes snapshots, rejects other authors, duplicates and missing codes", () => {
    const posts = snapshot("one", [
      { id: "abc123", author: "one" },
      { id: "abc123" },
      { id: "other", author: "two" },
      {},
    ] as any);
    expect(posts.map((p) => p.postId)).toEqual(["abc123"]);
  });
  it("declines wrong Stars amount and leaves old payloads alone", async () => {
    const answerPreCheckoutQuery = vi.fn();
    const env = {
      DB: {
        prepare: () => ({
          bind: () => ({
            first: async () => ({ telegram_user_id: 12, amount_minor: 99 }),
          }),
        }),
      },
    } as any;
    const q = {
      id: "checkout",
      from: { id: 12 },
      currency: "XTR",
      total_amount: 1,
      invoice_payload: "xshop_a",
    };
    expect(
      await starUpdate(env, { update_id: 1, pre_checkout_query: q }, {
        answerPreCheckoutQuery,
      } as any),
    ).toBe(true);
    expect(answerPreCheckoutQuery).toHaveBeenCalledWith("checkout", false);
    expect(
      await starUpdate(
        env,
        {
          update_id: 2,
          pre_checkout_query: { ...q, invoice_payload: "don_x" },
        },
        { answerPreCheckoutQuery } as any,
      ),
    ).toBe(false);
  });
  it("exercises paid rights, refunds and quotas on D1", () => {
    expect(
      execFileSync("node", ["scripts/test-store.mjs"], {
        timeout: 45000,
        encoding: "utf8",
      }),
    ).toContain("Store D1 passed");
  }, 50000);
});

import { profileFetchTarget } from "../src/commerceCatalog";
import { privateProfileNotice } from "../src/threads";

describe("profile pagination and access", () => {
  it("can reach the first paid post from the reported @mosseri cache sizes", () => {
    for (const n of [15, 21, 22, 30]) {
      expect(profileFetchTarget(n, n, true, 20, 100)).toBe(31);
    }
    expect(profileFetchTarget(22, 22, false, 20, 100)).toBe(42);
    expect(profileFetchTarget(90, 90, false, 20, 100)).toBe(100);
  });
  it("recognizes private pages without mistaking quoted notices for restrictions", () => {
    const body = "23 followers Follow Message This profile is private. © 2026 Threads";
    expect(privateProfileNotice(body, false)).toBe(true);
    expect(privateProfileNotice("Этот профиль закрыт.", false)).toBe(true);
    expect(privateProfileNotice(body, true)).toBe(false);
    expect(privateProfileNotice("This profile is privateer", false)).toBe(false);
  });
});
