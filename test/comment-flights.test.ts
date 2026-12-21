import { describe, expect, it, vi } from "vitest";
import { CommentFlights, commentFlightKey } from "../src/commentFlights";

describe("объединение комментариев в одном экземпляре", () => {
  const base = {username:"user", code:"CODE123", replies:"5", refresh:false, access:"public", language:"ru"};
  it("объединяет 10 одинаковых вызовов, но не разные посты, права, язык, число и refresh", async () => {
    const flights = new CommentFlights<string>();
    let finish!: (v:string)=>void;
    const fetch = vi.fn(() => new Promise<string>(r => { finish=r; }));
    const key = commentFlightKey(base);
    const calls = Array.from({length:10}, () => flights.run(key, fetch));
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
    for (const change of [{code:"OTHER"}, {access:"admin"}, {access:"premium"}, {language:"en"}, {refresh:true}, {replies:null}, {replies:"0"}]) {
      expect(commentFlightKey({...base,...change})).not.toBe(key);
    }
    const other = vi.fn(async () => "other");
    expect(await flights.run(commentFlightKey({...base, code:"OTHER"}), other)).toBe("other");
    finish("ok");
    expect(await Promise.all(calls)).toEqual(Array(10).fill("ok"));
    expect(await flights.run(key, async () => "new")).toBe("new");
  });
  it("при исключении освобождает запись и не блокирует следующую попытку", async () => {
    const flights = new CommentFlights<string>();
    const fail = vi.fn(async ():Promise<string> => { throw new Error("failed"); });
    const a=flights.run("same",fail), b=flights.run("same",fail);
    expect(await Promise.allSettled([a,b])).toEqual([expect.objectContaining({status:"rejected"}),expect.objectContaining({status:"rejected"})]);
    expect(fail).toHaveBeenCalledTimes(1);
    expect(await flights.run("same",async()=>"ok")).toBe("ok");
  });
});

it("uses independent promises and discards abandoned loads",async()=>{
 vi.useFakeTimers();
 try{
   const flights=new CommentFlights<string>();
   const owner=flights.run("key",()=>new Promise<string>(()=>{}));
   const follower=flights.run("key",async()=>"duplicate");
   expect(follower).not.toBe(owner);
   const result=expect(follower).rejects.toThrow("timed out");
   await vi.advanceTimersByTimeAsync(91000);
   await result;
   expect(await flights.run("key",async()=>"new")).toBe("new");
 }finally{vi.useRealTimers()}
});
