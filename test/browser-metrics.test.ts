import { describe, expect, it } from "vitest";
import { Database } from "../src/db";
import { formatBrowserBreakdown } from "../src/browserMetrics";

describe("распределение Browser Run", () => {
  it("агрегирует за 24 часа по назначению завершённой сессии", async () => {
    let sql = "", params: any[] = [];
    const before = Date.now();
    const db = {prepare(query: string) { sql=query; return {bind(...args: any[]) {params=args; return { all: async () => ({results:[{purpose:"comments",seconds:120,launches:3},{purpose:"profile",seconds:60,launches:2}]}) };}};}};
    const result = await new Database({DB:db} as any).browserBreakdown24h();
    expect(sql).toContain("event_type='browser_purpose'");
    expect(Date.parse(params[0])).toBeGreaterThanOrEqual(before - 86_400_000);
    expect(result).toEqual([{purpose:"comments",seconds:120,launches:3},{purpose:"profile",seconds:60,launches:2}]);
    expect(formatBrowserBreakdown(result)).toContain("Комментарии сайта и старые данные бота: 2.0 мин (3 сесс.)");
    expect(formatBrowserBreakdown(result)).toContain("Профили сайта: 1.0 мин (2 сесс.)");
  });
  it("не представляет старые данные или ошибки как нулевые затраты", () => {
    expect(formatBrowserBreakdown([])).toContain("начнёт накапливаться");
    expect(formatBrowserBreakdown(null)).toContain("недоступны");
  });
  it("окна жизненного цикла используют общую верхнюю границу и одну версию", async () => {
    let sql="", params:any[]=[];
    const db = { prepare(query:string) { sql=query; return {bind(...args:any[]) {params=args;return {all:async()=>({results:[]})};}};}};
    const start=Date.now();
    expect(await new Database({DB:db,VERSION:"v123"} as any).browserLifecycle()).toEqual([]);
    expect(sql).toContain("event_type='browser_lifecycle_v1'");
    expect(params[2]).toBe("v123");
    expect(Date.parse(params[1])).toBeGreaterThanOrEqual(start);
    expect(Date.parse(params[4])).toBe(Date.parse(params[1])-86_400_000);
    expect(Date.parse(params[3])).toBe(Date.parse(params[1])-7*86_400_000);
  });
});
