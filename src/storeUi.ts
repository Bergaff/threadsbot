import { EUR_CENTS, COMMERCE_POLICY, COMMERCE_CATALOG as catalog } from "./commerceCatalog";
// All dynamic data in this panel is inserted as text, never HTML.
export function storePanel(author: string, lang: string, limited=true) {
  const names =
    lang === "ru"
      ? {
          history: "История до 100 постов · 24 ч",
          day: "Все профили и комментарии · 24 ч",
          watch: "Следить в Telegram · 30 дней",
          export: "Выгрузка публикаций",
          premium: "Premium · 30 дней без рекламы · уведомления о 5 авторах",
        }
      : {
          history: "Up to 100 posts · 24h",
          day: "All profiles and comments · 24h",
          watch: "Telegram alerts · 30 days",
          export: "Post export",
          premium: "Premium · 30 days without ads · alerts for 5 authors",
        };
  return `<div id="store-toolbar" style="display:flex;flex-wrap:wrap;gap:8px;margin:12px 0">
<button class="btn-sharp" onclick="shopOpen('prices')">${lang === "ru" ? "Тарифы" : "Pricing"}</button>
<button class="btn-sharp" onclick="shopOpen('watch')">${lang === "ru" ? "Следить в Telegram" : "Telegram alerts"}</button>
<button class="btn-sharp" onclick="shopOpen('account')">${lang === "ru" ? "Мои покупки" : "My purchases"}</button></div>
<style>
#store-panel .store-currency-note{margin:12px 0 8px;padding:10px 12px;border-left:3px solid #d4a253;border-radius:6px;background:#392e20;color:#f4deb9;font-size:14px;line-height:1.45;text-align:left}
#store-panel .store-currency-note strong{display:block;color:#ffce80;margin-bottom:3px}
html[data-theme="light"] #store-panel .store-currency-note{background:#fbefd9;color:#63441f;border-color:#ad701e}
html[data-theme="light"] #store-panel .store-currency-note strong{color:#754207}
</style>
<dialog id="store-panel" style="margin:auto;width:min(420px,90vw);border:1px solid #8886;border-radius:20px;padding:20px;color:CanvasText;background:Canvas;max-height:85vh;overflow:auto;overflow-wrap:anywhere">
<button style="float:right;cursor:pointer" onclick="this.parentNode.close()" aria-label="Close">✕</button><h3>Threads Viewer</h3><div id="store-body"></div></dialog>
<script>
(function(){
const author=${JSON.stringify(author).replaceAll("<", "\\u003c")},lang=${JSON.stringify(lang)},names=${JSON.stringify(names)},terms=${JSON.stringify(catalog)},eurCents=${JSON.stringify(EUR_CENTS)}
const tr=(a,b)=>lang==='ru'?a:b
const modal=document.getElementById('store-panel'),body=document.getElementById('store-body')
const premiumCount=v=>v.plans.some(p=>p.product==="premium")
const when=v=>new Date(v).toLocaleString(lang)
function money(n,c){return c==='EUR'?'€'+(n/100).toFixed(2):c==='XTR'?n+' Stars':n/100+tr(' ₽',' RUB')}
function line(txt){const e=document.createElement('p');e.textContent=txt;body.appendChild(e);return e}
let noteId=0
function currencyNote(target){
 const note=document.createElement('div')
 note.className='store-currency-note'
 note.id='store-currency-'+(++noteId)
 const heading=document.createElement('strong')
 heading.textContent='You’ll pay in Russian rubles (RUB).'
 note.append(heading,'The euro price is an estimate. RollyPay will show the converted amount before you pay.')
 target.before(note)
 target.setAttribute('aria-describedby',note.id)
}
class ShopNotice extends Error {}
function showError(err){
 body.querySelector('[role="alert"]')?.remove()
 const notice=line(err instanceof ShopNotice ? err.message : tr('Ой, что-то пошло не так. Проверьте «Мои покупки» или попробуйте позже.','Oops, something went wrong. Check My purchases or try again later.'))
 notice.setAttribute('role','alert')
 notice.scrollIntoView?.({block:'nearest'})

}
function button(txt,fn){
 const b=document.createElement('button');b.className='btn-sharp';b.style.cssText='display:block;width:100%;margin:8px 0;white-space:normal;height:auto;padding:10px'
 b.textContent=txt;b.onclick=async()=>{b.disabled=true;body.querySelector('[role="alert"]')?.remove();try{await fn()}catch(err){showError(err)}finally{if(!b.dataset.cooling)b.disabled=false}};body.appendChild(b);return b
}
function track(product,currency,event){
 if(product&&currency)call('metric',{product,currency,event}).catch(()=>{})
}
async function call(action,data={}){
 const r=await fetch('/store/api',{method:'POST',keepalive:action==='metric',headers:{'Content-Type':'application/json'},body:JSON.stringify({author,lang,action,...data})})
 const v=await r.json()
 if(!v.ok&&['payment_failed','rate_unavailable'].includes(v.error)&&data.method==='web'){
   const alt=Array.from(body.querySelectorAll('button')).find(b=>b.dataset.stars===data.product)
   const card=body.querySelector('[data-eur="'+data.product+'"]')
   if(card && v.retryAfter>0){
     const label=card.textContent
     const end=Date.now()+Math.min(30,v.retryAfter)*1000
     card.dataset.cooling='1'
     const tick=()=>{
       const seconds=Math.ceil((end-Date.now())/1000)
       if(seconds<=0||!card.isConnected){
         clearInterval(timer)
         card.textContent=label
         delete card.dataset.cooling
         card.disabled=false
         return
       }
       card.textContent=label+tr(' · повтор через ',' · retry in ')+seconds+tr(' с','s')
     }
     const timer=setInterval(tick,1000)
     tick()
     if(alt)alt.focus()
   }
   if(alt)throw new ShopNotice(tr('Оплата картой временно недоступна. Выберите Telegram Stars или попробуйте позже.','RollyPay is unavailable. Choose Telegram Stars or try again later.'))
 }
 if(!v.ok&&action==='checkout'&&['expired_invoice','check_status'].includes(v.error))return {closed:v.error}
 if(!v.ok&&v.error==='pending'&&action==='buy')return {pending:true}
 if(!v.ok)throw new ShopNotice(({rate_unavailable:'Exchange rate unavailable. Reopen pricing or try later.',price_changed:tr('Цена изменилась. Откройте тарифы заново.','Price changed. Reopen pricing to confirm.'),payment_failed:tr('Не удалось создать счёт. Попробуйте позже.','Could not create the payment. Please try again later.'),short:tr('Пока нет подтверждённых постов сверх ${COMMERCE_POLICY.freePosts}','No confirmed posts beyond ${COMMERCE_POLICY.freePosts}'),refresh_profile:tr('Обновите профиль и повторите','Refresh the profile first'),code:tr('Неверный код или ссылка истекла','Incorrect code or expired link'),pending:tr('Откройте «Мои покупки», чтобы продолжить оплату.','Open My purchases to resume payment.'),check_status:tr('Обновите список покупок.','Refresh your purchases.'),missing_url:tr('Не удалось открыть счёт. Повторите позже или напишите в поддержку /paysupport.','Unable to open checkout. Retry later or contact /paysupport.'),limit:tr('Лимит исчерпан','Limit reached'),already_active:tr('Уже оплачено','Already active')})[v.error]||tr('Действие недоступно. Проверьте покупки.','Unavailable. Check your purchases.'))
 return v
}
let initializing
window.shopInit=()=>initializing||(initializing=call('init').then(()=>{sessionStorage.removeItem('storeRecovery')}).catch(e=>{initializing=null;throw e}))
let countdown
function stopTimer(){clearInterval(countdown);countdown=undefined}
modal.addEventListener('close',()=>{stopTimer();body.replaceChildren()})
window.shopOpen=async function(mode,retry,selected){
 stopTimer()
 if(!modal.open)modal.showModal()
 body.replaceChildren();line(tr('Загрузка…','Loading…'))
 try{
 await window.shopInit()
 const v={web:[],stars:{},...await call('status')}
 body.replaceChildren()
 function showCode(code){
   body.replaceChildren()
   line(tr('Сохраните новый код в надёжном месте. Старый код больше не действует. Никому не отправляйте код.','Keep your new code safe. The old code no longer works. Never share your code.'))
   line(code).style.userSelect='all'
   button(tr('Закрыть код','Hide code'),()=>shopOpen('account'))
 }
 const depth=${COMMERCE_POLICY.freePosts}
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
 if(mode==='history'){
   line(tr('Хотите читать дальше?','Want to keep reading?')).style.fontWeight='700'
   line(tr('Вы прочитали 30 последних постов @','You reached the 30 latest posts by @')+author+'. '+tr('Откройте до 100 доступных публикаций этого автора.','Unlock up to 100 available posts by this author.'))
 }
 if(${limited}&&mode==='prices')line(tr('Бесплатно доступны 30 последних постов каждого автора и 5 веток комментариев в день.','Read the 30 latest posts per author and 5 comment threads per day for free.'))
 const premium=v.plans.some(p=>p.product==='premium')
 function pay(r,p,label,currency){
 stopTimer()
 if(!r.sent){track(p,currency,'redirect');location.assign(r.url);return}
 body.replaceChildren()
 line(label)
 line(tr('Откройте счёт в чате с ботом. Он действует 15 минут с момента создания. После оплаты вернитесь сюда.','Open the invoice in the bot chat within 15 minutes of creation. Return here after paying.'))
 const a=document.createElement('a');a.href='https://t.me/threadsreaderbot';a.onclick=()=>track(p,currency,'redirect');a.target='_blank';a.rel='noopener noreferrer';a.className='btn-sharp';a.textContent=tr('Открыть бота','Open bot');body.appendChild(a)
 const state=line('')
 button(tr('Проверить оплату','Check payment'),async()=>{
   const status=(await call('status')).orders.find(o=>o.id===r.order)?.status
   if(status==='fulfilled'){
     if(p==='export'||p==='watch')return shopOpen('account')
     location.reload();return
   }
   if(status==='paid')state.textContent=tr('Оплачено. Готовим покупку.','Paid. Preparing your purchase.')
   else if(status==='pending'||status==='created')state.textContent=tr('Ожидаем подтверждение Telegram.','Waiting for Telegram confirmation.')
   else await shopOpen('account')
 })
 button(tr('Мои покупки','My purchases'),()=>shopOpen('account'))
 }
 function orderPrice(o){
   if(!o.eur_cents)return money(o.amount_minor,o.currency)
   return lang==='en'?'≈ '+money(o.eur_cents,'EUR')+' · billed in RUB':money(o.amount_minor,'RUB')
 }
 function resume(o){
   if(o.status==='created'){
     line(tr('Готовим счёт. Обновите список через несколько секунд.','Preparing invoice. Refresh in a few seconds.'))
     button(tr('Обновить','Refresh'),()=>shopOpen(mode,retry))
     return
   }
   const label=names[o.product]+(o.author_id?' @'+o.author_id:'')+' · '+orderPrice(o)
   const resumeButton=button(tr('Продолжить оплату · ','Resume payment · ')+label,async()=>{
     track(o.product,o.currency,'resume')
     const r=await call('checkout',{order:o.id})
     if(r.closed){
       await shopOpen(r.closed==='expired_invoice'?'prices':'account')
       const note=line(r.closed==='expired_invoice'?tr('Счёт истёк или отменён. Выберите тариф заново.','Invoice expired or cancelled. Choose a plan again.'):tr('Проверьте статус покупки. Если уже оплатили, дождитесь подтверждения.','Check your purchase status. If paid, wait for confirmation.'))
       body.prepend(note)
       return
     }
     pay(r,o.product,label,o.currency)
   })
   if(lang==='en'&&o.eur_cents&&o.currency==='RUB')currencyNote(resumeButton)
 }
 const pending=o=>o.status==='created'||o.status==='pending'
 if(mode==='account'){
 line(tr('Мои покупки','My purchases'))
 if(!v.orders.length&&!v.plans.length)line(tr('Заказов пока нет.','No orders yet.'))
 button(tr('Обновить покупки','Refresh purchases'),()=>shopOpen('account'))
 if(premiumCount(v)&&v.exportsUsed<5&&v.count)button(tr('Выгрузить публикации @','Export posts by @')+author,async()=>{await call('use',{product:'export'});await shopOpen('account')})

 if(premiumCount(v))line(tr('Осталось экспортов: ','Exports left: ')+Math.max(0,5-(v.exportsUsed||0)))
 for(const p of v.plans)line(names[p.product]+' '+(p.author_id||'')+' · '+when(p.expires_at))
 const labels={created:'Создаётся',pending:'Ожидает оплаты',cancelled:'Отменён',failed:'Ошибка',paid:'Оплачен',fulfilled:'Выполнен',refunded:'Возврат',refund_pending:'Ожидает возврата'}
 for(const o of v.orders){
   line(when(o.created_at)+' · '+names[o.product]+(o.author_id?' @'+o.author_id:'')+' · '+orderPrice(o)+' · '+tr(labels[o.status]||o.status,o.status))
   if(pending(o))resume(o)
 }
 for(const x of v.files)for(const format of ['csv','html'])button('@'+x.author+' · '+format.toUpperCase()+' · '+when(x.expires),()=>location.assign('/store/download?id='+encodeURIComponent(x.id)+'&format='+format+'&lang='+lang))
 for(const s of v.subs){
 button('@'+s.author+' · '+(s.paused?tr('Возобновить','Resume'):tr('Пауза','Pause')),async()=>{await call(s.paused?'resume':'pause',{author:s.author});await shopOpen(mode)})
 if(s.product==='premium')button(tr('Освободить слот @','Free slot @')+s.author,async()=>{if(confirm(tr('Отключить уведомления?','Stop alerts?'))){await call('remove',{author:s.author});await shopOpen(mode)}})
 }
 line(tr('Код нужен только для восстановления покупок в другом браузере или после удаления cookies. Сохраните его заранее.','Save a code before switching browsers or clearing cookies. You only need it to restore purchases.'))
 button(tr('Получить новый код восстановления','Get a new recovery code'),async()=>{
   if(confirm(tr('Предыдущий код перестанет действовать. Выпустить новый?','This will invalidate the previous code. Continue?')))showCode((await call('renew_recovery')).recovery)
 })
 button(tr('Восстановить покупки','Restore purchases'),async()=>{const code=prompt(tr('Код восстановления','Recovery code'));if(code){const data=await call('recover',{code});showCode(data.recovery)}})
 button(tr('Поддержка · /paysupport','Support · /paysupport'),()=>window.open('https://t.me/threadsreaderbot','_blank','noopener'))
 return
 }
 if(mode==='watch'){
 line('@'+author+' · '+tr('Проверяем публичные посты примерно раз в 6 часов. Новые посты приходят в личный чат.','Public posts checked about every 6 hours. New posts arrive in your private chat.'))
 }
 const key='watch:'+author
 async function connect(label,p,currency){
   track(p,currency,'link')
   let token=sessionStorage.getItem(key)
   if(!token){
     token=(await call('link',{product:'watch'})).startParameter
     sessionStorage.setItem(key,token)
   }
   stopTimer()
   body.replaceChildren()
   line(label)
   line(tr('Откройте бота, нажмите «Старт» и подтвердите привязку. Вернитесь в эту вкладку и введите 6 цифр из бота. Привязка бесплатна.','Open the bot, tap Start and confirm linking. Return to this tab and enter the six digits from the bot. Linking is free.'))
   const a=document.createElement('a');a.textContent=tr('Открыть Telegram','Open Telegram');a.className='btn-sharp';a.href='https://t.me/threadsreaderbot?start='+token;a.target='_blank';a.rel='noopener noreferrer';body.appendChild(a)
   const input=document.createElement('input');input.type='text';input.inputMode='numeric';input.maxLength=6;input.autocomplete='one-time-code';input.placeholder=tr('Код из Telegram','Telegram code');input.style.cssText='display:block;width:100%;padding:10px;margin-top:12px;box-sizing:border-box;font-size:16px';body.appendChild(input)
   button(tr('Подтвердить код','Confirm code'),async()=>{await call('confirm',{code:input.value.trim(),token});track(p,currency,'linked');sessionStorage.removeItem(key);await shopOpen(mode,retry,p)})
   button(tr('Получить новую ссылку','Get a new link'),()=>{sessionStorage.removeItem(key);return connect(label,p,currency)})
   button(tr('Назад','Back'),()=>shopOpen(mode,retry))
 }
 if(!v.linked&&premium&&['prices','watch'].includes(mode))button(tr('Подключить Telegram','Connect Telegram'),()=>connect('Telegram'))
 line(tr('Разовая оплата, без автопродления.','One-time payment. No automatic renewal.'))
 if(lang==='en'&&!v.web.length)line('RollyPay is currently unavailable.')
 if(v.web.length&&Object.keys(v.stars).length&&!premium)line(tr('После выбора тарифа можно оплатить картой или Telegram Stars.','Choose a plan, then pay via RollyPay or Telegram Stars.'))
 if(mode==='prices'&&v.count<=depth)line(tr('История доступна, когда найдено больше '+depth+' постов.','History becomes available once more than '+depth+' posts are found.'))
 const list=mode==='prices'?['history','day','watch','premium']:mode==='history'?['history','day']:mode==='comments'?['day']:[mode]
 for(const p of list){
 const order=(v.orders||[]).find(o=>pending(o)&&o.product===p&&(!o.author_id||o.author_id===author))
 const localCurrency=lang==='ru'?'RUB':'EUR'
 const matchingOrder=order&&(order.currency==='XTR'||(order.eur_cents?'EUR':order.currency)===localCurrency)
 if(matchingOrder){resume(order);continue}
 if(p==='history'&&!(v.count>depth))continue
 if(premium&&p==='watch'&&v.linked)button(tr('Использовать Premium','Use Premium'),async()=>{await call('use',{product:p});await shopOpen('account')})
 if(premium||!v.active.includes(p)||v.plans.some(x=>x.product===p&&(!x.author_id||x.author_id===author)||p==='history'&&x.product==='day'))continue
 const converted=lang==='en'
 const rubQuote=v.rubQuotes?.[p]
 const card=v.web.includes(p)&&(!v.webCurrency||v.webCurrency===localCurrency)&&(!converted||Number.isSafeInteger(rubQuote)&&rubQuote>0)
 const hasStars=!!v.stars[p]
 if(!card&&!hasStars)continue
 function methods(){
 stopTimer()
 body.replaceChildren()
 line(names[p]+(terms[p].authorBound?' · @'+author:'')).style.fontWeight='700'
 if(p==='watch'||p==='premium')line(tr('Уведомления о новых публикациях приходят в Telegram. Проверяем примерно раз в 6 часов.','Get new post alerts in Telegram. We check about every 6 hours.'))
 line(tr('Выберите способ оплаты. Без автопродления.','Choose a payment method. No automatic renewal.'))
 for(const method of ['web','stars']){
 if(method==='web'&&!card||method==='stars'&&!hasStars)continue
 const intl=method==='web'&&converted
 const currency=method==='stars'?'XTR':'RUB'
 const amountMinor=intl?rubQuote:currency==='XTR'?v.stars[p]:terms[p].amountMinor
 const shown=intl?'≈ '+money(eurCents[p],'EUR'):money(amountMinor,currency)
 const label=names[p]+' · '+shown
 const choice=button((method==='web'?tr('Картой','RollyPay'):'Telegram Stars')+' · '+shown,async()=>{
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
 if((p==='watch'||method==='stars')&&!v.linked)return await connect(label,p,currency)
 const r=await call('buy',{product:p,method,currency,amountMinor:String(amountMinor),...(intl?{checkout:'hosted',eurCents:String(eurCents[p])}:{})})
 if(r.pending){track(p,currency,'blocked');return shopOpen('account')}
 return pay(r,p,label,currency)
 }catch(err){track(p,currency,'error');throw err}
 })
 if(method==='stars')choice.dataset.stars=p
 if(intl){choice.dataset.eur=p;currencyNote(choice)}
 }
 line(tr('Код восстановления необязателен. Получите его в «Моих покупках» перед сменой браузера.','Recovery codes are optional. Get one in My purchases before switching browsers.'))
 button(tr('Назад','Back'),()=>shopOpen(mode,retry))
 button(tr('Мои покупки','My purchases'),()=>shopOpen('account'))
 }
 if(selected===p){methods();return}
 call('metric',{product:p,event:'view'}).catch(()=>{})
 const price=card?(converted?'≈ '+money(eurCents[p],'EUR'):money(terms[p].amountMinor,'RUB')):money(v.stars[p],'XTR')
 const title=p==='history'?tr('Открыть историю · 24 ч','Unlock history · 24h'):p==='day'&&mode==='comments'?tr('Все комментарии и профили · 24 ч','All comments and profiles · 24h'):names[p]
 const plan=button(title+' · '+price,()=>{call('metric',{product:p,event:'select'}).catch(()=>{});methods()})
 plan.dataset.plan=p
 if((mode==='history'&&p==='history')||(mode==='comments'&&p==='day')||mode==='watch')plan.classList.add('btn-sharp-primary')
 }
 if(mode==='comments'||mode==='history'||mode==='watch')button(tr('Другие тарифы','Other plans'),()=>shopOpen('prices'))
 if(mode==='comments')button(tr('Продолжить бесплатно','Keep reading for free'),()=>modal.close())
 if(mode==='history')button(tr('Остаться на бесплатном тарифе','Keep reading for free'),()=>modal.close())
 button(tr('Мои покупки','My purchases'),()=>shopOpen('account'))
 }catch(err){showError(err)}
}
if(location.search.includes('purchases=1'))shopOpen('account')
})()
</script>`;
}
