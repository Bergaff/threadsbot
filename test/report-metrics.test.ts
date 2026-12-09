import { describe, expect, it, vi } from "vitest";
import { Database } from "../src/db";
import { formatPaymentSummary } from "../src/bot";

describe("operational report metrics", () => {
  it("counts pageview, pagination and reads actual latency event", async () => {
    const queries: string[] = [];
    const binds: unknown[][] = [];
    const db: any = { prepare(sql: string) { queries.push(sql); return { bind(...args: unknown[]) { binds.push(args); return { first: async () => ({ a: 1000, mn: 500, mx: 2000, c: 2 }) }; } }; },
      batch: async (items: unknown[]) => items.map((_, i) => ({ results: [{ c: i === 8 ? 100 : i === 9 ? 20 : i === 10 ? 30 : i === 14 ? 4 : 0 }] })) };
    const d = new Database({ DB: db } as any);
    const stats = await d.analytics();
    expect(stats.webViews).toBe(100); expect(stats.webMore).toBe(4); expect(stats.webHumanRequests).toBe(154);
    expect(queries.some(x => x.includes("event_type='web_pv'"))).toBe(true);
    expect((await d.webLatencyStats()).avg24h).toBe(1);
    expect(binds.some(x => x[0] === "web_ms")).toBe(true);
  });
  it("keeps currency separate, excludes test and refunded RollyPay and doesn't double count its subscription log", async () => {
    const now = new Date().toISOString();
    const records = [
      {status:'paid',test:false,currency:'RUB',amount:100,updated_at:now},
      {status:'paid',test:false,currency:'EUR',amount:5,updated_at:now},
      {status:'paid',test:true,currency:'RUB',amount:900,updated_at:now},
      {status:'refunded',test:false,currency:'RUB',amount:500,updated_at:now},
      {status:'paid',test:false,currency:'RUB',amount:100,updated_at:'2020-01-01T00:00:00.000Z'},
    ];
    const db: any = { prepare(sql: string) { const all = async () => ({results: sql.includes('payments_log') ? [{method:'stars',total:50},{method:'crypto',total:1.49},{method:'kassa',total:129}] : sql.includes('user_events') ? [{event_data:'stars:30'},{event_data:'crypto:0.5'},{event_data:'card:500'}] : records.map(x => ({value:JSON.stringify(x)}))}); return { bind: () => ({all}), all }; } };
    const p = await new Database({ DB: db } as any).paymentSummary24h();
    expect(p).toEqual({stars:80,usdt:1.99,kassaRub:129,rollyRub:100,rollyEur:5,otherRolly:0});
    expect(formatPaymentSummary(p)).toContain('80 Stars | 1.99 USDT | RuKassa: 129.00 ₽ | RollyPay: 100.00 ₽ / 5.00 €');
    expect(formatPaymentSummary(null)).toContain('недоступны');
  });
});
