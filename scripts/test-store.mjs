import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import assert from "node:assert/strict";
const source = `
import {settle,activate,rights,limitedComments,storeApi,account,snapshot} from './src/store'
import {createCommerceSession,recoverCommerceSession,commerceSessionCookie} from './src/commerceSession'
import {adFree,readExtras,telegramPlan} from './src/storeReading'
import {commerceTermsSnapshot} from './src/commerceCatalog'
import {startTrial,trialPause,trialInfo,audience} from './src/storeTrial'
import {salesSummary,recordStep,deviceFunnel} from './src/storeFunnel'
import {watchBot,runStore} from './src/storeWatch'
import {starUpdate} from './src/storeStars'
import {markStoreAuthorRestricted,clearStoreAuthorRestriction} from './src/storeRestrictions'
import {storeAdmin} from './src/storeAdmin'
export default {async fetch(request,env){
const check=(v,name)=>{if(!v)throw Error(name)}
const db=env.DB,s=(q,...a)=>db.prepare(q).bind(...a)
await db.prepare("DROP TABLE IF EXISTS store_packs").run()
await db.prepare("CREATE TABLE subscriptions(user_id INTEGER PRIMARY KEY,expires_at TEXT)").run()
await db.prepare("CREATE TABLE cache(username TEXT,mode TEXT,page INTEGER,data TEXT NOT NULL,cached_at TEXT NOT NULL,PRIMARY KEY(username,mode,page))").run()
await db.prepare("CREATE TABLE bot_state(scope TEXT NOT NULL,state_key TEXT NOT NULL,value TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(scope,state_key))").run()
const {ownerId:user,sessionToken}=await createCommerceSession(db,Date.now())
const cookie=commerceSessionCookie(sessionToken).split(';')[0]
const req=(code)=>new Request('https://x.test/api/comments/a/1?code='+code,{headers:{cookie}})
const api=async (action,product,author)=>storeApi(new Request('https://x.test/store/api',{method:'POST',headers:{cookie,origin:'https://x.test','Content-Type':'application/json'},body:JSON.stringify({action,product,author})}),env)
const good=()=>Promise.resolve(Response.json({ok:true,comments:['one']}))
check((await api('status')).ok,'status')
await limitedComments(req('empty'),env,async()=>Response.json({ok:true,comments:[]}))
for(const code of ['first','first','second','third','fourth','fifth'])check((await limitedComments(req(code),env,good)).ok,'allowed')
check((await limitedComments(req('sixth'),env,good)).status===402,'quota')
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
 check(!t.authorBound&&t.durationSeconds===259200&&t.extraPosts===150,'Mini terms')
 check((await telegramPlan(db,123))?.product==='history','linked Mini')
 const sample=(prefix,n)=>Array.from({length:n},(_,i)=>({id:prefix+'post'+i}))
 const time=Date.now()
 const read=(a,n)=>readExtras(db,user,a,sample(a,n),time)
 await Promise.all([read('abc',10),read('def',10)])
 check((await read('abc',10)).reading.paid===145,'two tabs and reread')
 check((await read('ghi',70)).reading.paid===75,'shared')
 check((await read('jkl',70)).reading.paid===5,'another author')
 check((await read('mno',10)).count===5,'partial')
 check((await read('mno',10)).count===5,'repeat without spending')
 check((await read('pqr',2)).count===0,'empty')
 check((await readExtras(db,user,'pqr',sample('pqr',2),time+259200000)).reading.free===13,'72h reset')
 check(!(await rights(db,user,'author')).history,'not unlimited')
 check(!(await rights(db,user,'other')).history,'author scope')
 }
 if(p==='day'){
 check((await limitedComments(req('sixth'),env,good)).ok,'paid access')
 await settle(env,{...event,status:'refunded'},false)
 await settle(env,event,false)
 check(!(await rights(db,user,'other')).all,'refund replay')
 }
}
check((await s('SELECT COUNT(*) AS n FROM commerce_entitlements').first()).n===5,'dedup')
check((await s('SELECT uid FROM store_following WHERE uid=123').first()).uid===123,'watch')
check((await s('SELECT COUNT(*) AS n FROM store_exports').first()).n===1,'export')
const download=()=>storeApi(new Request('https://x.test/store/download?id=shop_export&format=csv',{headers:{cookie}}),env)
check((await download()).status===200,'public export')
await markStoreAuthorRestricted(db,'AUTHOR',1000)
check((await download()).status===410,'restricted export blocked despite saved snapshot')
await clearStoreAuthorRestriction(db,'author',999)
check((await download()).status===410,'older public fetch cannot unblock')
await markStoreAuthorRestricted(db,'author',2000)
await markStoreAuthorRestricted(db,'author',1500)
await clearStoreAuthorRestriction(db,'author',1750)
check((await download()).status===410,'older observation cannot overwrite restriction')
await clearStoreAuthorRestriction(db,'author',2001)
check((await download()).status===200,'new public observation restores export')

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
// Exercise the actual upgrade with existing RUB and Stars payments, events and rights.
const config={...env,STORE_ENABLED:'1',STORE_PRODUCTS:'day',ROLLYPAY_API_KEY:'fake',ROLLYPAY_SIGNING_SECRET:'fake',SITE_AUTH_SECRET:'fake'}
const salesPage=async()=>await (await storeAdmin(new Request('https://x.test/admin/store'),config)).text()
const before=await salesPage()
check(before.includes('Все 40 объектов найдены')&&before.includes('Обновить D1 до 0008')&&!before.includes('€1.29'),'RUB dashboard before upgrade')
const requestShop=(token,action,params={})=>storeApi(new Request('https://x.test/store/api',{method:'POST',headers:{cookie:commerceSessionCookie(token).split(';')[0],origin:'https://x.test','Content-Type':'application/json'},body:JSON.stringify({action,lang:'en',...params})}),config)
check(!(await (await requestShop(sessionToken,'status')).json()).web.length,'no English RUB fallback')
const renew=async()=> (await (await requestShop(sessionToken,'renew_recovery')).json()).recovery
const old=await renew(),fresh=await renew()
check(old&&fresh&&old!==fresh&&await recoverCommerceSession(db,old,Date.now()),'old recovery survives lost response')
check((await requestShop(sessionToken,'confirm_recovery',{code:fresh})).ok,'confirm new recovery')
check(!await recoverCommerceSession(db,old,Date.now()),'retire old only after confirmation')
const upgrade=()=>storeAdmin(new Request('https://x.test/admin/store',{method:'POST',headers:{origin:'https://x.test'},body:new URLSearchParams({action:'enable-eur'})}),config)
check((await upgrade()).status===303,'upgrade')
check((await upgrade()).status===303,'repeat upgrade')
const after=await salesPage()
check(after.includes('только Telegram Stars')&&!after.includes('Обновить D1 до 0008'),'EUR dashboard after upgrade')
check(!(await s('PRAGMA foreign_key_check').all()).results.length,'references intact')
check((await s('SELECT COUNT(*) AS n FROM commerce_orders').first()).n===6,'orders retained')
check((await s('SELECT COUNT(*) AS n FROM commerce_payment_charges').first()).n===6,'charges retained')
check((await rights(db,other.ownerId,'a')).all,'Stars retained')
check(await adFree(db,other.ownerId),'Premium removes ads')
const en=await createCommerceSession(db,Date.now())
const buy=async(currency,amountMinor,eurCents,checkout='hosted')=>storeApi(new Request('https://x.test/store/api',{method:'POST',headers:{cookie:commerceSessionCookie(en.sessionToken).split(';')[0],origin:'https://x.test','Content-Type':'application/json'},body:JSON.stringify({action:'buy',product:'day',method:'web',lang:'en',currency,amountMinor,eurCents,checkout})}),config)
check((await buy('RUB','4900')).status===409,'old quote blocked')
check((await buy('EUR','100')).status===409,'incorrect quote blocked')
const quote=await (await requestShop(en.sessionToken,'status')).json()
check(!quote.web.length&&!quote.rubQuotes,'Stars only')
check((await buy('RUB','12900','129')).status===409,'no English card')
const rub=()=>requestShop(en.sessionToken,'buy',{lang:'ru',product:'day',method:'web',currency:'RUB',amountMinor:'4900'})
const checkout=await rub()
check(checkout.ok,'EUR checkout '+await checkout.text())
const euro=await s("SELECT * FROM commerce_orders WHERE owner_id=?",en.ownerId).first()
check(euro.currency==='RUB'&&euro.amount_minor===4900&&!JSON.parse(euro.terms_json).eurCents,'order snapshot')
const resume=token=>requestShop(token,'checkout',{order:euro.id,lang:'ru'})
check((await (await resume(en.sessionToken)).json()).url==='https://pay.test/checkout','resume same checkout')
check((await (await requestShop(en.sessionToken,'payment_status',{order:euro.id,lang:'ru'})).json()).currency==='RUB','owned RUB polling')
check(!(await requestShop(sessionToken,'payment_status',{order:euro.id,lang:'ru'})).ok,'foreign RUB polling')
check(!(await resume(sessionToken)).ok,'foreign checkout')
check((await rub()).status===409,'no duplicate')
const evt={order_id:euro.id,payment_id:'pay-eur',status:'paid',currency:'RUB',amount:'49.00'}
check(!(await settle(config,{...evt,currency:'EUR'},false)).ok,'currency mismatch')
check(!(await settle(config,{...evt,amount:'1.00'},false)).ok,'price mismatch')
check(!(await rights(db,en.ownerId,'a')).all,'invalid payments rejected')
check(!(await settle(config,evt,true)).ok,'sandbox event cannot grant real rights')
check((await s("SELECT status FROM commerce_orders WHERE id=?",euro.id).first()).status==='pending' && !(await rights(db,en.ownerId,'a')).all,'sandbox isolation')
await settle(config,evt,false)
await settle(config,evt,false)
check(!(await resume(en.sessionToken)).ok,'paid order closed')
check((await rights(db,en.ownerId,'a')).all,'access in EUR')
check(!await adFree(db,en.ownerId),'day pass is not Premium')
check((await s("SELECT count(*) n FROM commerce_payment_charges WHERE currency='RUB' AND order_id=?",euro.id).first()).n===1,'one charge')
await settle(config,{...evt,status:'refunded'},false)
await settle(config,evt,false)
check(!(await rights(db,en.ownerId,'a')).all,'EUR refund replay')
const problem=await rub()
check(problem.status===502&&(await problem.json()).error==='payment_failed','friendly error')
const diagnostic=await salesPage()
check(diagnostic.includes('HTTP 400')&&diagnostic.includes('проверьте валюту')&&!diagnostic.includes('private_data'),'private diagnostic')
// Full Stars path from a fresh browser session, using only mocked Telegram transport.
const starEnv={...config,STORE_PRODUCTS:"day,history",TELEGRAM_TOKEN:"test",WEBHOOK_SECRET:"test"}
const starSession=await createCommerceSession(db,Date.now())
const site=async (action,extra={})=>storeApi(new Request('https://x.test/store/api',{method:'POST',headers:{'user-agent':'Mozilla/5.0',cookie:commerceSessionCookie(starSession.sessionToken).split(';')[0],origin:'https://x.test','Content-Type':'application/json'},body:JSON.stringify({action,lang:'en',product:'day',method:'stars',amountMinor:'30',currency:'XTR',...extra})}),starEnv)
await db.prepare("DROP TABLE IF EXISTS store_funnel").run()
for(let i=0;i<2;i++)check((await site('metric',{event:'click'})).ok,'click')
check(!(await site('metric',{event:'paid'})).ok,'no client payment event')
check((await s("SELECT n FROM store_funnel WHERE step='click' AND owner_id=?",starSession.ownerId).first()).n===2,'click count')
const prices=await (await site('status')).json()
check(prices.webCurrency==='XTR'&&prices.stars.day===30&&!prices.web.length,'Stars only')
const direct=await (await site('buy')).json()
check((await site('metric',{event:'offer'})).ok,'device offer')
check(!(await site('metric',{event:'read',order:direct.order})).ok,'cannot mark pending order as read')
check(direct.invoiceUrl?.startsWith("https://t.me/$"),'unlinked direct invoice')
check((await (await site('checkout',{order:direct.order})).json()).invoiceUrl===direct.invoiceUrl,'resume same link')
check(!(await site('buy')).ok,'duplicate invoice blocked')
let approval=false
const gate={answerPreCheckoutQuery:async(id,ok)=>{approval=ok},sendMessage:async()=>{}}
const preDirect={id:'pre-direct',from:{id:789},currency:'XTR',total_amount:30,invoice_payload:direct.order}
await starUpdate(starEnv,{pre_checkout_query:{...preDirect,total_amount:29}},gate)
check(!approval,'wrong amount')
await starUpdate(starEnv,{pre_checkout_query:preDirect},gate)
check(approval&&!(await rights(db,starSession.ownerId,'a')).all,'precheckout reserves only')
await starUpdate(starEnv,{pre_checkout_query:{...preDirect,id:'another',from:{id:333}}},gate)
check(!approval,'forwarded invoice cannot be charged twice')
const chargeDirect={...preDirect,telegram_payment_charge_id:'charge-direct'}
await starUpdate(starEnv,{message:{from:{id:789},successful_payment:chargeDirect}},gate)
await starUpdate(starEnv,{message:{from:{id:789},successful_payment:chargeDirect}},gate)
check((await (await site('payment_status',{order:direct.order})).json()).status==='fulfilled','poll confirmed')
check((await site('metric',{event:'read',order:direct.order})).ok,'confirmed read')
const stripe=(await deviceFunnel(starEnv)).find(r=>r.Способ==='Stars'&&r.Устройство==='ПК')
check(stripe?.Счёт===1&&stripe.Нажали===1&&stripe.Оплатили===1&&stripe.Читают===1&&stripe.Предложение===1,'device funnel '+JSON.stringify(stripe))
check((await telegramPlan(db,789))?.product==='day'&&!await telegramPlan(db,333),'only verified payer has plan')
check(!await s("SELECT 1 FROM commerce_watch_links WHERE owner_id=?",starSession.ownerId).first(),"no implicit account takeover")
await starUpdate(starEnv,{message:{from:{id:789},refunded_payment:chargeDirect}},gate)
check(!await telegramPlan(db,789)&&!(await rights(db,starSession.ownerId,'a')).all,'direct refund')

const {startParameter}=await (await site('link',{author:'author'})).json()
const msg={from:{id:789},chat:{id:789}}
let code=''
const bot={sendMessage:async(uid,text)=>{if(text.includes('<code>'))code=text.split('<code>')[1].split('</code>')[0]},answerCallbackQuery:async()=>{}}
await watchBot(starEnv,{message:{...msg,text:'/start '+startParameter}},bot)
await watchBot(starEnv,{callback_query:{id:'cb',from:msg.from,message:msg,data:'w:'+startParameter}},bot)
check(code.length===6&&(await site('confirm',{code,token:startParameter})).ok,'linked via bot')
// A Telegram account can link to another browser without moving the original owner.
const second=await createCommerceSession(db,Date.now())
const secondLink=await (await requestShop(second.sessionToken,'link',{author:'author',product:'watch'})).json()
await watchBot(starEnv,{message:{...msg,text:'/start '+secondLink.startParameter}},bot)
await watchBot(starEnv,{callback_query:{id:'cb2',from:msg.from,message:msg,data:'w:'+secondLink.startParameter}},bot)
const badCode=code==='000000'?'000001':'000000'
check((await (await requestShop(second.sessionToken,'confirm',{code:badCode,token:secondLink.startParameter})).json()).error==='code','wrong code rejected')
check((await (await requestShop(second.sessionToken,'confirm',{code,token:secondLink.startParameter})).json()).ok,'same Telegram linked in second browser')
check((await s('SELECT count(*) n FROM commerce_watch_links WHERE telegram_user_id=?',789).first()).n===2,'both links preserved')
check(!(await site('buy',{amountMinor:'1'})).ok,'wrong quote rejected')
const invoice=await (await site('buy')).json()
check(invoice.invoiceUrl,'direct invoice '+JSON.stringify(invoice))
check((await (await site('checkout',{order:invoice.order})).json()).invoiceUrl===invoice.invoiceUrl,'resume Stars')
const pre={id:'pre',from:msg.from,invoice_payload:invoice.order,currency:'XTR',total_amount:30}
let accepted=false
await starUpdate(starEnv,{pre_checkout_query:pre},{answerPreCheckoutQuery:async(id,ok)=>{accepted=ok}})
check(accepted&&!(await rights(db,starSession.ownerId,'a')).all,'pre-checkout grants no access')
const activity=await salesPage()
check(activity.includes('Путь к оплате')&&activity.includes('Нажал оплату')&&activity.includes('Stars проверены')&&activity.includes(starSession.ownerId.slice(0,10))&&!activity.includes(starSession.ownerId),'admin funnel')
const payment={...pre,telegram_payment_charge_id:'star-new'}
const paidUpdate={message:{...msg,successful_payment:payment}}
await starUpdate(starEnv,paidUpdate,bot)
await starUpdate(starEnv,paidUpdate,bot)
check((await rights(db,starSession.ownerId,'a')).all,'active stars purchase')
check((await telegramPlan(db,789))?.product==='day','bot sees day pass')
check(!await telegramPlan(db,987),'wrong user')
check((await salesPage()).includes('Конверсия %</th></tr><tr><td>day</td><td>XTR</td><td>en</td><td>1</td><td>1</td><td>100</td>'),'deduplicated conversion')
await starUpdate(starEnv,{message:{...msg,refunded_payment:payment}},bot)
await starUpdate(starEnv,paidUpdate,bot)
check(!(await rights(db,starSession.ownerId,'a')).all,'refunded stars purchase remains revoked')
check(!await telegramPlan(db,789),'bot refund')
const secondSite=async(action,extra={})=>storeApi(new Request('https://x.test/store/api',{method:'POST',headers:{cookie:commerceSessionCookie(second.sessionToken).split(';')[0],origin:'https://x.test','Content-Type':'application/json'},body:JSON.stringify({action,lang:'en',product:'day',method:'stars',amountMinor:'30',currency:'XTR',...extra})}),starEnv)
const secondInvoice=await (await secondSite('buy')).json()
check(secondInvoice.invoiceUrl,'second browser can create its own invoice')
const secondPre={...pre,id:"pre2",invoice_payload:secondInvoice.order}
accepted=false
await starUpdate(starEnv,{pre_checkout_query:secondPre},{answerPreCheckoutQuery:async(id,ok)=>{accepted=ok}})
check(accepted,'second browser invoice precheckout')
const secondPayment={...secondPre,telegram_payment_charge_id:'second-charge'}
await starUpdate(starEnv,{message:{...msg,successful_payment:secondPayment}},bot)
check((await rights(db,second.ownerId,'a')).all&&!(await rights(db,starSession.ownerId,'a')).all,'purchase remains associated with its browser account')
await starUpdate(starEnv,{message:{...msg,refunded_payment:secondPayment}},bot)
check(!(await rights(db,second.ownerId,'a')).all,'second browser refund')

const mini=await (await site('buy',{product:'history',amountMinor:'20',author:'alice'})).json()
check(mini.invoiceUrl,'new Mini Stars invoice')
await starUpdate(starEnv,{pre_checkout_query:{...pre,id:'pre3',total_amount:20,invoice_payload:mini.order}},gate)
check(approval,'Mini precheckout')
const miniPayment={...payment,invoice_payload:mini.order,total_amount:20,telegram_payment_charge_id:'mini-stars'}
await starUpdate(starEnv,{message:{...msg,successful_payment:miniPayment}},bot)
const linkedPlan=await telegramPlan(db,789)
check(linkedPlan?.product==='history'&&Date.parse(linkedPlan.expires_at)>Date.now()+259190000,'Mini active in bot for 72 hours')
const sharedPosts=Array.from({length:20},(_,i)=>({id:'testpost'+i}))
await readExtras(db,linkedPlan.owner_id,'bob',sharedPosts)
const status=await (await site('status')).json()
check(status.reading.paid===145&&status.reading.free===0,'same balance on site')
check(!(await site('buy',{product:'history',amountMinor:'20'})).ok,'duplicate Mini blocked')
await starUpdate(starEnv,{message:{...msg,refunded_payment:miniPayment}},bot)
check(!await telegramPlan(db,789)&&(await readExtras(db,linkedPlan.owner_id)).reading.paid===0,'Mini refund')

await s("INSERT INTO subscriptions VALUES(?,?)",789,new Date(Date.now()+60000).toISOString()).run()
check((await rights(db,starSession.ownerId,'a')).all&&await adFree(db,starSession.ownerId),'linked bot access on site')
check((await (await site('status')).json()).botSubscription,'linked account')
await s("DELETE FROM subscriptions WHERE user_id=789").run()
check(!(await rights(db,starSession.ownerId,'a')).all,'bot expiration')
// A short source window must not erase the previous overlap anchor or hide a gap.
await s("UPDATE store_feeds SET seen=?,due=0 WHERE author='author'",JSON.stringify(['old-anchor'])).run()
await runStore(env,async()=>({exists:true,feedPosts:[{id:'newgap',date:new Date(Date.now()+1000).toISOString(),text:'new'}]}),tg,async()=>({status:'service_error',data:null}))
const gaprow=await s("SELECT seen,gap FROM store_feeds WHERE author='author'").first()
check(gaprow.gap===1&&JSON.parse(gaprow.seen)[0]==='old-anchor','gap retains anchor')
check(!!await s("SELECT id FROM store_messages WHERE author='author' AND code='gap:old-anchor'").first(),'gap warning queued')
await s("UPDATE store_feeds SET due=0 WHERE author='author'").run()
const backfillDate=new Date(Date.now()+1000).toISOString()
await runStore(env,async()=>({exists:true,feedPosts:[{id:'newgap',date:backfillDate,text:'new'}]}),tg,
 async()=>({status:'ok',data:{source:'browser',posts:[{id:'newgap',date:backfillDate,text:'new'},{id:'missed-post',date:backfillDate,text:'missed'},{id:'old-anchor',date:backfillDate,text:'old'}]}}))
check(!!await s("SELECT id FROM store_messages WHERE author='author' AND code='missed-post'").first(),'backfill queues missed posts')
check((await s("SELECT gap FROM store_feeds WHERE author='author'").first()).gap===0,'backfill restores overlap')
// Repeat with a gap again before checking normal source recovery.
await s("UPDATE store_feeds SET seen=?,gap=1 WHERE author='author'",JSON.stringify(['old-anchor'])).run()

await s("UPDATE store_feeds SET due=0 WHERE author='author'").run()
await runStore(env,async()=>({exists:true,feedPosts:[{id:'newgap',date:new Date(Date.now()+1000).toISOString(),text:'new'},{id:'old-anchor',date:new Date(Date.now()-1000).toISOString(),text:'old'}]}),tg)
check((await s("SELECT gap FROM store_feeds WHERE author='author'").first()).gap===0,'gap clears only on overlap')
await s("UPDATE store_feeds SET seen=?,due=0 WHERE author='author'",JSON.stringify(['private-anchor'])).run()
let publicChecks=0
await runStore(env,async()=>++publicChecks===1?({exists:true,feedPosts:[{id:'public-post',date:backfillDate,text:'public'}]}):({exists:false}),tg,
 async()=>({status:'ok',data:{source:'browser',posts:[{id:'secret-post',date:backfillDate,text:'secret'},{id:'private-anchor',date:backfillDate,text:'old'}]}}))
check(!(await s("SELECT id FROM store_messages WHERE code='secret-post'").first()),'no browser-only private backfill')
check(!!await s("SELECT value FROM bot_state WHERE scope='store_author:author' AND state_key='store_author_restricted'").first(),'privacy restriction persisted')

// Independent day orders extend from the latest unrefunded expiry, including across providers.
const dayTerms=commerceTermsSnapshot('day')
const dayOrder=async(id,payment)=>{
 await s("INSERT INTO commerce_orders VALUES(?,?,?,?,?,?,?,?,?,?,?)",id,user,'day',dayTerms.amountMinor,'RUB',dayTerms.policyVersion,JSON.stringify(dayTerms),null,'pending',now,now).run()
 await s("INSERT INTO store_invoices VALUES(?,?,?)",id,payment,'terminal').run()
 const event={order_id:id,payment_id:payment,status:'paid',currency:'RUB',amount:String(dayTerms.amountMinor/100)}
 check((await settle(env,event,false)).ok,'settle '+id)
 return event
}
const aevent=await dayOrder('day_renew_a','daypay_a')
const ae=await s("SELECT expires_at FROM commerce_entitlements WHERE id='day_renew_a'").first()
const denied=await requestShop(sessionToken,'buy',{lang:'ru',product:'day',method:'web'})
check((await denied.json()).error==='already_active','renewal must be explicit')
const bevent=await dayOrder('day_renew_b','daypay_b')
const be=await s("SELECT expires_at FROM commerce_entitlements WHERE id='day_renew_b'").first()
check(Date.parse(be.expires_at)-Date.parse(ae.expires_at)===86400000,'card renewal extends from expiry')
await settle(env,bevent,false)
check((await s("SELECT expires_at FROM commerce_entitlements WHERE id='day_renew_b'").first()).expires_at===be.expires_at,'replay does not extend twice')
await s("INSERT INTO commerce_orders VALUES(?,?,?,?,?,?,?,?,?,?,?)",'xshop_day_renew_star',user,'day',30,'XTR',dayTerms.policyVersion,JSON.stringify(dayTerms),null,'pending',now,now).run()
const starEvent={message:{from:{id:123},successful_payment:{invoice_payload:'xshop_day_renew_star',telegram_payment_charge_id:'renew-star',currency:'XTR',total_amount:30}}}
await starUpdate(env,starEvent,tg);await starUpdate(env,starEvent,tg)
const ce=await s("SELECT expires_at FROM commerce_entitlements WHERE id='xshop_day_renew_star'").first()
check(Date.parse(ce.expires_at)-Date.parse(be.expires_at)===86400000,'Stars extends from card expiry')
await settle(env,{...bevent,status:'refunded'},false)
check((await s("SELECT revoked_at FROM commerce_entitlements WHERE id='day_renew_b'").first()).revoked_at,'refunded order revoked')
check(!(await s("SELECT revoked_at FROM commerce_entitlements WHERE id='xshop_day_renew_star'").first()).revoked_at,'other renewal remains')
// Renewal and refund independence across products and providers.
const ruser=await createCommerceSession(db,Date.now())
await s("INSERT INTO commerce_watch_links VALUES(?,?,?)",ruser.ownerId,998,Date.now()).run()
const makeOrder=async(p,id,author=null,currency='RUB')=>{
 const terms=commerceTermsSnapshot(p),amount=currency==='XTR'?90:terms.amountMinor
 await s("INSERT INTO commerce_orders VALUES(?,?,?,?,?,?,?,?,?,?,?)",id,ruser.ownerId,p,amount,currency,terms.policyVersion,JSON.stringify({...terms,lang:'ru'}),author,'pending',now,now).run()
 if(currency==='XTR'){
   const msg={message:{from:{id:998},successful_payment:{invoice_payload:id,telegram_payment_charge_id:'charge-'+id,currency:'XTR',total_amount:amount}}}
   await starUpdate(env,msg,tg)
   return {star:msg.message.successful_payment}
 }
 await s("INSERT INTO store_invoices VALUES(?,?,?)",id,'pay-'+id,'terminal').run()
 const event={order_id:id,payment_id:'pay-'+id,status:'paid',currency:'RUB',amount:String(amount/100)}
 await settle(env,event,false)
 return {event}
}
const expiry=async id=>(await s("SELECT expires_at FROM commerce_entitlements WHERE id=?",id).first()).expires_at
const mini1=await makeOrder('history','mini_renew_1'),mini2=await makeOrder('history','mini_renew_2')
check(Date.parse(await expiry('mini_renew_2'))-Date.parse(await expiry('mini_renew_1'))===259200000,'Mini extends 72h')
check((await readExtras(db,ruser.ownerId)).reading.paid===300,'Mini grants both independent packs')
await settle(env,{...mini2.event,status:'refunded'},false)
check((await readExtras(db,ruser.ownerId)).reading.paid===150,'Mini refund revokes only one pack')
const premium1=await makeOrder('premium','premium_renew_1')
const renewPosts=snapshot('prem_author',[{id:'prem-post',text:'ok'}])
check(await (await import('./src/store')).addSlot(db,ruser.ownerId,'prem_author','premium_renew_1','ru',renewPosts),'premium slot')
await s("UPDATE store_subs SET paused=1,since=? WHERE owner=? AND author='prem_author'",1234,ruser.ownerId).run()
const premium2=await makeOrder('premium','xshop_premium_renew_2',null,'XTR')
check(Date.parse(await expiry('xshop_premium_renew_2'))-Date.parse(await expiry('premium_renew_1'))===2592000000,'premium Stars extends card')
let sub=await s("SELECT entitlement,paused,since FROM store_subs WHERE owner=? AND author='prem_author'",ruser.ownerId).first()
check(sub.entitlement==='xshop_premium_renew_2'&&sub.paused===1&&sub.since===1234,'premium renewal preserves slot state')
for(let i=0;i<4;i++){
 const a='prem_extra_'+i
 check(await (await import('./src/store')).addSlot(db,ruser.ownerId,a,'premium_renew_1','ru',snapshot(a,[{id:'post'+i,text:'ok'}])),'stale premium reference uses newest right')
}
check(!(await (await import('./src/store')).addSlot(db,ruser.ownerId,'prem_extra_5','premium_renew_1','ru',snapshot('prem_extra_5',[{id:'post5',text:'ok'}]))),'premium total limited to five across renewal')
check((await s("SELECT count(*) n FROM store_subs WHERE owner=? AND entitlement='xshop_premium_renew_2'",ruser.ownerId).first()).n===5,'all slots bound to latest entitlement')

await starUpdate(env,{message:{from:{id:998},refunded_payment:premium2.star}},tg)
sub=await s("SELECT entitlement,paused,since FROM store_subs WHERE owner=? AND author='prem_author'",ruser.ownerId).first()
check(sub.entitlement==='premium_renew_1'&&sub.paused===1&&sub.since===1234,'premium refund restores prior right')
const watch1=await makeOrder('watch','watch_renew_1','watchauthor')
const watchPosts=snapshot('watchauthor',[{id:'watch-post',text:'ok'}])
await activate(db,'watch_renew_1',watchPosts)
await s("UPDATE store_subs SET paused=1,since=? WHERE owner=? AND author='watchauthor'",2345,ruser.ownerId).run()
const watch2=await makeOrder('watch','watch_renew_2','watchauthor')
await activate(db,'watch_renew_2',watchPosts)
check(Date.parse(await expiry('watch_renew_2'))-Date.parse(await expiry('watch_renew_1'))===2592000000,'watch extends 30 days')
sub=await s("SELECT entitlement,paused,since FROM store_subs WHERE owner=? AND author='watchauthor'",ruser.ownerId).first()
check(sub.entitlement==='watch_renew_2'&&sub.paused===1&&sub.since===2345,'watch renewal preserves state')
await settle(env,{...watch2.event,status:'refunded'},false)
sub=await s("SELECT entitlement,paused,since FROM store_subs WHERE owner=? AND author='watchauthor'",ruser.ownerId).first()
check(sub.entitlement==='watch_renew_1'&&sub.paused===1&&sub.since===2345,'watch refund restores prior right')
for (const [p,uid,amount] of [['history',901,20],['premium',902,90],['watch',903,60]]) {
 const owner=await createCommerceSession(db,Date.now()),t=commerceTermsSnapshot(p),id='route_initial_'+p,author=p==='watch'?'routeauthor':null
 await s("INSERT INTO commerce_watch_links VALUES(?,?,?)",owner.ownerId,uid,Date.now()).run()
 await s("INSERT INTO commerce_orders VALUES(?,?,?,?,?,?,?,?,?,?,?)",id,owner.ownerId,p,t.amountMinor,'RUB',t.policyVersion,JSON.stringify({...t,lang:'ru'}),author,'pending',now,now).run()
 await s("INSERT INTO store_invoices VALUES(?,?,?)",id,'pay-'+id,'terminal').run()
 await settle(env,{order_id:id,payment_id:'pay-'+id,status:'paid',currency:'RUB',amount:String(t.amountMinor/100)},false)
 if(author){
  await activate(db,id,snapshot(author,[{id:'routepost',text:'test'}]))
  await s("INSERT OR REPLACE INTO cache VALUES(?,?,?,?,?)",author,'web_profile',0,JSON.stringify({profile:{username:author},posts:[{id:'routepost',text:'test',author}]}),new Date().toISOString()).run()
 }
 const buyRenew=renew=>storeApi(new Request('https://x.test/store/api',{method:'POST',headers:{cookie:commerceSessionCookie(owner.sessionToken).split(';')[0],origin:'https://x.test','Content-Type':'application/json'},body:JSON.stringify({action:'buy',product:p,author:author||'',method:'stars',currency:'XTR',amountMinor:String(amount),lang:'ru',...(renew?{renew:'1'}:{})})}),{...starEnv,STORE_PRODUCTS:'history,premium,watch'})
 check((await (await buyRenew(false)).json()).error==='already_active','explicit renewal required '+p)
 check((await buyRenew(true)).ok,'renewal checkout '+p)
}





await db.prepare("DROP TABLE IF EXISTS store_trials").run()
const t1=await createCommerceSession(db,Date.now()),t2=await createCommerceSession(db,Date.now())
for(const o of [t1,t2])await s("INSERT INTO commerce_watch_links VALUES(?,?,?)",o.ownerId,49494,Date.now()).run()
const t0=Date.now()-60000
check(await startTrial(db,t1.ownerId,"trialauthor","en",["anchor1"],t0),"trial starts")
check(!await startTrial(db,t2.ownerId,"other","en",["anchor2"],t0),"no repeat from another browser")
check(Date.parse((await trialInfo(db,t2.ownerId)).expires_at)===t0+72*3600000,"72h")
check(!await s("SELECT 1 FROM commerce_orders WHERE owner_id=?",t1.ownerId).first(),"no trial order")
const audienceCount=async()=>!!await s("SELECT 1 FROM "+audience+" WHERE uid=49494").first()
check(await audienceCount(),"trial participates")
await s("UPDATE store_feeds SET due=? WHERE author='trialauthor'",t0).run()
const delivered=[]
await runStore(env,async name=>name==='trialauthor'?{exists:true,feedPosts:[{id:'fresh123',date:new Date().toISOString(),text:'new post'},{id:'anchor1'}]}:null,
 {sendMessage:async(uid,text)=>{if(uid===49494)delivered.push(text);return {message_id:7}}},async()=>null)
check(delivered.some(x=>x.includes('new post'))&&delivered.some(x=>x.includes('Free alerts')),'trial notification')
await trialPause(db,49494,'trialauthor',true)
check(!await audienceCount(),"trial paused")
await trialPause(db,49494,'trialauthor',false)
check(await audienceCount(),"trial resumed")
await s("UPDATE store_trials SET expires_at=? WHERE uid=49494",new Date(t0).toISOString()).run()
check(!await audienceCount()&&!await startTrial(db,t1.ownerId,"other","en",["anchor2"],Date.now()),"trial expired once")
await recordStep(db,t1.ownerId,"watch","-","trial","en","US")
check((await salesSummary(env)).includes("Пробных запусков 1 / 1"),"trial in summary")
check((await salesSummary({...env,STATS_EXCLUDE_IDS:"49494"})).includes("Пробных запусков 0 / 0"),"exclude test user")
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
  loader: { ".sql": "text" },
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
});
let checkoutId;
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: result.outputFiles[0].text,
    compatibilityDate: "2026-08-15",
    d1Databases: ["DB"],
    outboundService: async request => {
      if(request.url==="https://www.cbr.ru/scripts/XML_daily.asp"){
        const date=new Date().toISOString().slice(0,10).split("-").reverse().join(".");
        return new Response('<ValCurs Date="'+date+'"><Valute ID="R01239"><Nominal>1</Nominal><CharCode>EUR</CharCode><Value>100,0000</Value></Valute></ValCurs>');
      }
      if (request.method==="GET") {
        assert.match(request.url,/payments[/]pay-eur$/);
        assert.equal(request.headers.get("X-API-Key"),"fake");
        return Response.json({payment_id:"pay-eur",order_id:checkoutId,amount:"49.00",payment_currency:"RUB",status:"created",pay_url:"https://pay.test/checkout"});
      }
      const body = await request.json();
      if (request.url==="https://api.telegram.org/bottest/createInvoiceLink") {
        assert.equal(body.chat_id,undefined);
        assert.equal(body.provider_token,"");
        assert.equal(body.currency,"XTR");
        assert.ok([20,30,60,90].includes(body.prices[0].amount));
        assert.match(body.payload,/^xshop_/);
        return Response.json({ok:true,result:"https://t.me/$"+body.payload});
      }
      if(checkoutId)return Response.json({error:"currency intl_card private_data"},{status:400});
      checkoutId=body.order_id;
      assert.equal(body.amount,"49.00");
      assert.equal(body.payment_currency,"RUB");
      assert.equal(Object.hasOwn(body,"payment_method"),false);
      assert.equal(new URL(body.success_redirect_url).searchParams.get("lang"),"ru");
      return Response.json({payment_id:"pay-eur",pay_url:"https://pay.test/checkout"});
    },
    bindings: { ROLLYPAY_TERMINAL_ID: "terminal" },
  }),
);
try {
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("migrations"))
    .filter((f) => f.endsWith(".sql") && !f.startsWith("0001") && !f.startsWith("0008"))
    .sort()) {
    const sql = (await readFile("migrations/" + file, "utf8")).replace(
      /^--.*$/gm,
      "",
    );
    for (const statement of sql
      .split(/;\s*(?=CREATE|DROP|ALTER|INSERT|$)/i)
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
