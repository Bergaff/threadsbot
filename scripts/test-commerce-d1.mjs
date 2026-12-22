// Изолированный локальный D1 через Miniflare. Не обращается к удалённым ресурсам.
import {readFile} from "node:fs/promises";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
const source=`
import {createCommerceSession,findCommerceOwner,recoverCommerceSession,confirmRecovery} from './src/commerceSession.ts';
import {createWatchLink,claimWatchLink,confirmWatchLink} from './src/commerceWatchLink.ts';
export default {async fetch(request,env){
  const now=1000000;
  const a=await createCommerceSession(env.DB,now),other=await createCommerceSession(env.DB,now);
  const results=await Promise.all(Array.from({length:8},()=>recoverCommerceSession(env.DB,a.recoveryCode,now+1)));
  const wins=results.filter(Boolean), r=wins[0];
  if(wins.length!==8 || !r || r.ownerId!==a.ownerId || await findCommerceOwner(env.DB,a.sessionToken,now+1)!==a.ownerId || await findCommerceOwner(env.DB,other.sessionToken,now+1)!==other.ownerId) throw new Error('recovery invariant');
  if(!await confirmRecovery(env.DB,r.sessionToken,r.recoveryCode,now+2) || !await confirmRecovery(env.DB,r.sessionToken,r.recoveryCode,now+3) || await recoverCommerceSession(env.DB,a.recoveryCode,now+4)) throw new Error('recovery confirmation');
  const rollback=await createCommerceSession(env.DB,now);
  await env.DB.prepare("CREATE TRIGGER fail_recovery_test BEFORE INSERT ON commerce_recovery_codes WHEN NEW.created_ms=1000100 BEGIN SELECT RAISE(ABORT, 'test failure'); END").run();
  let failed=false; try { await recoverCommerceSession(env.DB,rollback.recoveryCode,now+100); } catch { failed=true; }
  if(!failed || await findCommerceOwner(env.DB,rollback.sessionToken,now+100)!==rollback.ownerId) throw new Error('batch rollback');
  await env.DB.prepare("DROP TRIGGER fail_recovery_test").run();
  if(!(await recoverCommerceSession(env.DB,rollback.recoveryCode,now+101))) throw new Error('recovery after rollback');
  const link=await createWatchLink(env.DB,r.ownerId,'author','author-id',now+2);
  const candidates=await Promise.all(Array.from({length:8},(_,i)=>claimWatchLink(env.DB,link.startParameter,123+i,123+i,now+2)));
  const winner=candidates.findIndex(Boolean),claim=candidates[winner];
  if(candidates.filter(Boolean).length!==1 || !claim || await confirmWatchLink(env.DB,link.startParameter,other.ownerId,claim.code,now+2)!==null) throw new Error('link isolation');
  const confirmed=await confirmWatchLink(env.DB,link.startParameter,r.ownerId,claim.code,now+2);
  if(confirmed?.telegramUserId!==123+winner || await confirmWatchLink(env.DB,link.startParameter,r.ownerId,claim.code,now+2)!==null) throw new Error('link replay');
  return Response.json({ok:true,recoveryWinners:wins.length,linked:!!confirmed});
}};`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),sourcefile:"commerce-d1-test.ts",loader:"ts"},bundle:true,write:false,format:"esm",platform:"browser",target:"es2022",logLevel:"silent"});
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:result.outputFiles[0].text,compatibilityDate:"2026-08-15",d1Databases:["DB"]}));
try {
  const db=await mf.getD1Database("DB");
  for(const file of ["0003_watch_link_intents.sql","0005_commerce_sessions.sql","0006_commerce_watch_links.sql"]){
    const sql=(await readFile(`migrations/${file}`,"utf8")).replace(/^--.*$/gm,"");
    for(const statement of sql.split(";").map(x=>x.trim()).filter(Boolean)) await db.prepare(statement).run();
  }
  const response=await mf.dispatchFetch("http://example.test/");
  assert.equal(response.status,200,await response.clone().text());
  assert.deepEqual(await response.json(),{ok:true,recoveryWinners:8,linked:true});
  console.log("Local D1: recovery, concurrent use, session isolation and one-time linking passed");
} finally {await mf.dispose();}
