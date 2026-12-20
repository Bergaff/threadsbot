import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import assert from "node:assert/strict";
const source = `
import {settle,activate,rights,limitedComments,storeApi,account,snapshot} from './src/store'
import {createCommerceSession,commerceSessionCookie} from './src/commerceSession'
import {commerceTermsSnapshot} from './src/commerceCatalog'
import {runStore} from './src/storeWatch'
import {starUpdate} from './src/storeStars'
import {storeAdmin} from './src/storeAdmin'
export default {async fetch(request,env){
const check=(v,name)=>{if(!v)throw Error(name)}
const db=env.DB,s=(q,...a)=>db.prepare(q).bind(...a)
const {ownerId:user,sessionToken}=await createCommerceSession(db,Date.now())
const cookie=commerceSessionCookie(sessionToken).split(';')[0]
const req=(code)=>new Request('https://x.test/api/comments/a/1?code='+code,{headers:{cookie}})
const api=async (action,product,author)=>storeApi(new Request('https://x.test/store/api',{method:'POST',headers:{cookie,origin:'https://x.test','Content-Type':'application/json'},body:JSON.stringify({action,product,author})}),env)
const good=()=>Promise.resolve(Response.json({ok:true,comments:['one']}))
check((await api('status')).ok,'status')
await limitedComments(req('empty'),env,async()=>Response.json({ok:true,comments:[]}))
for(const code of ['first','first','second','third'])check((await limitedComments(req(code),env,good)).ok,'allowed')
check((await limitedComments(req('fourth'),env,good)).status===402,'quota')
await s("INSERT INTO commerce_watch_links VALUES(?,?,?)",user,123,Date.now()).run()
const now=new Date().toISOString()
const posts=snapshot("author",[{id:"first",text:"first"}])
for(const p of ['history','day','export','watch','premium']){
 const t=commerceTermsSnapshot(p),id='shop_'+p
 await s("INSERT INTO commerce_orders VALUES(?,?,?,?,?,?,?,?,?,?,?)",id,user,p,t.amountMinor,'RUB',t.policyVersion,JSON.stringify({...t,lang:'ru'}),t.authorBound?'author':null,'pending',now,now).run()
 await s("INSERT INTO store_invoices VALUES(?,?,?)",id,p,'terminal').run()
 const event={order_id:id,payment_id:p,status:'paid',currency:'RUB',amount:String(t.amountMinor/100)}
 check(!(await settle(env,{...event,amount:'1'},false)).ok,'wrong amount')
 check(!(await settle(env,event,true)).ok,'sandbox')
 await Promise.all([settle(env,event,false),settle(env,event,false)])
 if(p==='watch'||p==='export')await activate(db,id,posts)
 check((await s("SELECT status FROM commerce_orders WHERE id=?",id).first()).status==='fulfilled','fulfill '+p)
 if(p==='history'){
 check((await rights(db,user,'author')).history,'history')
 check(!(await rights(db,user,'other')).history,'author scope')
 }
 if(p==='day'){
 check((await limitedComments(req('fourth'),env,good)).ok,'paid access')
 await settle(env,{...event,status:'refunded'},false)
 await settle(env,event,false)
 check(!(await rights(db,user,'other')).all,'refund replay')
 }
}
check((await s('SELECT COUNT(*) AS n FROM commerce_entitlements').first()).n===5,'dedup')
check((await s('SELECT uid FROM store_following WHERE uid=123').first()).uid===123,'watch')
check((await s('SELECT COUNT(*) AS n FROM store_exports').first()).n===1,'export')
check((await api('status')).ok,'history')
const other=await createCommerceSession(db,Date.now())
await s("INSERT INTO commerce_watch_links VALUES(?,?,?)",other.ownerId,456,Date.now()).run()
const t=commerceTermsSnapshot('premium'),oid='xshop_second'
await s("INSERT INTO commerce_orders VALUES(?,?,?,?,?,?,?,?,?,?,?)",oid,other.ownerId,'premium',70,'XTR',t.policyVersion,JSON.stringify(t),null,'pending',now,now).run()
const paid={message:{from:{id:456},successful_payment:{invoice_payload:oid,telegram_payment_charge_id:'unique',currency:'XTR',total_amount:70}}}
const recipients=[]
const tg={sendMessage:async(uid,text)=>{recipients.push(uid);return {message_id:1}}}
await starUpdate(env,paid,tg)
await starUpdate(env,paid,tg)
check(recipients.length===1 && (await rights(db,other.ownerId,'any')).all,'Stars')
recipients.length=0
await s("INSERT INTO store_subs VALUES(?,?,?,0,?,?)",other.ownerId,"author",oid,Date.now()-10000,"en").run()
await s("UPDATE store_feeds SET due=0").run()
let requests=0
const future=new Date(Date.now()+2000).toISOString()
const load=async()=>{requests++;return {exists:true,feedPosts:[{id:'first',date:future,text:'pinned'},{id:'second',date:future,text:'2'},{id:'third',date:future,text:'3'}]}}
await runStore(env,load,tg)
check(requests===1&&recipients.length===5,'activation plus two posts two chats one poll '+requests+'/'+recipients.length)
await s("UPDATE store_feeds SET due=0").run()
await runStore(env,load,tg)
check(recipients.length===5,'no replay')
check((await storeAdmin(new Request('https://x.test/admin/store'),env)).ok,'admin')
check((await api('pause','watch','author')).ok,'pause')
check(!await s('SELECT uid FROM store_following WHERE uid=123').first(),'paused')
check((await api('resume','watch','author')).ok,'resume')
return Response.json({ok:true})
}}
`;
const result = await build({
  stdin: { contents: source, resolveDir: process.cwd(), loader: "ts" },
  plugins: [
    {
      name: "mock-playwright",
      setup(b) {
        b.onResolve({ filter: /^@cloudflare\/playwright$/ }, () => ({
          path: "mock",
          namespace: "test",
        }));
        b.onLoad({ filter: /.*/, namespace: "test" }, () => ({
          contents:
            "export const launch=()=>{throw Error('No browser in test')};",
        }));
      },
    },
  ],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
});
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: result.outputFiles[0].text,
    compatibilityDate: "2026-08-15",
    d1Databases: ["DB"],
    bindings: { ROLLYPAY_TERMINAL_ID: "terminal" },
  }),
);
try {
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("migrations"))
    .filter((f) => f.endsWith(".sql") && !f.startsWith("0001"))
    .sort()) {
    const sql = (await readFile("migrations/" + file, "utf8")).replace(
      /^--.*$/gm,
      "",
    );
    for (const statement of sql
      .split(/;\s*(?=CREATE|$)/i)
      .map((x) => x.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  }
  const res = await mf.dispatchFetch("http://example.test/");
  assert.equal(res.status, 200, (await res.clone().text()).slice(0, 600));
  assert.equal((await res.json()).ok, true);
  console.log("Store D1 passed");
} finally {
  await mf.dispose();
}
