import {describe, expect, it, vi} from "vitest";
import {makeRequestMetric, summarizeRequestMetrics, formatRequestSummary, writeRequestMetric, markCommentRepeat} from "../src/experimentMetrics";
import {Database} from "../src/db";
describe("метрики эксперимента",()=>{
  it("не сохраняет URL, текст и идентификаторы, неизвестное качество не называет полным",async()=>{
    const req=new Request("https://site.example/api/comments/alice/1?code=CODE123&r=1",{headers:{"user-agent":"Mozilla/5.0"}});
    const res=Response.json({ok:true,cached:false,comments:[{author:"private-name",text:"private-text"}]});
    const metric=await makeRequestMetric(req,res,Date.now(),"test");
    expect(metric).toMatchObject({c:"comments",quality:"unknown",traffic:"human",posts:1,source:"browser"});
    const raw=JSON.stringify(metric); for (const value of ["alice","CODE123","private-name","private-text"]) expect(raw).not.toContain(value);
    expect(await makeRequestMetric(new Request("https://site.example/other"),res,Date.now(),"test")).toBeNull();
    const writes:any[]=[];
    const env:any={DB:{prepare:(sql:string)=>({bind:(...args:any[])=>({run:async()=>{writes.push({sql,args});}})})}};
    await writeRequestMetric(env,metric); expect(writes).toHaveLength(1);
  });
  it("24ч и 7д одинаковой версии: неизвестное качество отдельно, p50/p95 без данных о содержимом",()=>{
    const now=Date.parse("2026-10-02T12:00:00Z"), ts=new Date(now-1000).toISOString();
    const base={c:"comments" as const,ts,ok:true,success:true,posts:1,source:"browser",traffic:"human",refresh:false};
    const rows=Array.from({length:20},(_,i)=>({...base,ms:(i+1)*100,quality:i===0?"complete":"unknown"}));
    const summary=summarizeRequestMetrics(rows,now);
    expect(summary[0]).toMatchObject({period:"24h",requests:20,full:1,unknown:19,p50:1000,p95:1900});
    expect(formatRequestSummary(summary,"v")).toContain("неизвестно 19");
  });
  it("повторы считаются только внутри одного экземпляра, в событие не попадают данные поста",async()=>{
    const db={}, other={};
    const req=()=>new Request("https://site.example/api/comments/alice/1?code=CODE123");
    const a=req(), b=req(), c=req();
    await markCommentRepeat(a,db,"alice","CODE123",1000);
    await markCommentRepeat(b,db,"alice","CODE123",61000);
    await markCommentRepeat(c,other,"alice","CODE123",61000);
    const res=Response.json({ok:true,cached:true,comments:[]});
    const ma=await makeRequestMetric(a,res,Date.now(),"v"), mb=await makeRequestMetric(b,res,Date.now(),"v"), mc=await makeRequestMetric(c,res,Date.now(),"v");
    expect(ma?.repeatAgeMs).toBeNull();expect(mb?.repeatAgeMs).toBe(60000);expect(mc?.repeatAgeMs).toBeNull();
    expect(JSON.stringify(mb)).not.toContain("alice");expect(JSON.stringify(mb)).not.toContain("CODE123");
  });
  it("запрос БД ограничен текущей версией и одинаковыми границами",async()=>{
    let q="",args:any[]=[];const DB:any={prepare:(sql:string)=>{q=sql;return{bind:(...v:any[])=>{args=v;return{all:async()=>({results:[]})};}};}};
    const now=Date.now(); expect(await new Database({DB,VERSION:"v1"} as any).experimentRequestSummary(now)).toEqual([]);
    expect(q).toContain("experiment_request_v1"); expect(args[2]).toBe("v1");
    expect(Date.parse(args[1])).toBe(now);expect(Date.parse(args[4])).toBe(now-86_400_000);
  });
});
