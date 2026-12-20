import {describe, expect, it} from "vitest";
import {classifyCommentCache, commentCacheBody, commentCacheTtl, commentCacheUsable} from "../src/commentCache";
const env = {} as any;
const comment={author:"a",text:"one"};
describe("экспериментальный кеш комментариев",()=>{
  it("не считает отсутствие r или ошибку достоверным нулём",()=>{
    expect(classifyCommentCache({status:"ok",data:[],expected:0})).toBeNull();
    expect(classifyCommentCache({status:"post_not_found",data:null})).toBeNull();
    expect(classifyCommentCache({status:"service_error",data:null})).toBeNull();
    expect(classifyCommentCache({status:"session_expired",data:null})).toBeNull();
    expect(classifyCommentCache({status:"ok",data:[],expected:0,confirmedZero:true})?.kind).toBe("confirmed_empty");
    expect(classifyCommentCache({status:"ok",data:[],expected:2})?.kind).toBe("expected_empty");
  });
  it("только подтверждённый счётчик с полным набором даёт долгий TTL",()=>{
    expect(classifyCommentCache({status:"ok",data:[comment],expected:1,expectedConfirmed:true})?.kind).toBe("complete");
    expect(classifyCommentCache({status:"ok",data:[comment],expected:1})?.kind).toBe("partial");
    expect(classifyCommentCache({status:"ok",data:[comment],expected:2,expectedConfirmed:true})?.kind).toBe("partial");
    expect(classifyCommentCache({status:"ok",data:[comment],expected:0})?.kind).toBe("partial");
    expect(commentCacheTtl(env,"complete")).toBe(10800);
    expect(commentCacheTtl(env,"confirmed_empty")).toBe(900);
    expect(commentCacheTtl(env,"partial")).toBe(180);
    expect(commentCacheTtl(env,"expected_empty")).toBe(60);
    expect(commentCacheTtl({COMMENTS_TTL_PARTIAL_SECONDS:"0"} as any,"partial")).toBe(0);
    expect(commentCacheTtl({COMMENTS_TTL_PARTIAL_SECONDS:"999999"} as any,"partial")).toBe(180);
  });
  it("использует возраст исходных данных и не возвращает старый полный ответ при росте счётчика",()=>{
    const entry=classifyCommentCache({status:"ok",data:[comment],expected:1,expectedConfirmed:true})!;
    expect(commentCacheUsable(entry,10_799_999,1,env)).toBe(true);
    expect(commentCacheUsable(entry,10_800_000,1,env)).toBe(false);
    expect(commentCacheUsable(entry,-1,1,env)).toBe(false);
    expect(commentCacheUsable(entry,100,2,env)).toBe(false);
    expect(commentCacheBody({...entry,kind:"partial"})).toMatchObject({partial:true,expected:1});
  });
});
