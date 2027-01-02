import {it,expect} from "vitest";
import {DatabaseSync} from "node:sqlite";
import {behaviorAdmin,behaviorSummary,collectBehavior} from "../src/behavior";
import {behaviorClient} from "../src/behaviorClient";
import type {Env} from "../src/config";

function fixture(){
 const sql=new DatabaseSync(":memory:");
 const env={DB:{prepare(q:string){
   let params:any[]=[];
   return {bind(...values:any[]){params=values;return this},
     async first(){return sql.prepare(q).get(...params)},
     async run(){return sql.prepare(q).run(...params)},
     async all(){return {results:sql.prepare(q).all(...params)}}};
 }}} as unknown as Env;
 const base={visitor:crypto.randomUUID(),page:crypto.randomUUID(),author:"secret_author",seq:1,
   seconds:30,depth:5,posts:15,state:"http",source:"google",lang:"en",events:[[5,"subscribe"],[20,"pay"]]};
 async function send(changes={},headers={}){
   const body=JSON.stringify({...base,...changes});
   return collectBehavior(new Request("https://example.com/api/behavior",{method:"POST",body,
     headers:{"user-agent":"Mozilla/5.0","content-length":String(body.length),origin:"https://example.com",...headers}}),env);
 }
 const report=async()=> (await behaviorAdmin(new Request("https://example.com/admin/behavior"),env)).text();
 return {sql,env,send,report,base};
}
it("rejects foreign, private and unrecognised event data and deduplicates delayed batches",async()=>{
 const {sql,env,send,report,base}=fixture();
 await report();
 await send({events:[[1,"secret"]]});
 await send({},{"sec-gpc":"1"});
 await send({},{origin:"https://foreign.com"});
 expect(await behaviorSummary(env.DB)).toBe("");
 await send({seq:2,depth:15});await send();await send({visitor:crypto.randomUUID(),seq:3});
 const rows=sql.prepare("SELECT * FROM behavior_pages").all();
 expect(rows).toHaveLength(1);
 expect(rows[0].depth).toBe(15);
 for(const raw of [base.visitor,base.author,base.page])expect(JSON.stringify(rows)).not.toContain(raw);
 expect(await behaviorSummary(env.DB)).toContain("15+ · 1");
 expect(await report()).toContain("5с Подписаться");
});
it("counts confirmed orders once across checkout attempts and removes test purchases",async()=>{
 const {sql,send,report}=fixture();
 await send();await send({page:crypto.randomUUID()});
 sql.exec(`UPDATE behavior_pages SET owner='customer';
 CREATE TABLE commerce_orders(id,owner_id,status);
 CREATE TABLE commerce_payment_charges(order_id,confirmed_at);
 CREATE TABLE commerce_watch_links(owner_id,telegram_user_id);
 CREATE TABLE commerce_payment_events(order_id,provider,event_type);
 CREATE TABLE store_funnel(owner_id,step);
 INSERT INTO commerce_orders VALUES(1,'customer','fulfilled');`);
 const segment='<td>google</td><td>1</td><td>1</td><td>1</td><td>';
 expect(await report()).toContain(segment+"0</td>");
 sql.exec("INSERT INTO commerce_payment_charges VALUES(1,datetime('now'))");
 expect(await report()).toContain(segment+"1</td>");
 sql.exec("INSERT INTO store_funnel VALUES('customer','test_owner')");
 expect(await report()).toContain(segment+"0</td>");
});
it("batches events, ignores hidden time and avoids duplicate pagehide delivery",()=>{
 const listeners:Record<string,()=>void>={},sent:any[]=[],win:any={};
 let time=0;
 const doc={hidden:false,referrer:"",documentElement:{lang:"ru"},getElementById:()=>({}),
 querySelectorAll:()=>[],querySelector:()=>null,addEventListener:(k:string,f:()=>void)=>listeners[k]=f};
 const run=new Function("window","navigator","document","performance","addEventListener","setInterval","setTimeout","location",behaviorClient);
 run(win,{sendBeacon:(_:string,s:string)=>{sent.push(JSON.parse(s));return true}},doc,{now:()=>time},doc.addEventListener,()=>{},()=>{},{pathname:"/@test",search:""});
 win.tvBehavior("thread");time=5000;doc.hidden=true;listeners.visibilitychange();listeners.pagehide();
 expect(sent).toHaveLength(1);expect(sent[0].events).toEqual([[0,"thread"],[5,"leave"]]);
 time=100000;doc.hidden=false;listeners.visibilitychange();time+=2000;listeners.pagehide();
 expect(sent[1].seconds).toBe(7);
});
it("embeds valid analytics on both public pages and keeps store data out of session replay",async()=>{
 const {renderHomePage,renderProfilePage}=await import("../src/web");
 const {metrikaTag}=await import("../src/metrika");
 const {env}=fixture();
 for(const res of [renderHomePage(env,"ru"),renderProfilePage(env,"zuck",null,null,"en")]){
   const html=await res.text();
   const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].filter(m=>m[1].includes("/api/behavior"));
   expect(scripts).toHaveLength(1);
   expect(()=>new Function(scripts[0][1])).not.toThrow();
 }
 expect(metrikaTag("123456")).toContain("webvisor:false");
});

it("measures manual outcomes per page, counts people once and excludes open tabs from savings",async()=>{
 const {env,send}=fixture();
 const {manualStats,economyText}=await import("../src/economyReport");
 const page=async(keys:string[],state:string,posts=0,depth=0)=>send({
   page:crypto.randomUUID(),events:keys.map((k,i)=>[i,k]),state,posts,depth});
 await page(["manual","load","browser","away"],"browser",10,2);
 await page(["manual","load","http"],"http",5);
 await page(["manual","load","budget","away"],"budget");
 await page(["manual","away"],"manual");
 await page(["manual"],"manual");
 await page(["budget"],"budget");
 const m=await manualStats(env.DB,0);
 expect(m).toMatchObject({prompts:5,people:1,clicks:3,clickers:1,loaded:2,seen:1,readers:1,exits:2,skipped:1,afterClick:1,blocked:1});
 expect(economyText(m,[{purpose:"profile",launches:10,seconds:120}])).toContain("0,2 мин");
});

it("separates stale refreshes, unsuccessful manual outcomes and hidden tabs",async()=>{
 const {env,send}=fixture();
 const {manualStats,economyText}=await import("../src/economyReport");
 await send({events:[[1,"background_manual"]],state:"cache"});
 for(const state of ["network","empty","private","loading","busy","missing","throttled","error"]){
   await send({page:crypto.randomUUID(),state,posts:0,depth:0,events:[[1,"manual"],[2,"load"],[3,state],[4,"away"]]});
 }
 const stats=await manualStats(env.DB,0);
 expect(stats).toMatchObject({background:1,prompts:8,clicks:8,abandoned:1,afterClick:8,failed:1,network:1,empty:1,restricted:1,busy:1,missing:1,throttled:1});
 expect(economyText(stats)).toContain("браузер занят 1");
});
