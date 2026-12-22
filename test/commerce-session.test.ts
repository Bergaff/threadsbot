import {afterEach,describe,expect,it} from "vitest";
// @ts-ignore — Node API используется только в тестах, типы Workers его не включают.
import {execFileSync} from "node:child_process";
// @ts-ignore
import {mkdtempSync,rmSync} from "node:fs";
// @ts-ignore
import {tmpdir} from "node:os";
// @ts-ignore
import {join} from "node:path";
import {commerceSessionCookie,createCommerceSession,findCommerceOwner,recoverCommerceSession,confirmRecovery,COMMERCE_SESSION_SECONDS} from "../src/commerceSession";
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function fixture():D1Database {
 const dir=mkdtempSync(join(tmpdir(),"commerce-session-"));dirs.push(dir);const path=join(dir,"test.sqlite");
 execFileSync("python3",["-c","import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript(open('migrations/0005_commerce_sessions.sql').read());c.close()",path]);
 const py=String.raw`
import sys,sqlite3,json
c=sqlite3.connect(sys.argv[1]);c.execute('PRAGMA foreign_keys=ON');c.row_factory=sqlite3.Row
items=json.loads(sys.argv[2]);out=[]
try:
 c.execute('BEGIN')
 for item in items:
  cur=c.execute(item['sql'],item['args']);rows=[dict(x) for x in cur.fetchall()] if cur.description else []
  out.append({'results':rows,'meta':{'changes':cur.rowcount if cur.rowcount>=0 else 0}})
 c.commit();print(json.dumps(out))
except: c.rollback();raise
`;
 const execute=(items:unknown[])=>JSON.parse(execFileSync("python3",["-c",py,path,JSON.stringify(items)],{encoding:"utf8"}));
 const db={prepare:(sql:string)=>({bind:(...args:unknown[])=>({sql,args,first:async()=>execute([{sql,args}])[0].results[0]||null})}),
  batch:async(statements:unknown[])=>execute(statements)};
 return db as unknown as D1Database;
}
describe("модель гостевой сессии и подтверждаемого восстановления",()=>{
 it("создаёт изолированных владельцев, хранит только хеши и проверяет срок",async()=>{
  const db=fixture(),now=1_000_000,a=await createCommerceSession(db,now),b=await createCommerceSession(db,now);
  expect(a.ownerId).not.toBe(b.ownerId);expect(a.sessionToken).not.toBe(a.recoveryCode);
  expect(await findCommerceOwner(db,a.sessionToken,now)).toBe(a.ownerId);
  expect(await findCommerceOwner(db,b.sessionToken,now)).toBe(b.ownerId);
  expect(await findCommerceOwner(db,a.sessionToken,a.expiresAt)).toBeNull();
  expect(await findCommerceOwner(db,"bad",now)).toBeNull();
  const stored=await db.prepare("SELECT token_hash FROM commerce_sessions WHERE owner_id=?").bind(a.ownerId).first<{token_hash:string}>();
  const recovery=await db.prepare("SELECT code_hash FROM commerce_recovery_codes WHERE owner_id=?").bind(a.ownerId).first<{code_hash:string}>();
  expect(stored?.token_hash).toMatch(/^[0-9a-f]{64}$/);expect(stored?.token_hash).not.toBe(a.sessionToken);
  expect(recovery?.code_hash).toMatch(/^[0-9a-f]{64}$/);expect(recovery?.code_hash).not.toBe(a.recoveryCode);
 });
 it("потерянный ответ не уничтожает старый код или сессию, подтверждение безопасно повторить",async()=>{
  const db=fixture(),now=2_000_000,old=await createCommerceSession(db,now),other=await createCommerceSession(db,now);
  const lost=await recoverCommerceSession(db,old.recoveryCode,now+1);
  const restored=await recoverCommerceSession(db,old.recoveryCode,now+2);
  expect(lost?.ownerId).toBe(old.ownerId);expect(restored?.ownerId).toBe(old.ownerId);
  expect(await findCommerceOwner(db,old.sessionToken,now+2)).toBe(old.ownerId);
  expect(await confirmRecovery(db,other.sessionToken,restored!.recoveryCode,now+3)).toBe(false);
  expect(await confirmRecovery(db,restored!.sessionToken,restored!.recoveryCode,now+3)).toBe(true);
  expect(await confirmRecovery(db,restored!.sessionToken,restored!.recoveryCode,now+4)).toBe(true);
  expect(await findCommerceOwner(db,old.sessionToken,now+4)).toBeNull();
  expect(await findCommerceOwner(db,other.sessionToken,now+4)).toBe(other.ownerId);
  expect(await recoverCommerceSession(db,old.recoveryCode,now+5)).toBeNull();
  expect((await recoverCommerceSession(db,restored!.recoveryCode,now+5))?.ownerId).toBe(old.ownerId);
 });
 it("cookie защищена флагами и не допускает инъекций",()=>{
  const token="a".repeat(43);
  expect(commerceSessionCookie(token)).toBe(`__Host-commerce=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${COMMERCE_SESSION_SECONDS}`);
  expect(()=>commerceSessionCookie(token+"; Domain=evil")).toThrow();
  expect(()=>commerceSessionCookie(token,-1)).toThrow();
 });
});
