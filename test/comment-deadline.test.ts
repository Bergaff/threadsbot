import { describe, expect, it, vi } from "vitest";
import { beforeCommentDeadline, commentDeadlineMs, CommentDeadlineError } from "../src/commentDeadline";
describe("бюджет сбора комментариев",()=>{
  it("выключен по умолчанию; значения вне диапазона не меняют старый путь",()=>{
    expect(commentDeadlineMs()).toBe(0);expect(commentDeadlineMs("0")).toBe(0);
    expect(commentDeadlineMs("121")).toBe(0);expect(commentDeadlineMs("foo")).toBe(0);
    expect(commentDeadlineMs("30")).toBe(30_000);
  });
  it("по таймауту отменяет и освобождает поздно полученный ресурс",async()=>{
    let resolve!: (x:string)=>void; const work=new Promise<string>(r=>{resolve=r;});
    const abort=vi.fn(),close=vi.fn();
    const pending=beforeCommentDeadline(work,Date.now()+20,abort,close);
    await expect(pending).rejects.toBeInstanceOf(CommentDeadlineError);
    expect(abort).toHaveBeenCalledTimes(1);resolve("browser");await Promise.resolve();await Promise.resolve();
    expect(close).toHaveBeenCalledWith("browser");
  });
  it("не освобождает успешно полученный ресурс раньше владельца",async()=>{
    const close=vi.fn();expect(await beforeCommentDeadline(Promise.resolve("ok"),Date.now()+1000,undefined,close)).toBe("ok");expect(close).not.toHaveBeenCalled();
  });
});
