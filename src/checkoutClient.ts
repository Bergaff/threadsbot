// Embedded alongside storeUi. Session storage is scoped to the current tab.
// Never persist invoice URLs, recovery credentials or post contents.
export const checkoutClient=String.raw`
const checkoutKey='tv.checkout.v1'
const dock=document.getElementById('checkout-dock')
let saved,checking=false,dockTimer,returnTimer,readTimer
try{
 const x=JSON.parse(sessionStorage.getItem(checkoutKey)||'null')
 if(x&&x.author===author&&Object.hasOwn(names,x.p)&&typeof x.order==='string'&&
   x.start>Date.now()-86400000&&(x.currency==='XTR'||(lang==='ru'&&x.currency==='RUB')))saved=x
}catch{}
function persist(){
 try{if(saved)sessionStorage.setItem(checkoutKey,JSON.stringify(saved))
 else sessionStorage.removeItem(checkoutKey)}catch{}
}
function forget(){
 saved=null;persist();dock.hidden=true;clearInterval(dockTimer);clearTimeout(returnTimer)
}
function storeAttempt(r,p,label,currency,mode){
 if(!r.order)return
 const same=saved?.order===r.order
 const pos=same?saved:window.tvReadPosition?.(mode)||{}
 saved={...pos,author,p,label,currency,order:r.order,start:same?saved.start:Date.now(),
   expires:r.expires?Date.now()+Number(r.expires)-Number(r.serverNow||Date.now()):0}
 persist()
}
function journey(x,event){
 if(x)call('metric',{product:x.p,currency:x.currency,event,order:x.order}).catch(()=>{})
}
function departing(){
 if(!saved)return
 saved.departed=true;saved.left=false;persist()
}
function markAway(){
 if(saved?.departed){saved.left=true;persist()}
}
window.addEventListener('blur',markAway)
window.addEventListener('pagehide',markAway)
document.addEventListener('visibilitychange',()=>{if(document.hidden)markAway()})
function returned(){
 if(!saved?.departed||!saved.left||document.hidden)return
 saved.departed=false;persist();journey(saved,'back')
}
function finish(x){
 if(!x||saved?.order!==x.order)return
 forget();stopTimer()
 if(modal.open)modal.close()
 if(x.p==='watch'||x.p==='export'){window.shopOpen('account');return}
 if(x.p==='premium')document.getElementById('tv-premium-hint')?.remove()
 const read=()=>{
   if(!document.querySelector('#postsFeed .post-card')||document.hidden)return
   clearTimeout(readTimer)
   window.removeEventListener('scroll',read)
   window.removeEventListener('pointerdown',read)
   journey(x,'read')
 }
 function restore(){
   if(!window.tvAfterPay)return
   Promise.resolve(window.tvAfterPay(x)).catch(()=>{}).finally(()=>{
     // Count an interaction after restoring, not the programmatic scroll.
     setTimeout(()=>{
       window.addEventListener('scroll',read,{passive:true})
       window.addEventListener('pointerdown',read)
       readTimer=setTimeout(()=>{window.removeEventListener('scroll',read);window.removeEventListener('pointerdown',read)},300000)
     },600)
   })
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',restore,{once:true});else restore()
}
function drawDock(){
 clearInterval(dockTimer)
 if(!saved||modal.open){dock.hidden=true;return}
 dock.hidden=false
 const x=saved
 const title=dock.querySelector('strong'),resume=dock.querySelector('[data-resume]')
 const verify=dock.querySelector('[data-verify]')
 function tick(){
   const left=x.expires?Math.max(0,Math.ceil((x.expires-Date.now())/1000)):null
   title.textContent=(x.paid?tr('Оплачено, готовим доступ','Paid, activating access'):tr('Ожидаем оплату','Payment pending'))+' · '+x.label.split(' · ').pop()+
     (left?' · '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0'):'')
   resume.hidden=!!x.paid||left===0
   if(left===0&&!x.paid){clearInterval(dockTimer);title.textContent=tr('Срок счёта истёк','Invoice expired')}
 }
 resume.textContent=tr('Продолжить оплату','Resume payment')
 verify.textContent=tr('Проверить','Check payment')
 resume.onclick=()=>window.shopOpen('resume',null,x.order)
 verify.onclick=()=>verifyDock(true)
 dock.querySelector('[data-dismiss]').onclick=()=>{clearInterval(dockTimer);dock.hidden=true}
 dockTimer=setInterval(tick,1000);tick()
}
async function verifyDock(explicit=false){
 if(!saved||checking||modal.open||document.hidden||!dock.isConnected||dock.hidden)return
 const x=saved
 checking=true;clearTimeout(returnTimer)
 try{
   returned()
   const r=await call('payment_status',{order:x.order})
   if(saved!==x||modal.open)return
   if(r.product&&r.product!==x.p||r.currency&&r.currency!==x.currency){forget();return}
   if(r.status==='fulfilled'){finish(x);return}
   if(!['paid','created','pending'].includes(r.status)){forget();if(explicit)window.shopOpen('account');return}
   x.paid=r.status==='paid'
   if(!x.paid&&x.currency==='RUB'&&(explicit||!x.polls||x.expires&&x.expires<Date.now())){
     const check=await call('checkout',{order:x.order,checkOnly:'1'})
     if(check.closed==='expired_invoice'){forget();return}
     if(check.expires&&Date.parse(check.expires))x.expires=Date.parse(check.expires)
   }
   drawDock()
   if(explicit&&!x.paid)dock.querySelector('strong').textContent=tr('Пока нет подтверждения','Still awaiting confirmation')
   if((x.polls||0)<10){
     x.polls=(x.polls||0)+1;returnTimer=setTimeout(()=>verifyDock(),x.polls<=4?4000:15000)
   }
 }catch{
   if(explicit)dock.querySelector('strong').textContent=tr('Проверьте «Мои покупки»','Check My purchases')
 }finally{checking=false}
}
function wakeDock(){
 if(saved&&!document.hidden&&!modal.open&&!dock.hidden){returned();verifyDock()}
}
window.addEventListener('pageshow',wakeDock)
window.addEventListener('focus',wakeDock)
document.addEventListener('visibilitychange',wakeDock)
modal.addEventListener('close',()=>{if(!modal.open&&saved){drawDock();if(!saved.departed||saved.left)verifyDock()}})
function watchReading(){
 const feed=document.getElementById('postsFeed')
 if(alreadyPremium||!feed||typeof IntersectionObserver==='undefined'||navigator.webdriver)return
 try{if(Number(sessionStorage.getItem('tv.premium.hint'))>Date.now()-86400000)return}catch{}
 const seen=new Set(),waiting=new Map()
 let done=false
 async function offer(card){
   if(done||seen.size<10||modal.open||saved)return
   done=true;observer.disconnect();changes.disconnect();waiting.forEach(clearTimeout)
   try{
     if(!(await call('premium_hint')).show||!card.isConnected||saved||modal.open)return
     const panel=document.createElement('aside')
     panel.id='tv-premium-hint'
     const text=document.createElement('span')
     text.textContent=tr('Premium · 30 дней без рекламы и уведомления о 5 авторах','Premium · 30 days ad-free with alerts for 5 authors')
     const open=document.createElement('button')
     open.textContent=tr('Подробнее','See plan');open.className='btn-sharp'
     open.onclick=()=>window.shopOpen('premium')
     const close=document.createElement('button')
     close.textContent='×';close.setAttribute('aria-label',tr('Скрыть','Dismiss'));close.onclick=()=>panel.remove()
     panel.append(text,open,close);card.after(panel)
     try{sessionStorage.setItem('tv.premium.hint',String(Date.now()))}catch{}
   }catch{}
 }
 const observer=new IntersectionObserver(entries=>{
   for(const e of entries){
     const card=e.target
     if(!e.isIntersecting||e.intersectionRatio<.1||document.hidden){clearTimeout(waiting.get(card));waiting.delete(card);continue}
     if(waiting.has(card))continue
     waiting.set(card,setTimeout(()=>{
       waiting.delete(card)
       if(!card.isConnected||document.hidden)return
       const id=card.querySelector('.comments-box')?.dataset.code||card.id
       seen.add(id);observer.unobserve(card);offer(card)
     },1000))
   }
 },{threshold:[0,.1]})
 function observe(){feed.querySelectorAll('article.post-card').forEach(c=>observer.observe(c))}
 const changes=new MutationObserver(observe)
 changes.observe(feed,{childList:true});observe()
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',watchReading,{once:true})
else watchReading()
`;

