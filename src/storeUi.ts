import { checkoutClient, checkoutStyle } from "./checkoutClient";
import { storePt } from "./storePt";
import { COMMERCE_POLICY, COMMERCE_CATALOG as catalog } from "./commerceCatalog";
// All dynamic data in this panel is inserted as text, never HTML.
export function storePanel(author: string, lang: string, limited=true, alreadyPremium=false) {
  const names =
    lang === "ru"
      ? {
          history: "Мини · +150 постов любых авторов · 72 ч",
          day: "Все профили и комментарии · 24 ч",
          watch: "Следить в Telegram · 30 дней",
          export: "Выгрузка публикаций",
          premium: "Premium · 30 дней без рекламы · уведомления о 5 авторах",
        }
      : {
          history: "Mini · 150 extra posts across profiles · 72h",
          day: "All profiles and comments · 24h",
          watch: "Telegram alerts · 30 days",
          export: "Post export",
          premium: "Premium · 30 days without ads · alerts for 5 authors",
        };
  return `<div id="store-toolbar" style="display:flex;flex-wrap:wrap;gap:8px;margin:12px 0">
<div id="watch-invite" style="flex:1 0 100%;border:1px solid currentColor;border-radius:12px;padding:14px;box-sizing:border-box;text-align:left">
<strong>${lang==="ru"?"Следить за публикациями":"Follow new posts"}</strong>
<p style="margin:6px 0 12px;line-height:1.45">${lang==="ru"?"Получайте новые посты в Telegram. Для новых подписчиков первые 3 дня бесплатно, без автопродления.":"Get new posts in Telegram. New subscribers can try 3 days free. No automatic renewal."}</p>
<button class="btn-sharp btn-sharp-primary" onclick="shopOpen('watch')">${lang==="ru"?"Следить в Telegram":"Telegram alerts"}</button></div>
<button class="btn-sharp" onclick="shopOpen('prices')">${lang === "ru" ? "Тарифы" : "Pricing"}</button>

<button class="btn-sharp" onclick="shopOpen('account')">${lang === "ru" ? "Мои покупки" : "My purchases"}</button></div>
${checkoutStyle}
<aside id="checkout-dock" hidden aria-label="Payment"><strong></strong><button data-dismiss aria-label="Close">×</button><button data-resume></button><button data-verify></button></aside>
<dialog id="store-panel" style="margin:auto;width:min(420px,90vw);border:1px solid #8886;border-radius:20px;padding:20px;color:CanvasText;background:Canvas;max-height:85vh;overflow:auto;overflow-wrap:anywhere">
<button style="float:right;cursor:pointer" onclick="this.parentNode.close()" aria-label="Close">✕</button><h3>Threads Viewer</h3><div id="store-body"></div></dialog>
<script>
(function(){
const author=${JSON.stringify(author).replaceAll("<", "\\u003c")},lang=${JSON.stringify(lang)},names=${JSON.stringify(names)},terms=${JSON.stringify(catalog)}
const pt=lang==='en'&&/^pt/i.test(navigator.language||'')
const translations=${lang==="en"?JSON.stringify(storePt):'{}'}
const local=b=>pt&&Object.hasOwn(translations,b)?translations[b]:b
const tr=(a,b)=>lang==='ru'?a:local(b)
if(pt){
 for(const p of Object.keys(names))names[p]=local(names[p])
 document.querySelectorAll('#store-toolbar button,#watch-invite strong,#watch-invite p').forEach(el=>{el.textContent=local(el.textContent)})
}
const modal=document.getElementById('store-panel'),body=document.getElementById('store-body')
const premiumCount=v=>v.plans.some(p=>p.product==="premium")
const when=v=>new Date(v).toLocaleString(pt?'pt-BR':lang)
function money(n,c){return c==='EUR'?'€'+(n/100).toFixed(2):c==='XTR'?n+' Stars':n/100+tr(' ₽',' RUB')}
function line(txt){const e=document.createElement('p');e.textContent=local(txt);body.appendChild(e);return e}
class ShopNotice extends Error {}
function showError(err){
 body.querySelector('[role="alert"]')?.remove()
 const notice=line(err instanceof ShopNotice ? err.message : tr('Ой, что-то пошло не так. Проверьте «Мои покупки» или попробуйте позже.','Oops, something went wrong. Check My purchases or try again later.'))
 notice.setAttribute('role','alert')
 notice.scrollIntoView?.({block:'nearest'})

}
function button(txt,fn){
 const b=document.createElement('button');b.className='btn-sharp';b.style.cssText='display:block;width:100%;margin:8px 0;white-space:normal;height:auto;padding:10px'
 b.textContent=local(txt);b.onclick=async()=>{b.disabled=true;body.querySelector('[role="alert"]')?.remove();try{await fn()}catch(err){showError(err)}finally{if(!b.dataset.cooling)b.disabled=false}};body.appendChild(b);return b
}
function track(product,currency,event){
 if(product&&currency)call('metric',{product,currency,event}).catch(()=>{})
}
async function call(action,data={}){
 const r=await fetch('/store/api',{method:'POST',keepalive:action==='metric',headers:{'Content-Type':'application/json'},body:JSON.stringify({author,lang,action,...data})})
 const v=await r.json()
 if(!v.ok&&['payment_failed','rate_unavailable'].includes(v.error)&&data.method==='web'){
   const alt=Array.from(body.querySelectorAll('button')).find(b=>b.dataset.stars===data.product)
   if(alt)throw new ShopNotice(tr('Оплата картой временно недоступна. Выберите Telegram Stars или попробуйте позже.','RollyPay is unavailable. Choose Telegram Stars or try again later.'))
 }
 if(!v.ok&&action==='checkout'&&['expired_invoice','check_status'].includes(v.error))return {closed:v.error}
 if(!v.ok&&v.error==='pending'&&action==='buy')return {pending:true}
 if(!v.ok)throw new ShopNotice(({invoice:tr('Не удалось создать счёт Telegram. Попробуйте ещё раз.','Could not create a Telegram invoice. Please try again.'),trial_used:tr('Пробный период уже использован или есть подписка.','Trial already used or subscription active.'),trial_unavailable:tr('Пробный период сейчас недоступен.','Trials are currently unavailable.'),rate_limited:tr('Слишком много попыток. Попробуйте через 10 минут.','Too many attempts. Please try again in 10 minutes.'),rate_unavailable:'Exchange rate unavailable. Reopen pricing or try later.',price_changed:tr('Цена изменилась. Откройте тарифы заново.','Price changed. Reopen pricing to confirm.'),payment_failed:tr('Не удалось создать счёт. Попробуйте позже.','Could not create the payment. Please try again later.'),short:tr('Пока нет подтверждённых постов сверх ${COMMERCE_POLICY.freePosts}','No confirmed posts beyond ${COMMERCE_POLICY.freePosts}'),refresh_profile:tr('Обновите профиль и повторите','Refresh the profile first'),code:tr('Неверный код, ссылка истекла или открыта другая сессия. Получите новую ссылку и используйте последний код из бота.','Incorrect code, expired link, or a different browser session. Get a new link and use the latest code from the bot.'),pending:tr('Откройте «Мои покупки», чтобы продолжить оплату.','Open My purchases to resume payment.'),check_status:tr('Обновите список покупок.','Refresh your purchases.'),missing_url:tr('Не удалось открыть счёт. Повторите позже или напишите в поддержку /paysupport.','Unable to open checkout. Retry later or contact /paysupport.'),limit:tr('Лимит исчерпан','Limit reached'),already_active:tr('Уже оплачено','Already active')})[v.error]||tr('Действие недоступно. Проверьте покупки.','Unavailable. Check your purchases.'))
 return v
}
let initializing,pendingRecovery
window.shopInit=()=>initializing||(initializing=call('init').then(v=>{if(v.recovery)pendingRecovery=v.recovery}).catch(e=>{initializing=null;throw e}))
let countdown,stopPayment,qrLoading
function qrGenerator(){
 if(window.threadsInvoiceQR)return Promise.resolve(window.threadsInvoiceQR)
 if(!qrLoading)qrLoading=new Promise((resolve,reject)=>{
   const script=document.createElement('script')
   script.src='/assets/invoice-qr-v1.js'
   script.onload=()=>window.threadsInvoiceQR?resolve(window.threadsInvoiceQR):reject()
   script.onerror=()=>reject()
   document.head.appendChild(script)
 }).catch(err=>{qrLoading=null;throw err})
 return qrLoading
}
function onPhone(){
 return navigator.userAgentData?.mobile===true || /Android.*Mobile|iPhone|iPod|Windows Phone/i.test(navigator.userAgent) ||
   (navigator.maxTouchPoints>0 && window.matchMedia?.('(max-width: 760px)').matches)
}
const alreadyPremium=${alreadyPremium}
${checkoutClient}
function stopTimer(){if(stopPayment)stopPayment();clearInterval(countdown);countdown=undefined}
modal.addEventListener('close',()=>{stopTimer();if(!modal.open)body.replaceChildren()})
window.shopOpen=async function(mode,retry,selected){
 if(mode!=='account')globalThis.tvBehavior?.('shop')
 stopTimer()
 dock.hidden=true;clearInterval(dockTimer);modal.scrollTop=0
 if(!modal.open)modal.showModal()
 const quick=onPhone()&&['history','comments','premium','watch'].includes(mode)
 modal.querySelector('h3').textContent=mode==='watch'?tr('Следить за @','Follow @')+author:mode==='history'?tr('Продолжить чтение','Keep reading'):'Threads Viewer'
 body.replaceChildren();line(tr('Загрузка…','Loading…'))
 try{
 await window.shopInit()
 function showCode(code,next){
   pendingRecovery=code
   body.replaceChildren()
   line(tr('Сохраните код в надёжном месте. Никому его не отправляйте. После подтверждения предыдущие коды и сессии перестанут действовать.','Keep this code safe and never share it. After confirmation, previous codes and sessions stop working.'))
   line(code).style.userSelect='all'
   button(tr('Я сохранил код','I saved the code'),async()=>{await call('confirm_recovery',{code});pendingRecovery=null;await shopOpen(next||'account')})
 }
 if(pendingRecovery && mode==='account'){showCode(pendingRecovery,mode);return}
 const v={web:[],stars:{},...await call('status')}
 if(mode!=='account')call('metric',{event:'open'}).catch(()=>{})
 const trialActive=v.trial&&Date.parse(v.trial.expires_at)>Date.now()
 if(!v.trialEnabled||v.trial||v.botSubscription||v.plans.some(x=>x.product==='watch'||x.product==='premium'))document.getElementById('watch-invite').querySelector('p').textContent=tr('Уведомления о новых постах в Telegram','Get new posts in Telegram')
 body.replaceChildren()
 const key='watch:'+author
 if(v.botSubscription)line(tr('Подписка Telegram действует и на сайте до ','Telegram subscription active on the website until ')+when(v.botSubscription.expires_at))
 if(!quick&&!v.linked&&(mode==='account'||lang==='ru'&&['prices','watch'].includes(mode)))button(tr('Связать с Telegram','Connect Telegram'),()=>connect('Telegram'))

 if(mode==='comments'){
   line(tr('Сегодня вы открыли 5 бесплатных веток. Их можно читать повторно.','You opened 5 free threads today. You can still read them again.'))
   const timer=line('')
   const reset=Number(retry||v.resetAt)
   function tick(){
     const left=Math.max(0,Math.ceil((reset-Date.now())/1000))
     if(!left){
       stopTimer()
       timer.textContent=tr('Лимит обновился. Откройте комментарии ещё раз.','Your limit has reset. Reopen the comments.')
       return
     }
     const clock=[Math.floor(left/3600),Math.floor(left/60)%60,left%60].map(n=>String(n).padStart(2,'0')).join(':')
     timer.textContent=tr('Ещё 5 веток через ','5 more threads in ')+clock
   }
   if(reset){countdown=setInterval(tick,1000);tick()}
 }
 if(mode==='history'&&!quick){
   line(tr('Хотите читать дальше?','Want to keep reading?')).style.fontWeight='700'
   line(tr('Дополнительные посты закончились. Уже открытые можно перечитывать до конца срока.','You’ve used your extra posts. You can reread them until the period ends.'))
 }
 if(${limited}&&mode==='prices')line(tr('Бесплатно доступны 30 последних постов каждого автора, ещё 15 на все профили каждые 72 часа и 5 веток комментариев в день.','Read the 30 latest posts per author, 15 extra posts across profiles every 72 hours and 5 comment threads a day for free.'))
 const planName=o=>o.product==='history'&&o.author_id?tr('История автора · 24 ч','Author history · 24h'):names[o.product]
 if(!quick&&v.reading&&['history','prices','account'].includes(mode)){
   const r=v.reading
   line(tr('Бесплатных дополнительных постов осталось: ','Free extra posts left: ')+r.free+(r.reset?tr(' · обновление ',' · resets ')+when(r.reset):''))
   if(r.expires)line(tr('Мини · осталось ','Mini · remaining ')+r.paid+tr(' · до ',' · until ')+when(r.expires))
 }
 const premium=v.plans.some(p=>p.product==='premium')
 if(mode==='prices'&&premium)line(tr('Premium активен. Подробности в «Моих покупках».','Premium is active. See My purchases for details.'))
 function pay(r,p,label,currency){
 stopTimer()
 if(r.invoiceUrl&&!r.invoiceUrl.startsWith('https://t.me/'))throw new ShopNotice(tr('Счёт недоступен','Invoice unavailable'))
 storeAttempt(r,p,label,currency,mode)
 if(!modal.open){drawDock();return}
 if(r.invoiceUrl){
   if(currency!=='XTR'||!r.invoiceUrl.startsWith('https://t.me/'))throw new ShopNotice(tr('Счёт недоступен','Invoice unavailable'))
   if(!modal.open)return
   body.replaceChildren()
   modal.scrollTop=0
   const mobile=onPhone()
   const expires=Number(r.expires)
   const deadline=Date.now()+expires-Number(r.serverNow||Date.now())
   const section=document.createElement('section')
   section.style.cssText='text-align:center;display:grid;justify-items:center;gap:10px;line-height:1.4'
   body.appendChild(section)
   function item(tag,text,css){
     const el=document.createElement(tag);el.textContent=text;el.style.cssText='margin:0;'+css
     section.appendChild(el);return el
   }
   const parts=label.split(' · ')
   const amount=parts.length>1?parts.pop():''
   item('p',parts.join(' · '),'font-size:15px;font-weight:600')
   item('strong',amount,'font-size:26px;letter-spacing:-.4px')
   const hint=item('p',tr('Подтвердите оплату в Telegram и вернитесь в эту вкладку.','Confirm payment in Telegram and return to this tab.'),'font-size:14px')
   const a=item('a',tr('Открыть счёт в Telegram','Open Telegram invoice'),'display:inline-flex;justify-content:center;align-items:center;width:100%;padding:12px;box-sizing:border-box;white-space:normal;height:auto')
   a.href=r.invoiceUrl;a.target='_blank';a.rel='noopener noreferrer';a.className='btn-sharp btn-sharp-primary'
   a.onclick=()=>{departing();track(p,currency,'redirect')}
   const state=item('p',tr('Ожидаем оплату…','Waiting for payment…'),'font-size:14px;font-weight:600')
   state.setAttribute('role','status')
   const clock=item('p','','font-size:14px;font-variant-numeric:tabular-nums')
   clock.setAttribute('role','timer')
   const caution=item('small',tr('Доступ появится в этом браузере. Не пересылайте счёт.','Access will appear in this browser. Do not share the invoice.'),'font-size:12px;opacity:.85')
   let stopped=false,busy=false,timer,attempts=0,qr,ticker,closed=false
   function hideInvoice(){
     closed=true;clearInterval(ticker)
     qr?.remove();hint.remove();clock.remove();a.remove();caution.remove()
   }
   function tick(){
     const left=Math.max(0,Math.ceil((deadline-Date.now())/1000))
     clock.textContent=tr('Счёт действует ещё ','Invoice expires in ')+[Math.floor(left/60),left%60].map(v=>String(v).padStart(2,'0')).join(':')
     if(left===0){
       hideInvoice()
       state.textContent=tr('Срок счёта истёк. Проверяем оплату…','Invoice expired. Checking payment…')
       check()
     }
   }
   function stop(){
     stopped=true;clearTimeout(timer);clearInterval(ticker)
     document.removeEventListener('visibilitychange',wake)
     window.removeEventListener('focus',wake)
     window.removeEventListener('pageshow',wake)
     stopPayment=undefined
   }
   function wake(event){
     if(document.hidden)return
     if(event)returned()
     if(!closed)tick()
     check()
   }
   async function check(){
     if(busy||stopped)return
     if(!modal.open||!state.isConnected){stop();return}
     clearTimeout(timer);busy=true
     try{
       const result=await call('payment_status',{order:r.order})
       if(stopped)return
       if(result.status==='fulfilled'){
         stop()
         hideInvoice()
         state.textContent=tr('Оплата прошла. Доступ открыт.','Payment received. Access is active.')
         verify.remove()
         const paidOrder=saved
         setTimeout(()=>finish(paidOrder),650)
         return
       }
       if(result.status==='paid'){
         hideInvoice()
         if(saved?.order===r.order){saved.paid=true;persist()}
         state.textContent=tr('Оплачено. Готовим покупку.','Paid. Preparing your purchase.')
       }else if(!['pending','created'].includes(result.status)){
         stop();hideInvoice();verify.remove();if(saved?.order===r.order)forget()
         state.textContent=tr('Счёт закрыт. Проверьте покупки или выберите тариф заново.','Invoice closed. Check purchases or choose a plan again.')
         button(tr('Тарифы','Pricing'),()=>shopOpen('prices'))
         return
       }
     }catch{if(!stopped)state.textContent=tr('Повторяем проверку оплаты…','Retrying payment check…')}
     finally{
       busy=false
       if(!stopped&&Date.now()<deadline+60000&&!document.hidden)timer=setTimeout(check,++attempts<6?4000:15000)
     }
   }
   stopPayment=stop
   document.addEventListener('visibilitychange',wake)
   window.addEventListener('focus',wake)
   window.addEventListener('pageshow',wake)
   const verify=button(tr('Проверить оплату','Check payment'),check)
   button(tr('Мои покупки','My purchases'),()=>shopOpen('account'))
   timer=setTimeout(wake,3000)
   ticker=setInterval(tick,1000);tick()
   if(closed)return
   if(mobile){a.click();return}
   qrGenerator().then(generate=>{
     if(stopped||closed||!a.isConnected)return
     qr=document.createElement('img')
     qr.alt=tr('QR-код счёта Telegram Stars','Telegram Stars invoice QR code')
     qr.style.cssText='display:block;width:min(224px,100%,32vh);height:auto;aspect-ratio:1;border-radius:10px;background:white;filter:none'
     const fallback=hint.textContent
     qr.onerror=()=>{qr.remove();hint.textContent=fallback}
     qr.src=generate(r.invoiceUrl)
     hint.textContent=tr('Отсканируйте код камерой телефона и подтвердите оплату в Telegram.','Scan with your phone camera and confirm payment in Telegram.')
     section.insertBefore(qr,hint)
   }).catch(()=>{ /* The direct Telegram link remains available. */ })
   return
 }
 if(!r.sent){
   if(!r.url?.startsWith('https://'))throw new ShopNotice(tr('Счёт недоступен','Invoice unavailable'))
   departing();track(p,currency,'redirect')
   if(modal.open)modal.close()
   location.assign(r.url);return
 }
 body.replaceChildren()
 line(label)
 line(tr('Откройте счёт в чате с ботом. Он действует 15 минут с момента создания. После оплаты вернитесь сюда.','1. Open Telegram and pay the invoice in the bot chat within 15 minutes. 2. Return to this tab and select Check payment.'))
 const a=document.createElement('a');a.href='https://t.me/threadsreaderbot';a.onclick=()=>track(p,currency,'redirect');a.target='_blank';a.rel='noopener noreferrer';a.className='btn-sharp';a.textContent=tr('Открыть бота','Open Telegram invoice');body.appendChild(a)
 const state=line('')
 button(tr('Проверить оплату','Check payment'),async()=>{
   const status=(await call('status')).orders.find(o=>o.id===r.order)?.status
   if(status==='fulfilled'){
     if(p==='export'||p==='watch')return shopOpen('account')
     finish(saved);return
   }
   if(status==='paid')state.textContent=tr('Оплачено. Готовим покупку.','Paid. Preparing your purchase.')
   else if(status==='pending'||status==='created')state.textContent=tr('Ожидаем подтверждение Telegram.','Waiting for Telegram confirmation.')
   else await shopOpen('account')
 })
 if(lang==='ru')button('Мои покупки',()=>shopOpen('account'))
 }
 function orderPrice(o){
   if(lang==='en'&&o.currency!=='XTR')return 'Previous card order'
   return money(o.amount_minor,o.currency)
 }
 function resume(o){
   if(o.status==='created'){
     line(tr('Готовим счёт. Обновите список через несколько секунд.','Preparing invoice. Refresh in a few seconds.'))
     button(tr('Обновить','Refresh'),()=>shopOpen(mode,retry))
     return
   }
   const label=planName(o)+(o.author_id?' @'+o.author_id:'')+' · '+orderPrice(o)
   button(tr('Продолжить оплату · ','Resume payment · ')+label,async()=>{
     track(o.product,o.currency,'resume')
     const r=await call('checkout',{order:o.id})
     if(r.closed){
       if(r.closed==='expired_invoice'&&saved?.order===o.id)forget()
       await shopOpen(r.closed==='expired_invoice'?'prices':'account')
       const note=line(r.closed==='expired_invoice'?tr('Счёт истёк или отменён. Выберите тариф заново.','Invoice expired or cancelled. Choose a plan again.'):tr('Проверьте статус покупки. Если уже оплатили, дождитесь подтверждения.','Check your purchase status. If paid, wait for confirmation.'))
       body.prepend(note)
       return
     }
     pay(r,o.product,label,o.currency)
   })

 }
 const pending=o=>o.status==='created'||o.status==='pending'
 if(mode==='resume'){
   const o=v.orders.find(i=>i.id===selected)
   if(!o||!saved||saved.order!==o.id||o.currency!==saved.currency||o.product!==saved.p)return shopOpen('account')
   if(o.status==='fulfilled'){finish(saved);return}
   if(o.status!=='pending')return shopOpen('account')
   const invoice=await call('checkout',{order:o.id})
   if(invoice.closed){if(invoice.closed==='expired_invoice')forget();return shopOpen('account')}
   track(o.product,o.currency,'resume')
   return pay(invoice,o.product,saved.label,o.currency)
 }
 if(mode==='account'){
 line(tr('Мои покупки','My purchases'))
 if(!v.orders.length&&!v.plans.length)line(tr('Заказов пока нет.','No orders yet.'))
 button(tr('Обновить покупки','Refresh purchases'),()=>shopOpen('account'))
 if(premiumCount(v)&&v.exportsUsed<5&&v.count)button(tr('Выгрузить публикации @','Export posts by @')+author,async()=>{await call('use',{product:'export'});await shopOpen('account')})

 if(premiumCount(v))line(tr('Осталось экспортов: ','Exports left: ')+Math.max(0,5-(v.exportsUsed||0)))
 for(const p of v.plans)line(planName(p)+' '+(p.author_id||'')+' · '+when(p.expires_at))
 const labels={created:'Создаётся',pending:'Ожидает оплаты',cancelled:'Отменён',failed:'Ошибка',paid:'Оплачен',fulfilled:'Выполнен',refunded:'Возврат',refund_pending:'Ожидает возврата'}
 for(const o of v.orders){
   line(when(o.created_at)+' · '+planName(o)+(o.author_id?' @'+o.author_id:'')+' · '+orderPrice(o)+' · '+tr(labels[o.status]||o.status,local(o.status)))
   if(pending(o)&&(lang==='ru'||o.currency==='XTR'))resume(o)
 }
 for(const x of v.files)for(const format of ['csv','html'])button('@'+x.author+' · '+format.toUpperCase()+' · '+when(x.expires),()=>location.assign('/store/download?id='+encodeURIComponent(x.id)+'&format='+format+'&lang='+lang))
 if(trialActive&&!v.subs.some(s=>s.author===v.trial.author)){
   line(tr('Пробный период @','Trial @')+v.trial.author+tr(' до ',' until ')+when(v.trial.expires_at))
   v.subs.push({...v.trial,product:'trial'})
 }
 for(const s of v.subs){
 button('@'+s.author+' · '+(s.paused?tr('Возобновить','Resume'):tr('Пауза','Pause')),async()=>{await call(s.paused?'resume':'pause',{author:s.author});await shopOpen(mode)})
 if(s.product==='premium')button(tr('Освободить слот @','Free slot @')+s.author,async()=>{if(confirm(tr('Отключить уведомления?','Stop alerts?'))){await call('remove',{author:s.author});await shopOpen(mode)}})
 }
 line(tr('Код нужен только для восстановления покупок в другом браузере или после удаления cookies. Сохраните его заранее.','Save a code before switching browsers or clearing cookies. You only need it to restore purchases.'))
 button(tr('Получить новый код восстановления','Get a new recovery code'),async()=>{
   showCode((await call('renew_recovery')).recovery)
 })
 button(tr('Восстановить покупки','Restore purchases'),async()=>{const code=prompt(tr('Код восстановления','Recovery code'));if(code){const data=await call('recover',{code});showCode(data.recovery)}})
 button(tr('Поддержка · /paysupport','Support · /paysupport'),()=>window.open('https://t.me/threadsreaderbot','_blank','noopener'))
 return
 }
 async function activateTrial(){
   const result=await call('trial',{product:'watch'})
   document.getElementById('watch-invite').querySelector('p').textContent=tr('Уведомления о новых постах в Telegram','Get new posts in Telegram')
   body.replaceChildren()
   line(tr('Уведомления для @','Alerts for @')+author+tr(' включены до ',' enabled until ')+when(result.expiresAt)).style.fontWeight='700'
   line(tr('Автоматических списаний нет. Управление в боте — /tracks.','No automatic charges. Manage alerts in the bot with /tracks.'))
   button(tr('Мои покупки','My purchases'),()=>shopOpen('account'))
 }
 if(mode==='watch'){
 if(trialActive&&v.trial.author===author){
   line((v.trial.paused?tr('Пробный период на паузе до ','Trial paused until '):tr('Пробный период до ','Trial until '))+when(v.trial.expires_at))
   line(tr('При покупке 30 дней отсчитываются сразу.','If you purchase now, your 30 days start immediately.'))
 }
 if(v.trialEnabled&&!v.trial&&!premium&&!v.botSubscription&&!v.plans.some(x=>x.product==='watch')){
   const trialLabel=tr('Попробовать бесплатно на 3 дня','Try 3 days free')
   line(tr('Один автор на 72 часа. Без карты и автопродления. Один раз на Telegram-аккаунт.','One author for 72 hours. No card or auto-renewal. Once per Telegram account.'))
   button(trialLabel,()=>v.linked?activateTrial():connect(trialLabel,'watch','trial')).classList.add('btn-sharp-primary')
 }
 line('@'+author+' · '+tr('Проверяем публичные посты примерно раз в 6 часов. Новые посты приходят в личный чат.','Public posts checked about every 6 hours. New posts arrive in your private chat.'))
 }
 async function connect(label,p,currency){
   const trial=currency==='trial'
   track(p,currency,'link')
   let token=sessionStorage.getItem(key)
   if(!token){
     token=(await call('link',{product:'watch'})).startParameter
     sessionStorage.setItem(key,token)
   }
   stopTimer()
   body.replaceChildren()
   line(label)
   if(lang==='en')line(trial?'Step 1 of 2 · Link Telegram':'Step 1 of 3 · Link Telegram').style.fontWeight='700'
   if(trial)line(tr('Нажмите «Старт» в боте, подтвердите привязку и введите здесь 6 цифр. Код включит бесплатные уведомления на 3 дня.','Tap Start in the bot, confirm the link and enter the six digits here to start free alerts for 3 days.'))
   else line(tr('Откройте бота, нажмите «Старт» и подтвердите привязку. Вернитесь в эту вкладку и введите 6 цифр из бота. Привязка бесплатна.','First, connect Telegram (free): 1. Open Telegram, tap Start and confirm linking. 2. Return to this tab and enter the 6-digit code. 3. Select Confirm code, then select Pay with Telegram Stars to receive your invoice.'))
   line(tr('Один Telegram можно подключить в разных браузерах. Покупки остаются в своей сессии; для переноса используйте код восстановления в «Моих покупках».','You can connect the same Telegram in multiple browsers. Purchases stay in their original session; use a recovery code in My purchases to access them elsewhere.'))
   const a=document.createElement('a');a.textContent=tr('Открыть Telegram','Open Telegram');a.className='btn-sharp';a.href='https://t.me/threadsreaderbot?start='+token;a.onclick=()=>track(p,currency,'bot_open');a.target='_blank';a.rel='noopener noreferrer';body.appendChild(a)
   const input=document.createElement('input');input.type='text';input.inputMode='numeric';input.maxLength=6;input.autocomplete='one-time-code';input.placeholder=tr('Код из Telegram','Telegram code');input.style.cssText='display:block;width:100%;padding:10px;margin-top:12px;box-sizing:border-box;font-size:16px';body.appendChild(input)
   if(lang==='en')line(trial?'Step 2 of 2 · Confirm to start free alerts':'Step 2 of 3 · Confirm your code here').style.fontWeight='700'
   button(tr('Подтвердить код','Confirm code'),async()=>{await call('confirm',{code:input.value.trim(),token});track(p,currency,'linked');sessionStorage.removeItem(key);if(trial)return activateTrial();await shopOpen(mode,retry,p)})
   if(lang==='en'){const help=document.createElement('details');const summary=document.createElement('summary');summary.textContent=local('Link expired or not working?');help.appendChild(summary);body.appendChild(help);const retry=button('Get a new link',()=>{sessionStorage.removeItem(key);return connect(label,p,currency)});help.appendChild(retry)}
   else button('Получить новую ссылку',()=>{sessionStorage.removeItem(key);return connect(label,p,currency)})
   button(tr('Назад','Back'),()=>shopOpen(mode,retry))
 }
 line(tr('Разовая оплата, без автопродления.','Pay with Telegram Stars. One-time payment, no automatic renewal.'))
 if(lang==='en'&&!Object.keys(v.stars).length)line('Payments are temporarily unavailable.')
 if(!quick&&lang==='ru'&&v.web.length&&Object.keys(v.stars).length&&!premium)line('После выбора тарифа можно оплатить картой или Telegram Stars.')
 const list=mode==='prices'?['history','day','watch','premium']:mode==='history'?(quick&&v.active.includes('history')?['history']:['history','day']):mode==='comments'?['day']:[mode]
 for(const p of list){
 const order=(v.orders||[]).find(o=>pending(o)&&o.product===p&&(!o.author_id||o.author_id===author))

 const matchingOrder=order&&(order.currency==='XTR'||lang==='ru'&&!order.eur_cents&&order.currency==='RUB')
 if(matchingOrder){resume(order);continue}
 if(premium&&p==='watch'&&v.linked)button(tr('Использовать Premium','Use Premium'),async()=>{await call('use',{product:p});await shopOpen('account')})
 const isRenew=['day','history','watch','premium'].includes(p)&&v.plans.some(x=>x.product===p&&(!x.author_id||x.author_id===author))
 if((premium&&p!=='premium')||!v.active.includes(p)||!isRenew&&v.plans.some(x=>p==='history'?(x.product==='day'||x.product==='history'&&!x.author_id&&v.reading?.paid!==0):x.product===p&&(!x.author_id||x.author_id===author)))continue
 if(v.botSubscription){
   if(p==='watch')button(tr('Следить через подписку Telegram','Track with your Telegram subscription'),()=>window.open('https://t.me/threadsreaderbot?start=track_'+encodeURIComponent(author.replaceAll('.','-')),'_blank','noopener'))
   continue
 }
 const card=lang==='ru'&&v.web.includes(p)
 const hasStars=!!v.stars[p]
 if(!card&&!hasStars)continue
 function methods(direct=false){
 stopTimer()
 if(direct){
   const heading=line(names[p]+(isRenew?tr(' · продление',' · renewal'):''))
   heading.className='tv-plan'
   if(p!=='watch')line(tr('До 100 доступных публикаций на профиль, включая первые 30.','Up to 100 available posts per profile, including the first 30.'))
   if(isRenew)line(tr('Новый срок начнётся после текущего.','The new term starts after the current one.'))
 }else{
 body.replaceChildren()
 line(names[p]+(terms[p].authorBound?' · @'+author:'')).style.fontWeight='700'
 if(p==='history')line(tr('Сначала расходуются бесплатные посты. Кнопка загрузки открывает до 15 дополнительных постов за раз. Повторы в пределах срока бесплатны. Остаток действует до окончания срока этого пакета.','Free posts are used first. Each click loads up to 15 extra posts. Rereading is free during the period. Unused posts expire at the end of this pack’s term.'))
 if(p!=='watch')line(tr('До 100 доступных публикаций на профиль, включая первые 30.','Up to 100 available posts per profile, including the first 30.'))
 if(p==='watch'||p==='premium')line(tr('Уведомления о новых публикациях приходят в Telegram. Проверяем примерно раз в 6 часов.','Get new post alerts in Telegram. We check about every 6 hours.'))
 if(isRenew)line(tr('Срок добавится к окончанию действующего тарифа. Новые права независимы от прежних.','The duration is added after the current plan expires. The new rights remain independent.'))
 if(lang==='en'&&p==='watch'&&v.linked&&selected===p)line('Step 3 of 3 · Pay in Telegram').style.fontWeight='700'
 if(p==='premium'&&!v.linked)line(tr('Для уведомлений после покупки подключите Telegram в «Моих покупках».','For alerts, connect Telegram in My purchases after payment.'))
 if(p!=='watch')line(tr('Оплата Stars откроется в Telegram. Вернитесь в эту вкладку после оплаты.','Pay directly in Telegram, then return to this tab. No linking code required.'))
 else line(tr('Выберите способ оплаты. Без автопродления.',v.linked?'Select Pay with Telegram Stars to send an invoice to your linked bot. Then pay in Telegram and return here. One-time payment; no automatic renewal.':'Select Continue to connect Telegram for free. After connecting, return here to send and pay the invoice. One-time payment; no automatic renewal.'))
 }
 for(const method of ['web','stars']){
 if(method==='web'&&!card||method==='stars'&&!hasStars)continue

 const currency=method==='stars'?'XTR':'RUB'
 const amountMinor=currency==='XTR'?v.stars[p]:terms[p].amountMinor
 const shown=money(amountMinor,currency)
 const label=names[p]+(p==='watch'?' · @'+author:'')+' · '+shown
 const quickName=method==='web'?tr('Оплатить картой / СБП','RollyPay'):p==='watch'&&!v.linked?tr('Подключить Telegram','Connect Telegram'):tr('Оплатить в Telegram','Pay in Telegram')
 const choice=button((direct?quickName:method==='web'?tr('Картой','RollyPay'):lang==='en'?(p==='watch'&&!v.linked?local('Continue to connect Telegram'):local('Pay with Telegram Stars')):'Telegram Stars')+' · '+shown,async()=>{
 if(body.dataset.buying)return
 body.dataset.buying='1'
 if(direct)call('metric',{product:p,event:'select'}).catch(()=>{})
 globalThis.tvBehavior?.('pay')
 track(p,currency,'click')
 try{
 if(order){
   // A previous invoice may still be payable. Only the provider can release it.
   const check=order.currency!=='XTR'&&order.status==='pending'
     ?await call('checkout',{order:order.id,checkOnly:'1'}):{}
   if(check.closed!=='expired_invoice'){
     track(p,currency,'blocked')
     const expiry=order.currency==='XTR'?Date.parse(order.created_at)+900000:Date.parse(check.expires)
     body.replaceChildren()
     line(names[p])
     line(tr('Уже есть счёт для этого тарифа. Проверьте его в «Моих покупках». После истечения счёта можно выбрать другой способ оплаты.','You already have an invoice for this plan. Check My purchases. Once it expires, you can choose a different payment method.'))
     if(Number.isFinite(expiry))line(tr('Действует до ','Valid until ')+when(expiry))
     button(tr('Мои покупки','My purchases'),()=>shopOpen('account'))
     button(tr('Назад','Back'),()=>shopOpen(mode,retry))
     return
   }
 }
 if(p==='watch'&&!v.linked)return await connect(label,p,currency)
 const r=await call('buy',{product:p,method,currency,amountMinor:String(amountMinor),...(isRenew?{renew:'1'}:{})})
 if(r.pending){track(p,currency,'blocked');return shopOpen('account')}
 return pay(r,p,label,currency)
 }catch(err){globalThis.tvBehavior?.('failure');track(p,currency,'error');throw err}finally{delete body.dataset.buying}
 })
 if(method==='stars')choice.dataset.stars=p
 if(direct&&(method==='web'||!card))choice.classList.add('tv-pay')
 if(typeof IntersectionObserver==='undefined')track(p,currency,'offer')
 else{
   const visible=new IntersectionObserver(entries=>{
     if(entries.some(e=>e.isIntersecting&&e.intersectionRatio>=0.5)){visible.disconnect();track(p,currency,'offer')}
   },{threshold:.5})
   visible.observe(choice)
   modal.addEventListener('close',()=>visible.disconnect(),{once:true})
 }

 }
 if(direct){
   if(hasStars)line(tr('Подтвердите оплату в Telegram и вернитесь в эту вкладку.','Confirm payment in Telegram and return to this tab.')).style.fontSize='13px'
   return
 }
 line(tr('Сохраните код восстановления до смены браузера. Его можно получить в «Моих покупках».','Save your recovery code before switching browsers. You can get one in My purchases.'))
 button(tr('Назад','Back'),()=>shopOpen(mode,retry))
 if(lang==='ru')button('Мои покупки',()=>shopOpen('account'))
 }
 if(selected===p){methods();return}
 call('metric',{product:p,event:'view'}).catch(()=>{})
 if(quick){methods(true);continue}
 const price=card?money(terms[p].amountMinor,'RUB'):money(v.stars[p],'XTR')
 const title=p==='day'&&mode==='comments'?tr('Все комментарии и профили · 24 ч','All comments and profiles · 24h'):names[p]
 const plan=button((isRenew?tr('Продлить · ','Renew · '):'')+title+' · '+price,()=>{call('metric',{product:p,event:'select'}).catch(()=>{});methods()})
 plan.dataset.plan=p
 if((mode==='history'&&p==='history')||(mode==='comments'&&p==='day')||mode==='watch')plan.classList.add('btn-sharp-primary')
 }
 if(mode==='comments'||mode==='history'||mode==='watch'||mode==='premium')button(tr('Другие тарифы','Other plans'),()=>shopOpen('prices'))
 if(mode==='comments')button(tr('Продолжить бесплатно','Keep reading for free'),()=>modal.close())
 if(mode==='history')button(tr('Остаться на бесплатном тарифе','Keep reading for free'),()=>modal.close())
 button(tr('Мои покупки','My purchases'),()=>shopOpen('account'))
 }catch(err){showError(err)}
}
if(typeof IntersectionObserver!=='undefined'){
 const observer=new IntersectionObserver(entries=>{
   if(entries.some(entry=>entry.isIntersecting && entry.intersectionRatio>=0.5)){
     observer.disconnect()
     const day=new Date().toISOString().slice(0,10)
     try{if(sessionStorage.getItem('watch-impression')===day)return}catch{}
     call('metric',{event:'impression'}).then(()=>sessionStorage.setItem('watch-impression',day)).catch(()=>{})
   }
 },{threshold:0.5})
 observer.observe(document.getElementById('watch-invite'))
}
if(saved){
 if(saved.departed)saved.left=true
 drawDock()
 if(location.search.includes('purchases=1')){
   const clean=new URL(location.href);clean.searchParams.delete('purchases')
   history.replaceState(history.state,'',clean)
 }
 verifyDock()
}
else if(location.search.includes('purchases=1'))shopOpen('account')
else if(new URLSearchParams(location.search).get('alerts')==='1')shopOpen('watch')
})()
</script>`;
}
