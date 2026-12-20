import { describe, expect, it } from "vitest";
import { waitForCommentTarget } from "../src/commentWait";
describe("ожидание готовности комментариев",()=>{
  it("завершает ожидание при достижении подтверждённой цели",async()=>{
    let now=0, count=0;
    await waitForCommentTarget(2500,()=>({count,expected:3}),30,async ms=>{now+=ms;count++;},()=>now);
    expect(now).toBe(750);
  });
  it("не прекращает ожидание раньше при неизвестном, нулевом или недостигнутом числе",async()=>{
    for(const expected of [null,0,8]) {
      let now=0;
      await waitForCommentTarget(2500,()=>({count:1,expected}),30,async ms=>{now+=ms;},()=>now);
      expect(now).toBe(2500);
    }
  });
});
