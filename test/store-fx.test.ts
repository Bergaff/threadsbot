import {it,expect,vi} from "vitest";
import {getRate,parseRate,rubMinor} from "../src/storeFx";
const now=Date.parse("2026-12-21T12:00:00Z");
const xml='<ValCurs Date="21.12.2026"><Valute><Nominal>1</Nominal><CharCode>USD</CharCode><Value>77,0000</Value></Valute><Valute ID="R01239"><CharCode>EUR</CharCode><Nominal>1</Nominal><Value>94,5732</Value></Valute></ValCurs>';
it("rounds the EUR reference once, to kopecks",()=>{
 const rate=parseRate(xml,now)!;
 expect(rate.units).toBe(945732);
 expect(rubMinor("history",rate)).toBe(9457);
 expect(rubMinor("day",rate)).toBe(12200);
 expect(rubMinor("premium",rate)).toBe(28277);
});
it("declines missing, stale and malformed quotes",async()=>{
 for(const raw of [xml.replace("EUR","GBP"),xml.replace("12.2026","10.2026"),xml.replace("94,5732","0,00"),"503"])
   expect(parseRate(raw,now)).toBeNull();
 vi.stubGlobal("fetch",vi.fn(async()=>new Response("Bad gateway",{status:502})));
 try{expect(await getRate(now)).toBeNull()}finally{vi.unstubAllGlobals()}
});
