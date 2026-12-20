import {describe, expect, it} from "vitest";
import {COMMERCE_CATALOG, COMMERCE_POLICY, commerceExtensionEnd, commerceReadingAccess, commerceSaleAvailable, commerceTermsSnapshot, type CommerceEntitlement, type CommerceProduct} from "../src/commerceCatalog";
import {PLANS} from "../src/plans";

const now=Date.parse("2026-12-20T23:50:00Z");
const right=(product:CommerceProduct, authorId?:string, extra:Partial<CommerceEntitlement>={}):CommerceEntitlement=>({product,authorId,startsAt:new Date(now).toISOString(),expiresAt:new Date(now+86_400_000).toISOString(),...extra});
describe("новый каталог изолирован от действующих продаж",()=>{
  it("содержит точные цены в копейках и экспериментальные условия",()=>{
    expect(Object.values(COMMERCE_CATALOG).map(x=>x.amountMinor)).toEqual([2900,4900,5900,9900,14900]);
    expect(COMMERCE_POLICY).toMatchObject({freePosts:20,freeCommentBranches:3,commentWindowSeconds:86400,watchPollSeconds:21600});
    expect(COMMERCE_CATALOG.premium).toMatchObject({durationSeconds:2592000,watchSlots:5,exportCount:5,autoRenew:false});
    expect(COMMERCE_CATALOG.day).toMatchObject({durationSeconds:86400,exportCount:0,watchSlots:0,commentsUnlimited:true});
    expect(PLANS.map(p=>p.rub)).toEqual([39,129,299,890]);
  });
  it("все способы продажи отключены и снимки независимы",()=>{
    for (const p of Object.keys(COMMERCE_CATALOG) as CommerceProduct[]) for (const channel of ["web","telegram"] as const) expect(commerceSaleAvailable(p,channel)).toBe(false);
    const copy=commerceTermsSnapshot("watch");expect(copy).not.toBe(COMMERCE_CATALOG.watch);
    expect(Object.isFrozen(COMMERCE_CATALOG.watch)).toBe(true);
    expect(COMMERCE_CATALOG.watch.amountMinor).toBe(9900);
  });
  it("выбирает лучшее из действующих прав с проверкой автора и UTC",()=>{
    expect(commerceReadingAccess([right("history","a")],"b",now)).toEqual({maxPosts:20,commentsUnlimited:false});
    expect(commerceReadingAccess([right("history","a")],"a",now)).toEqual({maxPosts:100,commentsUnlimited:false});
    expect(commerceReadingAccess([right("day")],"b",now)).toEqual({maxPosts:100,commentsUnlimited:true});
    expect(commerceReadingAccess([right("export","a"),right("watch","a")],"a",now)).toEqual({maxPosts:20,commentsUnlimited:false});
    expect(commerceReadingAccess([right("premium")],"a",now+86_400_000)).toEqual({maxPosts:20,commentsUnlimited:false});
    expect(commerceReadingAccess([right("day",undefined,{revoked:true})],"a",now)).toEqual({maxPosts:20,commentsUnlimited:false});
  });
  it("продлевает от большей даты и отвергает некорректные сроки",()=>{
    expect(commerceExtensionEnd(now,now+3_600_000,86400)).toBe(now+90_000_000);
    expect(commerceExtensionEnd(now,now-1,86400)).toBe(now+86_400_000);
    expect(()=>commerceExtensionEnd(now,NaN,86400)).toThrow();
    expect(()=>commerceExtensionEnd(now,null,0)).toThrow();
  });
});