export const checkoutStyle=`<style>
#store-panel::backdrop{background:rgb(10 13 14 / .52)}
#store-panel{box-sizing:border-box;overscroll-behavior:contain}
#store-panel>h3{margin:4px 0 15px}
#store-panel>button{color:inherit;background:transparent;border:0;font:24px/1 system-ui;width:42px;height:40px}
#store-body p{margin:9px 0;line-height:1.45}
#store-body button,#store-body a.btn-sharp{min-height:44px}
#store-body input{font-size:16px;box-sizing:border-box;max-width:100%}
#store-body button:disabled{opacity:.55}
#checkout-dock:not([hidden]),#tv-premium-hint{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px;border:1px solid #87877966;border-radius:14px;background:#232625;color:#fff;font-size:14px}
#tv-premium-hint{margin:10px 0}
#tv-premium-hint span{flex:1;min-width:145px}
#checkout-dock{position:fixed;bottom:calc(12px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);width:min(420px,94vw);box-sizing:border-box;z-index:2147483645;box-shadow:0 6px 26px #0004}
#checkout-dock [hidden]{display:none}
#checkout-dock strong{flex:1;min-width:75%}
#checkout-dock button,#tv-premium-hint button{border:0;cursor:pointer;background:transparent;color:inherit;padding:10px;min-height:42px;font:inherit}
#checkout-dock [data-resume],#tv-premium-hint .btn-sharp,#store-panel .tv-pay{background:#285e55!important;color:white!important;border:1px solid #7ea69f!important;border-radius:10px;font-weight:600;flex:1}
html[data-theme=light] #checkout-dock,html[data-theme=light] #tv-premium-hint,html[data-theme=light] #store-panel{background:#fffaf0!important;color:#252720!important}
@media(max-width:760px){
 #store-panel{margin:auto auto 0!important;position:fixed;inset:auto 0 0;width:100%!important;max-width:100%;border-radius:22px 22px 0 0!important;max-height:88dvh!important;padding:14px 18px calc(18px + env(safe-area-inset-bottom))!important}
 #store-panel::before{content:'';display:block;width:40px;height:4px;border-radius:4px;background:#8887;margin:0 auto 12px}
 #store-body{font-size:15px}
 #store-body button{border-radius:10px!important;min-height:48px}
 #store-panel>h3{font-size:19px}
 #store-body .tv-plan{font-size:17px;font-weight:650;margin-top:16px}
}
</style>`;
