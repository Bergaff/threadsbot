import {afterEach,describe,expect,it} from "vitest";
// @ts-ignore — Node API для тестов, не для Worker.
import {execFileSync} from "node:child_process";
// @ts-ignore
import {mkdtempSync,rmSync} from "node:fs";
// @ts-ignore
import {tmpdir} from "node:os";
// @ts-ignore
import {join} from "node:path";
import {createWatchLink,inspectWatchLink,claimWatchLink,confirmWatchLink,watchLinkConflict} from "../src/commerceWatchLink";
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function fixture():D1Database {
 const dir=mkdtempSync(join(tmpdir(),"watch-test-"));dirs.push(dir);const path=join(dir,"test.sqlite");
 const init="import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); [c.executescript(open(x).read()) for x in ['migrations/0003_watch_link_intents.sql','migrations/0005_commerce_sessions.sql','migrations/0006_commerce_watch_links.sql']];c.executemany('INSERT INTO commerce_owners VALUES(?,0)',[('owner',),('owner-1',),('owner-2',)]);c.commit();c.close()";
 execFileSync("python3",["-c",init,path]);
 const code=String.raw`
import sys,sqlite3,json
c=sqlite3.connect(sys.argv[1]);c.execute('PRAGMA foreign_keys=ON');c.row_factory=sqlite3.Row
items=json.loads(sys.argv[2]);out=[]
try:
 c.execute('BEGIN')
 for item in items:
  cur=c.execute(item['sql'],item['args']);rows=[dict(x) for x in cur.fetchall()] if cur.description else []
  out.append({'results':rows,'meta':{'changes':max(0,cur.rowcount)}})
 c.commit();print(json.dumps(out))
except: c.rollback();raise
`;
 const execute=(items:unknown[])=>JSON.parse(execFileSync("python3",["-c",code,path,JSON.stringify(items)],{encoding:"utf8"}));
 return {prepare:(sql:string)=>({bind:(...args:unknown[])=>({sql,args,
  first:async()=>execute([{sql,args}])[0].results[0]||null,
  run:async()=>execute([{sql,args}])[0],
 })}),batch:async(statements:unknown[])=>execute(statements)} as unknown as D1Database;
}
describe("одноразовое намерение привязки watch",()=>{
 it("связывает исходную сессию и подтверждённый личный чат только один раз",async()=>{
  const db=fixture(),now=1_000_000;
  const intent=await createWatchLink(db,"owner-1","Author","stable-1",now);
  expect(intent.startParameter).toMatch(/^watch_[A-Za-z0-9_-]{43}$/);expect(intent.startParameter.length).toBeLessThanOrEqual(64);
  expect(intent.expiresAt).toBe(now+600_000);
  expect(await inspectWatchLink(db,intent.startParameter,123,-100,now)).toBeNull();
  expect(await inspectWatchLink(db,intent.startParameter,123,123,now)).toEqual({author:"author"});
  expect(await claimWatchLink(db,intent.startParameter,123,-100,now)).toBeNull();
  const claim=await claimWatchLink(db,intent.startParameter,123,123,now);expect(claim?.author).toBe("author");expect(claim?.code).toMatch(/^\d{6}$/);
  expect(await claimWatchLink(db,intent.startParameter,456,456,now)).toBeNull();
  expect(await inspectWatchLink(db,intent.startParameter,456,456,now)).toBeNull();
  expect(await confirmWatchLink(db,intent.startParameter,"owner-2",claim!.code,now)).toBeNull();
  expect(await confirmWatchLink(db,intent.startParameter,"owner-1",claim!.code,now)).toEqual({telegramUserId:123,author:"author",stableAuthorId:"stable-1"});
  expect(await db.prepare("SELECT telegram_user_id FROM commerce_watch_links WHERE owner_id=?").bind("owner-1").first()).toEqual({telegram_user_id:123});
  expect(await confirmWatchLink(db,intent.startParameter,"owner-1",claim!.code,now)).toBeNull();
  const saved=await db.prepare("SELECT token_hash,code_hash FROM commerce_watch_link_intents LIMIT ?").bind(1).first<{token_hash:string;code_hash:string}>();
  expect(saved?.token_hash).toMatch(/^[0-9a-f]{64}$/);expect(saved?.code_hash).toMatch(/^[0-9a-f]{64}$/);
  expect(saved?.token_hash).not.toBe(intent.startParameter);expect(saved?.code_hash).not.toBe(claim!.code);
 });
 it("истечение и пять неверных кодов блокируют подтверждение",async()=>{
  const db=fixture(),now=2_000_000;
  const expired=await createWatchLink(db,"owner","author",null,now);
  expect(await claimWatchLink(db,expired.startParameter,123,123,now+600_000)).toBeNull();
  const intent=await createWatchLink(db,"owner","author",null,now);
  const claim=await claimWatchLink(db,intent.startParameter,123,123,now);
  const wrong=claim!.code==="000000"?"000001":"000000";
  for(let i=0;i<5;i++)expect(await confirmWatchLink(db,intent.startParameter,"owner",wrong,now)).toBeNull();
  expect(await confirmWatchLink(db,intent.startParameter,"owner",claim!.code,now)).toBeNull();
 });
 it("не перепривязывает существующий Telegram к другой сессии",async()=>{
  const db=fixture(),now=3_000_000;
  const a=await createWatchLink(db,"owner-1","author",null,now),b=await createWatchLink(db,"owner-2","author",null,now);
  const ca=await claimWatchLink(db,a.startParameter,123,123,now),cb=await claimWatchLink(db,b.startParameter,123,123,now);
  expect(await confirmWatchLink(db,a.startParameter,"owner-1",ca!.code,now)).not.toBeNull();
  expect(await watchLinkConflict(db,b.startParameter,"owner-2",cb!.code,now)).toBe(true);
  expect(await watchLinkConflict(db,b.startParameter,"owner-1",cb!.code,now)).toBe(false);
  expect(await watchLinkConflict(db,b.startParameter,"owner-2",cb!.code==="000000"?"000001":"000000",now)).toBe(false);
  expect(await watchLinkConflict(db,b.startParameter,"owner-2",cb!.code,now+600_000)).toBe(false);
  expect(await confirmWatchLink(db,b.startParameter,"owner-2",cb!.code,now)).toBeNull();
  expect(await db.prepare("SELECT telegram_user_id FROM commerce_watch_links WHERE owner_id=?").bind("owner-2").first()).toBeNull();
 });
 it("отвергает недопустимого автора и неверный формат ссылки",async()=>{
  const db=fixture();await expect(createWatchLink(db,"owner","../other",null,1)).rejects.toThrow();
  expect(await claimWatchLink(db,"watch_short",123,123,1)).toBeNull();
 });
});
