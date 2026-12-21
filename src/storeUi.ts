import { COMMERCE_POLICY, COMMERCE_CATALOG as catalog } from "./commerceCatalog";
// All dynamic data in this panel is inserted as text, never HTML.
export function storePanel(author: string, lang: string) {
  const names =
    lang === "ru"
      ? {
          history: "История до 100 постов · 24 ч",
          day: "Все профили и комментарии · 24 ч",
          watch: "Следить в Telegram · 30 дней",
          export: "Снимок CSV + HTML · 24 ч",
          premium: "Premium · 30 дней · 5 авторов и 5 экспортов",
        }
      : {
          history: "Up to 100 posts · 24h",
          day: "All profiles and comments · 24h",
          watch: "Telegram alerts · 30 days",
          export: "CSV + HTML snapshot · 24h",
          premium: "Premium · 30 days · 5 authors and 5 exports",
        };
  return `<div id="store-toolbar" style="display:flex;flex-wrap:wrap;gap:8px;margin:12px 0">
<button class="btn-sharp" onclick="shopOpen('prices')">${lang === "ru" ? "Тарифы" : "Pricing"}</button>
<button class="btn-sharp" onclick="shopOpen('watch')">${lang === "ru" ? "Следить в Telegram" : "Telegram alerts"}</button>
<button class="btn-sharp" onclick="shopOpen('export')">${lang === "ru" ? "Скачать" : "Download"}</button>
<button class="btn-sharp" onclick="shopOpen('account')">${lang === "ru" ? "Мои покупки" : "My purchases"}</button></div>
<dialog id="store-panel" style="margin:auto;width:min(420px,90vw);border:1px solid #8886;border-radius:20px;padding:20px;color:CanvasText;background:Canvas;max-height:85vh;overflow:auto;overflow-wrap:anywhere">
<button style="float:right;cursor:pointer" onclick="this.parentNode.close()" aria-label="Close">✕</button><h3>Threads Viewer</h3><div id="store-body"></div></dialog>
<script>
(function(){
const author=${JSON.stringify(author).replaceAll("<", "\\u003c")},lang=${JSON.stringify(lang)},names=${JSON.stringify(names)},terms=${JSON.stringify(catalog)}
const tr=(a,b)=>lang==='ru'?a:b
const modal=document.getElementById('store-panel'),body=document.getElementById('store-body')
const premiumCount=v=>v.plans.some(p=>p.product==="premium")
const when=v=>new Date(v).toLocaleString(lang)
function line(txt){const e=document.createElement('p');e.textContent=txt;body.appendChild(e);return e}
function button(txt,fn){
 const b=document.createElement('button');b.className='btn-sharp';b.style.cssText='display:block;width:100%;margin:8px 0;white-space:normal;height:auto;padding:10px'
 b.textContent=txt;b.onclick=async()=>{b.disabled=true;try{await fn()}catch(err){line(err.message)}finally{b.disabled=false}};body.appendChild(b)
}
async function call(action,data={}){
 const r=await fetch('/store/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({author,lang,action,...data})})
 const v=await r.json()
 if(!v.ok)throw Error(({short:tr('Пока нет подтверждённых постов сверх ${COMMERCE_POLICY.freePosts}','No confirmed posts beyond ${COMMERCE_POLICY.freePosts}'),refresh_profile:tr('Обновите профиль и повторите','Refresh the profile first'),code:tr('Неверный код или ссылка истекла','Incorrect code or expired link'),pending:tr('Счёт уже создан','Invoice already created'),limit:tr('Лимит исчерпан','Limit reached'),already_active:tr('Уже оплачено','Already active')})[v.error]||tr('Действие недоступно. Проверьте покупки.','Unavailable. Check your purchases.'))
 return v
}
let initializing
window.shopInit=()=>initializing||(initializing=call('init').then(v=>{if(v.recovery)sessionStorage.setItem('storeRecovery',v.recovery)}).catch(e=>{initializing=null;throw e}))
window.shopOpen=async function(mode,retry){
 if(!modal.open)modal.showModal()
 body.replaceChildren();line(tr('Загрузка…','Loading…'))
 try{
 await window.shopInit()
 const v=await call('status')
 body.replaceChildren()
 const recovery=sessionStorage.getItem('storeRecovery')
 if(recovery){line(tr('Сохраните секретный код восстановления перед оплатой. Не отправляйте его никому.','Save this private recovery code before paying. Never share it.'));line(recovery);button(tr('Код сохранён','Saved'),()=>{sessionStorage.removeItem('storeRecovery');return shopOpen(mode,retry)})}
 if(mode==='comments')line(tr('Бесплатно доступны 3 ветки за 24 часа. Уже открытые можно читать повторно.','Read 3 threads free every 24 hours. Previously opened threads remain available.'))
 if(mode==='history')line(tr('Бесплатные ${COMMERCE_POLICY.freePosts} постов прочитаны. История открывает до 100 доступных публикаций этого автора.','You reached ${COMMERCE_POLICY.freePosts} free posts. History unlocks up to 100 available posts by this author.'))
 if(retry)line(tr('Лимит обновится ','Limit resets ')+when(retry))
 const premium=v.plans.some(p=>p.product==='premium')
 if(mode==='account'){
 if(premiumCount(v))line(tr('Осталось экспортов: ','Exports left: ')+Math.max(0,5-(v.exportsUsed||0)))
 for(const p of v.plans)line(names[p.product]+' '+(p.author_id||'')+' · '+when(p.expires_at))
 for(const o of v.orders)line(when(o.created_at)+' · '+names[o.product]+' · '+o.status)
 for(const x of v.files)for(const format of ['csv','html'])button('@'+x.author+' · '+format.toUpperCase()+' · '+when(x.expires),()=>location.assign('/store/download?id='+encodeURIComponent(x.id)+'&format='+format+'&lang='+lang))
 for(const s of v.subs){
 button('@'+s.author+' · '+(s.paused?tr('Возобновить','Resume'):tr('Пауза','Pause')),async()=>{await call(s.paused?'resume':'pause',{author:s.author});await shopOpen(mode)})
 if(s.product==='premium')button(tr('Освободить слот @','Free slot @')+s.author,async()=>{if(confirm(tr('Отключить уведомления?','Stop alerts?'))){await call('remove',{author:s.author});await shopOpen(mode)}})
 }
 button(tr('Восстановить покупки','Restore purchases'),async()=>{const code=prompt(tr('Код восстановления','Recovery code'));if(code){const data=await call('recover',{code});sessionStorage.setItem('storeRecovery',data.recovery);await shopOpen('account')}})
 button(tr('Поддержка · /paysupport','Support · /paysupport'),()=>window.open('https://t.me/threadsreaderbot','_blank','noopener'))
 }
 if(mode==='watch'){
 line('@'+author+' · '+tr('Проверяем публичные посты примерно раз в 6 часов. Новые посты приходят в личный чат.','Public posts checked about every 6 hours. New posts arrive in your private chat.'))
 }
 if(!v.linked&&(((mode==='watch'||mode==='prices')&&(premium||v.active.includes('watch')))||Object.keys(v.stars).length)){
 const key='watch:'+author
 button(tr('Подключить Telegram','Connect Telegram'),async()=>{const link=await call('link',{product:'watch'});sessionStorage.setItem(key,link.startParameter);location.assign('https://t.me/threadsreaderbot?start='+link.startParameter)})
 if(sessionStorage.getItem(key))button(tr('Ввести код из бота','Enter bot code'),async()=>{const code=prompt('Telegram');if(code){await call('confirm',{code,token:sessionStorage.getItem(key)});sessionStorage.removeItem(key);await shopOpen(mode)}})
 }
 if(mode==='export')line(tr('В текущей копии постов: ','Posts in the current snapshot: ')+(v.count||0))
 if(mode==='export')line(tr('До 100 доступных постов из текущей копии. Без медиафайлов.','Up to 100 available posts in the current snapshot. No media files.'))
 line(tr('Разовая оплата, без автопродления.','One-time payment. No automatic renewal.'))
 if(mode==='prices'&&v.count<=${COMMERCE_POLICY.freePosts})line(tr('История доступна, когда найдено больше ${COMMERCE_POLICY.freePosts} постов.','History becomes available once more than ${COMMERCE_POLICY.freePosts} posts are found.'))
 const list=mode==='prices'?['history','day','premium','export','watch']:mode==='history'?['history','day','premium']:mode==='comments'?['day','premium']:mode==='account'?['day','premium']:[mode]
 for(const p of list){
 if(p==='history'&&!(v.count>${COMMERCE_POLICY.freePosts}))continue
 if(premium&&['export','watch'].includes(p)&&(p!=='watch'||v.linked))button(tr('Использовать Premium','Use Premium'),async()=>{await call('use',{product:p});await shopOpen('account')})
 if(premium||!v.active.includes(p)||v.plans.some(x=>x.product===p&&(!x.author_id||x.author_id===author)||p==='history'&&x.product==='day'))continue
 call('metric',{product:p,event:'view'}).catch(()=>{})
 for(const method of ['web','stars']){
 if(method==='web'&&!v.web.includes(p)||method==='stars'&&!v.stars[p])continue
 const label=names[p]+' · '+(method==='web'?terms[p].amountMinor/100+tr(' ₽',' RUB'):v.stars[p]+' Stars')
 if((p==='watch'||method==='stars')&&!v.linked){line(label);continue}
 button(label,async()=>{
 if(sessionStorage.getItem('storeRecovery'))return line(tr('Сначала сохраните код','Save the recovery code first'))
 if(!confirm(label+(terms[p].authorBound?' @'+author:'')))return
 call('metric',{product:p,event:'click'}).catch(()=>{})
 const r=await call('buy',{product:p,method});if(r.sent)line(tr('Счёт отправлен в Telegram','Invoice sent to Telegram'));else location.assign(r.url)
 })
 }
 }
 if(mode!=='account')button(tr('Мои покупки','My purchases'),()=>shopOpen('account'))
 }catch(err){line(err.message)}
}
if(location.search.includes('purchases=1'))shopOpen('account')
})()
</script>`;
}
