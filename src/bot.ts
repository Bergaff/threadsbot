import {behaviorSummary} from "./behavior";
import {realOwner,salesSummary} from "./storeFunnel";
import {budgetReport} from "./browserBudget";
import {readExtras,telegramPlan} from "./storeReading";
import {watchBot} from "./storeWatch";
import { commentToken, commentCacheUsable, classifyCommentCache, commentCacheTtl, type CommentCacheEntry } from "./commentCache";
import { formatRequestSummary, newBotMetric, writeRequestMetric } from "./experimentMetrics";
import { formatBrowserBreakdown, formatBrowserLifecycle } from "./browserMetrics";
import { adminIds, isAdmin, LIMITS, type Env } from "./config";
import { Database } from "./db";
import { LANGUAGE_NAMES, languages, text } from "./i18n";
import { diagnoseAccountCookies, normalizeCookiesJson, parseThreadsUsername } from "./cookies";
import { getMaintenance, syncMaintenance } from "./maintenance";
import { fetchComments, fetchCommentsByCode, fetchPosts, fetchProfileWithPosts, probeAccount, resetAccountStatuses, type Comment, type Post, type CommentsResult } from "./threads";
import { mergeIntoWebProfile, pickBotPosts, postRefByNumber } from "./botPosts";
import { isChatUnavailable, kb, Telegram, type CallbackQuery, type TelegramUpdate, type TgMessage } from "./telegram";
import { createAuthToken } from "./auth";
import { siteProfileButton } from "./siteLinks";
import { createJhpayPayment } from "./payment";
import { PLANS, planByDays, parseBuyPayload, parseDonatePayload, planDuration, donationByRub, type Donation, type Plan } from "./plans";

const esc=(v:unknown)=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const fmtDate=(d:Date)=>`${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}.${d.getUTCFullYear()}`;

export function formatPaymentSummary(p: {stars:number;usdt:number;kassaRub:number;rollyRub:number;rollyEur:number;otherRolly:number}|null): string {
 if(!p)return "Платежи за 24 ч: данные недоступны";
 return `Записанные оплаты за 24 ч: ${p.stars} Stars | ${p.usdt.toFixed(2)} USDT | RuKassa: ${p.kassaRub.toFixed(2)} ₽ | RollyPay: ${p.rollyRub.toFixed(2)} ₽ / ${p.rollyEur.toFixed(2)} €${p.otherRolly ? ` | других валют: ${p.otherRolly} платежей` : ""}\nУчитываются подписки и пожертвования бота, платежи RollyPay (включая рекламу). RollyPay — по последнему статусу за 24 ч, тесты исключены; без конвертации и комиссий. Исторические возвраты бота могут не учитываться.`;
}

export class Bot {
 private db:Database; private tg:Telegram;
 constructor(private env:Env){this.db=new Database(env);this.tg=new Telegram(env.TELEGRAM_TOKEN)}
 private async lang(uid:number){return this.db.getLang(uid)}
 private async removeButtons(cid:number){const id=Number(await this.db.state(cid,"last_button"));if(id){await this.tg.editMarkup(cid,id).catch(()=>{});await this.db.clearState(cid,"last_button")}}
 private async buttons(cid:number,value:string,keyboard:ReturnType<typeof kb>){await this.removeButtons(cid);const msg=await this.tg.sendMessage(cid,value,keyboard);await this.db.setState(cid,"last_button",String(msg.message_id))}
 private async sitePlan(uid:number){
   return this.env.STORE_ENABLED==="1"?telegramPlan(this.env.DB,uid):null;
 }
 private async access(uid:number,reading=false){
   const lang=await this.lang(uid),plan=await this.sitePlan(uid);
   if(isAdmin(this.env,uid)||await this.db.hasSubscription(uid)||plan?.product==="premium"||plan?.product==="day"||(reading&&plan?.product==="history"))return{ok:true,note:"",kind:"ok"};const u=await this.db.usage(uid);if(u.monthly>=LIMITS.freeMonthly)return{ok:false,note:text("monthly_limit_reached",lang),kind:"month_limit"};if(u.daily>=LIMITS.freeDaily)return{ok:false,note:text("daily_limit_reached",lang,{limit:LIMITS.freeDaily}),kind:"day_limit"};return{ok:true,note:text("free_limit",lang,{daily:LIMITS.freeDaily-u.daily,monthly:LIMITS.freeMonthly-u.monthly}),kind:"ok"}}
 /** Заглушка «технические неполадки» (pr87): все cookies мертвы или включена вручную. Админов не останавливаем. */
 private async maintenanceStop(cid:number,lang:string,uid:number):Promise<boolean>{if(isAdmin(this.env,uid))return false;const m=await getMaintenance(this.env).catch(()=>null);if(!m?.on)return false;await this.tg.sendMessage(cid,text("all_dead",lang as any));return true}
 private async alert(value:string){for(const id of adminIds(this.env))await this.tg.sendMessage(id,`🚨 <b>ALERT</b>\n\n${esc(value)}`).catch(()=>{})}

 async update(update:TelegramUpdate){if(this.env.STORE_ENABLED==="1" && await watchBot(this.env,update,this.tg))return;if(update.pre_checkout_query){await this.tg.answerPreCheckoutQuery(update.pre_checkout_query.id);return}if(update.callback_query){await this.callback(update.callback_query);return}if(update.message)await this.message(update.message)}
 private async message(m:TgMessage){if(!m.from)return;const uid=m.from.id,cid=m.chat.id,raw=(m.text||m.caption||"").trim();if(await this.db.isBanned(uid))return;this.tg.sendChatAction(cid,"typing").catch(()=>{});
  if(m.successful_payment&&String(m.successful_payment.invoice_payload||"").startsWith("don_")){
    // Пожертвование: подписку НЕ активируем, только благодарим
    await this.db.logEvent(uid,"donation",`stars:${m.successful_payment.total_amount}`);
    const lang=await this.lang(uid);
    await this.tg.sendMessage(cid,lang==="en"?"💛 <b>Thank you for supporting the project!</b>":"💛 <b>Спасибо, что поддержали проект!</b>");
    await this.notifyAdminsDonation(uid,`${m.successful_payment.total_amount} ⭐`);
    return;
  }
  if(m.successful_payment){
    const plan = starsPlanFor(m.successful_payment.invoice_payload || "", m.successful_payment.total_amount);
    if(!plan){
      await this.alert(`Stars-платёж без тарифа: uid ${uid}, payload ${m.successful_payment.invoice_payload}, amount ${m.successful_payment.total_amount}`);
      await this.tg.sendMessage(cid,"⚠️ Оплата получена, но тариф не распознан. Поддержка уже уведомлена и активирует подписку вручную.");
      return;
    }
    const exp=await this.db.activate(uid,"stars",m.successful_payment.total_amount, plan.days);
    await this.db.logEvent(uid,"subscribe",`stars:${plan.days}d`);
    await this.tg.sendMessage(cid,`🎉 <b>${text("paid",await this.lang(uid))}!</b> ${text("until",await this.lang(uid))} ${fmtDate(exp)}`);
    await this.webLink(m).catch(()=>{});
    const author=m.successful_payment.invoice_payload?.match(/^sub_\d+_\d+:([a-z0-9._]{2,30})$/i)?.[1];
    if(author&&cid===uid)await this.offerAuthorAlerts(uid,author).catch(()=>console.warn("Could not offer author alerts"));
    return;
  }
  // Платёжная поддержка доступна даже когда пользователь находится в другом диалоге поддержки.
  if(/^\/paysupport(?:@\w+)?(?:\s|$)/i.test(raw)){await this.paySupport(m);return}
  if(m.reply_to_message?.from?.is_bot){
    if(await this.db.state(uid,"waiting_support")==="payment"){await this.supportInput(m,"payment");return}
    await this.replyComments(m);return
  }
  const waiting=await this.db.state(uid,"waiting_support");if(waiting){await this.supportInput(m,waiting);return}
  const adminReply=await this.db.state(uid,"admin_reply");if(adminReply&&isAdmin(this.env,uid)){await this.adminReply(m,Number(adminReply));return}
  if(m.document){await this.handleDocument(m);return}
  if(raw.startsWith("/")){const [command]=raw.split(/\s+/);switch(command.split("@")[0]){case"/start":return this.start(m);case"/language":return this.language(m);case"/help":return this.help(m);case"/terms":return this.terms(m);case"/subscribe":return this.subscribe(m);case"/status":return this.status(m);case"/web":return this.webLink(m);case"/track":return this.track(m);case"/untrack":return this.untrack(m);case"/tracks":return this.tracksList(m);case"/support":return this.support(m);case"/admin":return this.admin(m);case"/report":return this.report(m);case"/ban":return this.ban(m,true);case"/unban":return this.ban(m,false);case"/accounts":return this.accountsList(m);case"/account_check":return this.accountCheck(m);case"/account_del":return this.accountDelete(m);case"/account_export":return this.accountExport(m);case"/diag":return this.diag(m);default:return}}
  if(isAdmin(this.env,uid)&&/^\d+\s+.+/s.test(raw)){const match=raw.match(/^(\d+)\s+(.+)$/s)!;await this.answerTicket(cid,Number(match[1]),match[2]);return}
  await this.username(m,raw);
 }
 private async offerAuthorAlerts(uid:number,author:string){
    const en=(await this.lang(uid))==="en";
    await this.tg.sendMessage(uid,en
      ? `Get new public posts by <b>@${esc(author)}</b> here? This won’t follow the author on Threads. Manage alerts with /tracks.`
      : `Получать здесь новые публичные посты <b>@${esc(author)}</b>? Ваш аккаунт в Threads не будет подписан на автора. Управление уведомлениями — /tracks.`,
      kb([[{text:(en?"Enable alerts for @":"Включить уведомления для @")+author,callback_data:"alerts:"+author}]]));
 }
 private async subscriptionPlans(uid:number,cid:number,author?:string){
    const lang=await this.lang(uid);
    const isEn = lang==="en";
    const title = author ? (isEn
      ? `<b>Telegram alerts for @${esc(author)}</b>\n\nChoose a bot plan in Stars. After payment, tap “Enable alerts” to receive new public posts here. Your Threads account won’t follow this author. The plan also works on the linked website.`
      : `<b>Уведомления о новых постах @${esc(author)} в Telegram</b>\n\nВыберите тариф бота за звёзды. После оплаты нажмите «Включить уведомления», чтобы получать сюда новые публичные посты. Ваш аккаунт в Threads не будет подписан на автора. Тариф действует и на привязанном сайте.`)
      : isEn ? "Choose a subscription in Telegram Stars. Also works on the linked website." : "Выберите подписку за Telegram Stars. Действует и на привязанном сайте.";
    const siteUrl = this.env.SITE_URL || "https://threadsviewer.online";
    const rows = PLANS.map((p) => [
      {text: `${planDuration(p, isEn ? "en" : "ru")} — ${p.stars} ⭐`, callback_data:`sub:stars:${p.days}`+(author?":"+author:"")},
    ]);
    await this.buttons(cid, title, kb([
      ...rows,
      [{text: isEn ? `📄 Terms & Refund Policy` : `📄 Оферта и условия возврата`, url: `${siteUrl}/terms`}],
    ]));
    return;
  }
 private async start(m:TgMessage){const uid=m.from!.id,cid=m.chat.id;const payload=((m.text||"").trim().split(/\s+/)[1]||"");
 // Telegram start parameters cannot contain a dot. Threads names cannot
 // contain a hyphen, so this also accepts old plain handles from cached pages.
 const profile=payload.match(/^(view|track|sub)_([a-z0-9._-]{2,30})$/i);
 if(payload==="subscribe"||profile){
   if(!await this.db.hasLang(uid)){
     const language=(m.from!.language_code||"ru").slice(0,2);
     await this.db.setLang(uid,languages.includes(language as any)?language:"en");
   }
   const target=profile?.[2].replaceAll("-",".");
   if(profile?.[1]==="view"&&target)return this.username(m,target);
   if(profile?.[1]==="track"&&target)return this.track(m,target);
   if((await this.db.subscription(uid))?.active || (cid===uid&&(await this.sitePlan(uid))?.product==="premium")){
     if(target&&cid===uid)return this.offerAuthorAlerts(uid,target);
     return this.subscribe(m);
   }
   return this.subscriptionPlans(uid,cid,cid===uid?target:undefined);
 }
 if(payload==="web_adfree"||payload==="adfree"){await this.webLink(m);return}if(payload==="ads"){await this.adsRequest(m);return}const don=parseDonatePayload(payload);if(don){if(don.method==="crypto")await this.cryptoDonate(cid,uid,don.donation);else await this.starsDonate(cid,uid,don.donation);return}const buy=parseBuyPayload(payload);if(buy){await this.starsInvoice(cid,uid,buy.plan);return}if(!await this.db.hasLang(uid)){let lang=(m.from!.language_code||"ru").slice(0,2);if(!languages.includes(lang as any))lang="en";await this.db.setLang(uid,lang);await this.tg.sendMessage(cid,"🌍 Выберите язык / Select language / Sprache wählen:",this.languageKb());return}const [lang,sub,u]=await Promise.all([this.lang(uid),this.db.subscription(uid),this.db.usage(uid)]);const plan=uid===cid?await this.sitePlan(uid):null;
 const status=plan?(plan.product==="history"?"Mini":plan.product==="day"?(lang==="en"?"Day pass":"Сутки"):"Premium")+" · /status":sub?.active?text("subscription_active",lang,{days:Number(sub.days_left)}):text("free_limit",lang,{daily:Math.max(0,LIMITS.freeDaily-u.daily),monthly:Math.max(0,LIMITS.freeMonthly-u.monthly)});await this.buttons(cid,text("welcome",lang,{status}),kb([[{text:text("subscribe",lang),callback_data:"sub:choose"}]]));this.db.logEvent(uid,"start").catch(()=>{})}
 private languageKb(){return kb([[{text:LANGUAGE_NAMES.ru,callback_data:"set_lang:ru"},{text:LANGUAGE_NAMES.en,callback_data:"set_lang:en"}],[{text:LANGUAGE_NAMES.de,callback_data:"set_lang:de"},{text:LANGUAGE_NAMES.es,callback_data:"set_lang:es"}],[{text:LANGUAGE_NAMES.pt,callback_data:"set_lang:pt"}]])}
 private async language(m:TgMessage){await this.tg.sendMessage(m.chat.id,text("select_language",await this.lang(m.from!.id)),this.languageKb());this.removeButtons(m.chat.id).catch(()=>{})}
 private async help(m:TgMessage){let value=text("help",await this.lang(m.from!.id));if(isAdmin(this.env,m.from!.id))value+="\n\n🔐 /admin\n🧭 /diag\n📂 /accounts\n🩺 /account_check\n🗑 /account_del имя\n📦 /account_export имя\n➕ Пришли JSON файл (подпись = имя аккаунта) — добавить";await this.tg.sendMessage(m.chat.id,value);this.removeButtons(m.chat.id).catch(()=>{})}
 private async terms(m:TgMessage){
   const lang = await this.lang(m.from!.id);
   const siteUrl = this.env.SITE_URL || "https://threadsviewer.online";
   const isEn = lang === "en";
   await this.buttons(
     m.chat.id,
     text("terms", lang),
     kb([
       [{ text: isEn ? "📄 Full Terms & Tariffs" : "📄 Полная оферта и тарифы на сайте", url: `${siteUrl}/terms` }],
       [{ text: isEn ? "🔒 Privacy Policy" : "🔒 Политика конфиденциальности", url: `${siteUrl}/privacy` }],
       [{ text: isEn ? "💬 Contact Support" : "💬 Служба поддержки", callback_data: "sup:write:question" }]
     ])
   );
 }
 private async acquireLock(cid:number,lang:string):Promise<boolean>{const lock=await this.db.state(cid,"fetch_lock");if(lock&&Date.now()-Number(lock)<180_000){await this.tg.sendMessage(cid,text("please_wait",lang));return false}await this.db.setState(cid,"fetch_lock",String(Date.now()));return true}
 private async subscribe(m:TgMessage){const uid=m.from!.id,cid=m.chat.id,lang=await this.lang(uid),sub=await this.db.subscription(uid);if(!sub?.active&&cid===uid&&(await this.sitePlan(uid))?.product==="premium")return this.status(m);if(sub?.active){await this.buttons(cid,`✅ ${text("until",lang)} ${String(sub.expires_at).slice(0,10)} (${sub.days_left} ${text("days",lang)})`,kb([[{text:`🔄 ${text("renew",lang)}`,callback_data:"sub:choose"}]]));return}const u=await this.db.usage(uid);const title=lang==="en"?`📱 <b>Premium Subscription</b>\n\n⚡ Unlimited post reading & media viewer\n⚡ Anonymous creator tracking (/track)\n⚡ Ad-free web mirror (threadsviewer.online)\n\n🆓 Free requests left today: ${Math.max(0,LIMITS.freeDaily-u.daily)}`:`📱 <b>Премиум подписка</b>\n\n⚡ Безлимитное чтение постов и медиа\n⚡ Анонимный мониторинг авторов (/track)\n⚡ Веб-зеркало без рекламы (threadsviewer.online)\n\n🆓 Осталось бесплатных запросов на сегодня: ${Math.max(0,LIMITS.freeDaily-u.daily)}`;await this.buttons(cid,title,kb([[{text:`💳 ${text("subscribe",lang)}`,callback_data:"sub:choose"}]]));}
 private async status(m:TgMessage){const uid=m.from!.id,lang=await this.lang(uid),sub=await this.db.subscription(uid);const plan=await this.sitePlan(uid);
 if(plan&&m.chat.id===uid){
   const en=lang==="en",mini=plan.product==="history";
   const label=mini?(en?"Mini":"Мини"):plan.product==="day"?(en?"Day pass":"Сутки"):"Premium";
   const r=mini?(await readExtras(this.env.DB,plan.owner_id)).reading:null;
   await this.tg.sendMessage(uid,label+(en?" · website and bot until ":" · сайт и бот до ")+plan.expires_at.slice(0,16).replace("T"," ")+" UTC"+
     (r?(en?"\nExtra text posts left: ":"\nДополнительных текстовых постов осталось: ")+r.paid+(en?" · free: ":" · бесплатно: ")+r.free:"")+
     (plan.product==="premium"?"\n/tracks":""));
   if(!sub?.active)return;
 }
 if(!plan&&m.chat.id===uid&&this.env.STORE_ENABLED==="1"){
   const watch=await this.env.DB.prepare("SELECT f.author,f.expires_at FROM store_following f JOIN store_active e ON e.id=f.entitlement WHERE f.uid=? AND e.product='watch'").bind(uid).all<{author:string;expires_at:string}>();
   if(watch.results.length){
     await this.tg.sendMessage(uid,(lang==="en"?"Telegram alerts":"Уведомления")+" · /tracks\n"+watch.results.map(w=>"@"+esc(w.author)+" · "+w.expires_at.slice(0,10)).join("\n"));
     if(!sub?.active)return;
   }
 }
 if(sub?.active)await this.tg.sendMessage(m.chat.id,`✅ <b>${text("active",lang)}</b> ${text("until",lang)} ${String(sub.expires_at).slice(0,10)} (${sub.days_left} ${text("days",lang)})\n/web — персональная ссылка на сайт`);else{const u=await this.db.usage(uid);await this.tg.sendMessage(m.chat.id,`❌ <b>${text("no_sub_short",lang)}</b>\n🆓 ${text("left_today",lang)}: ${Math.max(0,LIMITS.freeDaily-u.daily)}\n/subscribe\n/web — привязать сайт`)}}
 private async webLink(m:TgMessage){const uid=m.from!.id,cid=m.chat.id,lang=await this.lang(uid),sub=await this.db.subscription(uid);const sitePlan=uid===cid&&!sub?.active?await this.sitePlan(uid):null;
 if(sitePlan){
   await this.status(m);
   await this.buttons(uid,lang==="en"?"Use the browser linked in My purchases. On another device, restore purchases with your recovery code.":"Откройте сайт в привязанном браузере. На другом устройстве восстановите покупки по коду.",kb([[{text:"Threads Viewer",url:this.env.SITE_URL||"https://threadsviewer.online"}]]));
   return;
 }
 const token=await createAuthToken(uid,this.env.SITE_AUTH_SECRET||this.env.WEBHOOK_SECRET);const siteBase=this.env.SITE_URL||"https://threadsviewer.online";const link=`${siteBase}/?auth=${token}`;if(sub?.active){await this.buttons(cid,`⭐ <b>${lang==="en"?"Web Viewer: Ad-Free Premium":"Веб-зеркало: Премиум без рекламы"}</b>\n\n${lang==="en"?"Your subscription is active until":"Ваша подписка активна до"} ${String(sub.expires_at).slice(0,10)} (${sub.days_left} ${text("days",lang)}).\n\n${lang==="en"?"Open the website with this auth token to disable all ads:":"Откройте сайт с этим токеном для отключения рекламы:"}\n\n<code>?auth=${token}</code>`,kb([[{text:lang==="en"?"🌐 Open site (no ads)":"🌐 Открыть сайт без рекламы",url:link}]]));}else{await this.buttons(cid,`🌐 <b>${lang==="en"?"Web Viewer Sync":"Синхронизация с веб-зеркалом"}</b>\n\n${lang==="en"?"Your personal auth token for the site:":"Ваш токен для авторизации на сайте:"}\n<code>?auth=${token}</code>\n\n${lang==="en"?"Subscribe via /subscribe to get unlimited bot access AND disable all ads on the website!":"Оформите подписку через /subscribe, чтобы снять лимиты в боте И отключить рекламу на сайте!"}`,kb([[{text:lang==="en"?"💳 Subscribe":"💳 Оформить подписку",callback_data:"sub:choose"}],[{text:lang==="en"?"🌐 Open website":"🌐 Открыть сайт",url:link}]]));}}
 private async track(m:TgMessage,explicitTarget?:string){const uid=m.from!.id,cid=m.chat.id,lang=await this.lang(uid);const raw=explicitTarget||(m.text||"").replace(/^\/track(@\w+)?/i,"").trim();if(!raw){await this.tg.sendMessage(cid,lang==="en"?"Send <code>/track @username</code> to enable anonymous monitoring of new posts.\n\nYour tracked creators: /tracks":"Отправьте <code>/track @username</code>, чтобы включить анонимный мониторинг новых постов.\n\nСписок отслеживаемых: /tracks");return}const target=parseThreadsUsername(raw);if(!target){await this.tg.sendMessage(cid,lang==="en"?"Invalid Threads username.":"Некорректный username автора.");return}const res=await this.db.addTrack(uid,target);if(!res.ok){if(res.error==="free_limit"){await this.buttons(cid,lang==="en"?"[PRO] <b>Anonymous Creator Tracking</b>\n\nTracking new posts without following is available on the Premium plan.\n\nSubscribe via /subscribe to track up to 5 creators and get notified of new posts in Telegram!":"[PRO] <b>Анонимный мониторинг авторов</b>\n\nОтслеживание новых постов без подписки на автора доступно на тарифе Премиум.\n\nОформите подписку через /subscribe, чтобы отслеживать до 5 авторов и получать их посты в Telegram!",kb([[{text:text("subscribe",lang),callback_data:"sub:choose"}]]));}else{await this.tg.sendMessage(cid,lang==="en"?`Limit reached: you are already tracking ${res.count}/${res.max} creators.\nUse <code>/untrack @username</code> to remove one.`:`Достигнут лимит: вы уже отслеживаете ${res.count}/${res.max} авторов.\nИспользуйте <code>/untrack @username</code>, чтобы удалить автора.`);}return}await this.tg.sendMessage(cid,lang==="en"?`[+] Tracking enabled for <b>@${esc(target)}</b>!\n\nAs soon as a new post is published, the bot will deliver it here.\nActive tracks: ${res.count}/${res.max}.\n\nList: /tracks\nStop tracking: <code>/untrack @${esc(target)}</code>`:`[+] Анонимный мониторинг для <b>@${esc(target)}</b> активирован!\n\nКак только появится новый пост, бот пришлет его вам сюда.\nОтслеживается: ${res.count}/${res.max}.\n\nСписок: /tracks\nОтписаться: <code>/untrack @${esc(target)}</code>`);}
 private async untrack(m:TgMessage){const uid=m.from!.id,cid=m.chat.id,lang=await this.lang(uid);const raw=(m.text||"").replace(/^\/untrack(@\w+)?/i,"").trim();const target=parseThreadsUsername(raw);if(!target){await this.tg.sendMessage(cid,lang==="en"?"Send: <code>/untrack @username</code>":"Отправьте: <code>/untrack @username</code>");return}const removed=await this.db.removeTrack(uid,target);await this.tg.sendMessage(cid,removed?(lang==="en"?`[-] Stopped tracking @${esc(target)}.`:`[-] Мониторинг @${esc(target)} отключен.`):(lang==="en"?`@${esc(target)} was not in your tracking list.`:`@${esc(target)} не найден в вашем списке отслеживания.`));}
 private async tracksList(m:TgMessage){const uid=m.from!.id,cid=m.chat.id,lang=await this.lang(uid);const sub=await this.db.subscription(uid);const max=sub?.active?5:0;const list=await this.db.getUserTracks(uid);if(!list.length){await this.tg.sendMessage(cid,lang==="en"?`You are not tracking any creators yet (${list.length}/${max}).\n\nAdd one: <code>/track @username</code>`:`У вас пока нет отслеживаемых авторов (${list.length}/${max}).\n\nДобавить: <code>/track @username</code>`);return}const items=list.map(u=>`• @${esc(u)} (<code>/untrack @${esc(u)}</code>)`).join("\n");await this.tg.sendMessage(cid,lang==="en"?`<b>Your tracked creators (${list.length}/${max}):</b>\n\n${items}\n\nAdd: <code>/track @username</code>`:`<b>Ваши анонимные подписки (${list.length}/${max}):</b>\n\n${items}\n\nДобавить: <code>/track @username</code>`);}
 private async paySupport(m:TgMessage){
  const uid=m.from!.id,lang=await this.lang(uid);
  if(m.chat.id!==uid){await this.tg.sendMessage(m.chat.id,text("payment_support_private",lang));return}
  await this.db.setState(uid,"waiting_support","payment");
  await this.tg.sendMessage(m.chat.id,text("payment_support_prompt",lang),kb([[{text:text("payment_support_cancel",lang),callback_data:"sup:cancel"}]]));
 }
 private async support(m:TgMessage){const lang=await this.lang(m.from!.id);await this.buttons(m.chat.id,`<b>${text("support_title",lang)}</b>\n\n• ${text("ask_question",lang)}\n• ${text("suggest_idea",lang)}\n\n${text("choose",lang)} 👇`,kb([[{text:`❓ ${text("question",lang)}`,callback_data:"sup:write:question"}],[{text:`💡 ${text("suggestion",lang)}`,callback_data:"sup:write:suggestion"}],[{text:`📋 ${text("my_tickets",lang)}`,callback_data:"sup:my"}]]))}
 private async supportInput(m:TgMessage,type:string){
 if(type==="payment"&&m.chat.id!==m.from!.id){await this.tg.sendMessage(m.chat.id,text("payment_support_private",await this.lang(m.from!.id)));return}
 const value=(m.text||m.caption||"").trim();if(!value){await this.tg.sendMessage(m.chat.id,type==="payment"?text("payment_support_empty",await this.lang(m.from!.id)):"❌ Сообщение не может быть пустым.");return}if(type!=="payment")await this.db.clearState(m.from!.id,"waiting_support");
   // pr107: с рекламной заглушки сайта в бот приходят люди, которые хотят просто посмотреть профиль, и пишут ник.
   // Ник или ссылка на Threads вместо заявки - показываем посты, а не создаём «РЕКЛАМУ» админу.
   if(type==="ads"&&!/\s/.test(value)&&parseThreadsUsername(value)){await this.username(m,value);return}
const id=await this.db.createTicket(m.from!.id,m.from!.username||String(m.from!.id),value,type);if(type==="payment")await this.db.clearState(m.from!.id,"waiting_support");await this.db.logEvent(m.from!.id,"ticket",type).catch(()=>{});const lang=await this.lang(m.from!.id),label=text(type==="payment"?"payment_support_title":type==="suggestion"?"suggestion":"question",lang);await this.tg.sendMessage(m.chat.id,`✅ <b>${label} #${id}</b>\n\n${type==="payment"?text("payment_support_received",lang):"Ваше обращение принято. Спасибо!"}`);for(const aid of adminIds(this.env))await this.tg.sendMessage(aid,`🆘 ${type==="payment"?"💳 ОПЛАТА":type==="suggestion"?"💡":type==="ads"?"📣 РЕКЛАМА":"❓"} <b>#${id}</b>\n👤 @${esc(m.from!.username||m.from!.id)} (<code>${m.from!.id}</code>)\n📝 ${esc(value.slice(0,500))}`,kb([[{text:"💬 Reply",callback_data:`ticket:reply:${id}`},{text:"✅ Закрыть без ответа",callback_data:`ticket:close:${id}`}]] )).catch(()=>{})}
 private async adminReply(m:TgMessage,id:number){await this.db.clearState(m.from!.id,"admin_reply");await this.answerTicket(m.chat.id,id,(m.text||m.caption||"").trim())}
 private async answerTicket(cid:number,id:number,answer:string){const ticket=await this.db.ticket(id);if(!ticket){await this.tg.sendMessage(cid,"❌ Ticket not found.");return}if(!answer){await this.tg.sendMessage(cid,"❌ Empty answer.");return}await this.db.answerTicket(id,answer);await this.tg.sendMessage(Number(ticket.user_id),`💬 <b>Reply to #${id}</b>\n\n${esc(answer)}`).catch(()=>{});await this.tg.sendMessage(cid,`✅ Reply #${id} sent.`)}
 private async ban(m:TgMessage,enabled:boolean){if(!isAdmin(this.env,m.from!.id))return;const p=(m.text||"").split(/\s+/,3),uid=Number(p[1]);if(!Number.isFinite(uid)){await this.tg.sendMessage(m.chat.id,`<code>/${enabled?'ban':'unban'} ID</code>`);return}if(enabled)await this.db.ban(uid,p[2]||"ban");else await this.db.unban(uid);await this.tg.sendMessage(m.chat.id,`${enabled?'🚫':'✅'} ${uid} ${enabled?'banned':'unbanned'}`)}
 private adminKb(open:number){return kb([[{text:"📋 Full report",callback_data:"adm:report"},{text:"🧪 Accounts",callback_data:"adm:health"}],[{text:"♻️ Reset statuses",callback_data:"adm:reset"},{text:"📊 Stats",callback_data:"adm:stats"}],[{text:"🚫 Bans",callback_data:"adm:banlist"},{text:"👥 Subs",callback_data:"adm:subs"}],[{text:`🆘 Tickets (${open})`,callback_data:"adm:tickets"}],[{text:"📈 Analytics",callback_data:"adm:analytics"}]])}
 private async admin(m:TgMessage){if(!isAdmin(this.env,m.from!.id))return;const counts=await this.db.accountCounts(),subs=await this.db.subscribers(),tickets=await this.db.tickets();await this.buttons(m.chat.id,`🔐 <b>Admin</b>\n🟢${counts.alive||0}/${counts.total} | 👥${subs.length} | 🆘${tickets.length}`,this.adminKb(tickets.length))}
 private async report(m:TgMessage){
  if(!isAdmin(this.env,m.from!.id))return;
  await this.sendOperationalReport(m.chat.id);
 }
 private async sendOperationalReport(cid:number){
  const reportNow=Date.now();
  const [analytics,system,counts,subscribers,accounts,botLat,webLat,payments,browserBreakdown,browserLifecycle,requestSummary]=await Promise.all([
    this.db.analytics(),
    this.db.systemStats(),
    this.db.accountCounts(),
    this.db.subscribers(),
    this.db.accountStats(),
    this.db.botLatencyStats(),
    this.db.webLatencyStats(),
    this.db.paymentSummary24h().catch(()=>null),
    this.db.browserBreakdown24h().catch(()=>null),
    this.env.BROWSER_LIFECYCLE_METRICS==="1" ? this.db.browserLifecycle(reportNow).catch(()=>null) : Promise.resolve(null),
    this.env.EXPERIMENT_REQUEST_METRICS==="1" ? this.db.experimentRequestSummary(reportNow).catch(()=>null) : Promise.resolve(null)
  ]);
  const browserMinutes=system.browserSeconds24h/60;
  const projectedHours=system.browserSeconds24h*30/3600;
  const estimatedBrowserOverage=Math.max(0,projectedHours-10)*0.09;
  const unhealthy=(accounts as any[]).filter(a=>!a.is_alive||a.last_error);
  const accountProblems=unhealthy.length?unhealthy.slice(0,8).map(a=>`${a.is_alive?'🟡':'🔴'} ${esc(a.name)} — ${esc(String(a.last_error||'disabled').slice(0,100))}`).join('\n'):'✅ No account errors';
  const value=`📋 <b>Operational report</b>\n🕐 ${new Date().toISOString().slice(0,19).replace('T',' ')} UTC\n\n👥 <b>Users</b>\nTotal: ${system.totalUsers} | New 24h: ${analytics.newUsers}\nDAU: ${analytics.dau} | Active 7d: ${analytics.active7d}\nFree limits hit: ${analytics.exhausted}\n\n📨 <b>Requests, 24h</b>\nTotal: ${analytics.totalRequests} (Bot: ${analytics.botRequests} | Web: ${analytics.webRequests})\n• Bot: Text: ${analytics.text} | Screens: ${analytics.img} | Comments: ${analytics.comments}\n• Web: page views (human-like): ${analytics.webViews} | API: ${analytics.webApi} | More: ${analytics.webMore} | Comments: ${analytics.webComments}\nCache entries now: ${system.cacheEntries}\nQueue processing now: ${system.processingUpdates}\n\n⚡ <b>Response time, 24h</b>\n• TG bot: avg ${botLat.avg24h > 0 ? botLat.avg24h + 's' : '-'} (min ${botLat.min24h}s, max ${botLat.max24h}s, ${botLat.count24h} reqs)\n• Website (server, cache misses): avg ${webLat.avg24h > 0 ? webLat.avg24h + 's' : '-'} (min ${webLat.min24h}s, max ${webLat.max24h}s, ${webLat.count24h} reqs)\n\n🌐 <b>Browser Run, 24h</b>\nПопыток запуска: ${system.browserLaunches24h} | учтено сессий: ${browserBreakdown?.reduce((n,r)=>n+r.launches,0)??"?"} | 429: ${system.browser42924h}\nBrowser time: ${browserMinutes.toFixed(1)} min\n${await budgetReport(this.env).catch(()=>"")}\n${esc(formatBrowserBreakdown(browserBreakdown))}\nРазбивка только для сессий после обновления; оценка, не счёт Cloudflare.\n30d projection: ${projectedHours.toFixed(1)} h\nPaid-plan browser overage estimate: $${estimatedBrowserOverage.toFixed(2)} + $5 base\n\n🤖 <b>Threads accounts</b>\nAlive: ${counts.alive||0}/${counts.enabled||0} enabled (${counts.total} total)\nAll-time requests: ${system.accountRequests} | Posts: ${system.postsSent} | Errors: ${system.accountErrors}\nCurrent hourly usage: ${system.hourlyRequests}\n${accountProblems}\n\n💳 <b>Business</b>\nActive subscriptions: ${subscribers.length} | New 24h: ${analytics.newSubs}\n${formatPaymentSummary(payments)}\n\n🆘 <b>Moderation</b>\nOpen tickets: ${system.openTickets} | Answered 24h: ${system.answeredTickets24h}\nBanned users: ${system.banned}`;
  await this.tg.sendMessage(cid,value);
  const behavior=await behaviorSummary(this.env.DB,browserBreakdown).catch(()=>"");
  if(behavior)await this.tg.sendMessage(cid,behavior).catch(()=>{});
  if(this.env.STORE_ENABLED==="1"){
    const summary=await salesSummary(this.env,reportNow).catch(()=>"Статистика магазина временно недоступна");
    const rows=await this.env.DB.prepare(`SELECT product,currency,count(*) n,sum(amount_minor) amount,sum(CASE WHEN created_at>=? THEN 1 ELSE 0 END) today FROM commerce_orders WHERE status='fulfilled' AND created_at>=? AND ${realOwner(this.env,'owner_id')} GROUP BY product,currency`).bind(new Date(Date.now()-86400000).toISOString(),new Date(Date.now()-7*86400000).toISOString()).all<{product:string;currency:string;n:number;amount:number;today:number}>();
    await this.tg.sendMessage(cid,summary+"\n\nВыдано за 24ч / 7д · сумма за 7д до комиссий\n"+(rows.results.map(r=>r.product+" "+r.today+" / "+r.n+" · "+r.amount/(r.currency==="XTR"?1:100)+" "+r.currency).join("\n")||"0"));
  }
  // Отдельные окна, чтобы большой отчёт не превышал лимит сообщения Telegram.
  if(this.env.BROWSER_LIFECYCLE_METRICS==="1") {
    if (!browserLifecycle?.length) await this.tg.sendMessage(cid,esc(formatBrowserLifecycle(browserLifecycle,this.env.VERSION||"unknown")));
    else for (const period of ["24h","7d"] as const) {
      const rows=browserLifecycle.filter(r=>r.period===period);
      if(rows.length) await this.tg.sendMessage(cid,esc(formatBrowserLifecycle(rows,this.env.VERSION||"unknown")));
    }
  }
  if(this.env.EXPERIMENT_REQUEST_METRICS==="1") {
    if (!requestSummary?.length) await this.tg.sendMessage(cid,esc(formatRequestSummary(requestSummary,this.env.VERSION||"unknown",browserLifecycle)));
    else for (const period of ["24h","7d"] as const) {
      const rows=requestSummary.filter(r=>r.period===period);
      if(rows.length) await this.tg.sendMessage(cid,esc(formatRequestSummary(rows,this.env.VERSION||"unknown",browserLifecycle)));
    }
  }
 }
 private async username(m:TgMessage,raw:string){const username=parseThreadsUsername(raw),uid=m.from!.id,lang=await this.lang(uid);if(!username){await this.tg.sendMessage(m.chat.id,text("invalid_username",lang));return}const access=await this.access(uid,true);if(!access.ok){await this.db.logEvent(uid,"free_exhausted",access.kind);await this.buttons(m.chat.id,`${access.note}\n\n<b>${text("subscribe_unlocks",lang)}</b>`,kb([[{text:text("subscribe_btn",lang),callback_data:"sub:choose"}],[siteProfileButton(this.env,username,lang,"limit")]]));return}const [limited,counts]=await Promise.all([this.db.rateLimit(uid),this.db.accountCounts()]);if(limited){await this.tg.sendMessage(m.chat.id,`⏳ ${limited}`);return}if(!counts.alive){await this.alert("Все аккаунты мертвы!");await this.tg.sendMessage(m.chat.id,text("no_accounts",lang));return}await this.buttons(m.chat.id,`🔍 <b>@${esc(username)}</b> — ${text("format",lang)}:${access.note?`\n${access.note}`:""}`,kb([[{text:text("text_btn",lang),callback_data:`text:${username}:0`},{text:text("screens_btn",lang),callback_data:`img:${username}:0`}]])) }

 private async callback(cb:CallbackQuery){if(!cb.data||!cb.message)return;const d=cb.data,uid=cb.from.id,cid=cb.message.chat.id;if(!d.startsWith("sub:check:")&&!d.startsWith("don:check:")&&!d.startsWith("set_lang:"))await this.tg.answerCallbackQuery(cb.id).catch(()=>{});if(d.startsWith("set_lang:")){const lang=d.split(":")[1];await this.db.setLang(uid,languages.includes(lang as any)?lang:"en");await this.tg.answerCallbackQuery(cb.id,{text:text("language_set",lang)}).catch(()=>{});await this.tg.deleteMessage(cid,cb.message.message_id).catch(()=>{});const fake:{message_id:number;chat:{id:number};from:any}={message_id:0,chat:{id:cid},from:cb.from};await this.start(fake);return}  if(d==="sub:choose"){
    return this.subscriptionPlans(uid,cid);
  }
  const alertAuthor=d.match(/^alerts:([a-z0-9._]{2,30})$/i)?.[1];
  if(alertAuthor&&uid===cid){
    const m:TgMessage={message_id:cb.message.message_id,chat:{id:cid},from:cb.from,text:"/track @"+alertAuthor};
    if(await this.db.hasSubscription(uid))return this.track(m,alertAuthor);
    if(this.env.STORE_ENABLED==="1" && await watchBot(this.env,{update_id:0,message:m},this.tg))return;
    if((await this.sitePlan(uid))?.product==="premium"){
      const en=await this.lang(uid)==="en";
      await this.tg.sendMessage(uid,en?`Connect Telegram in My purchases, then send /track @${alertAuthor}`:`Свяжите Telegram в разделе «Мои покупки» и отправьте /track @${alertAuthor}`);
      return;
    }
    return this.subscriptionPlans(uid,cid,alertAuthor);
  }
  if(d==="sub:kassa" || d.startsWith("sub:kassa:")){
    const lang = await this.lang(uid);
    const isEn = lang === "en";
    await this.tg.sendMessage(
      cid,
      isEn
        ? "💳 Card payments are temporarily paused while we switch to a new payment provider. Please use Telegram Stars for instant subscription activation!"
        : "💳 Оплата картами временно приостановлена в связи с подключением новой платёжной системы. Пожалуйста, используйте Telegram Stars для моментальной активации подписки!"
    );
    return;
  }
  if(d==="sub:stars" || d.startsWith("sub:stars:")){
    const plan = planByDays(Number(d.split(":")[2])) || planByDays(LIMITS.subscriptionDays)!;
    const author=d.match(/^sub:stars:\d+:([a-z0-9._]{2,30})$/i)?.[1];
    return this.starsInvoice(cid,uid,plan,author);
  }
  if(d==="sub:crypto" || d.startsWith("sub:crypto:")){
    const plan = planByDays(Number(d.split(":")[2])) || planByDays(LIMITS.subscriptionDays)!;
    return this.starsInvoice(cid,uid,plan);
  }
  if(d.startsWith("don:check:")){
    return this.cryptoDonateCheck(cb, Number(d.split(":")[2]));
  }
  if(d.startsWith("sub:check:")){
    const id = Number(d.split(":")[2]);
    return this.cryptoCheck(cb, id);
  }if(d.startsWith("sup:"))return this.supportCallback(cb);if(d.startsWith("ticket:"))return this.ticketCallback(cb);if(d.startsWith("adm:"))return this.adminCallback(cb);if(d.startsWith("c2:")||d.startsWith("cs:"))return this.commentsPageV2(cb);if(d.startsWith("cmt:"))return this.commentsPage(cb);if(/^(text|img):[\w.]+:\d+$/.test(d))return this.choice(cb)}
 private async starsInvoice(cid:number,uid:number,plan:Plan,author?:string){
   const lang=await this.lang(uid);
   if((await this.sitePlan(uid))?.product==="premium"){
     await this.tg.sendMessage(cid,lang==="en"?"Premium is already active. /status":"Premium уже активен. /status");
     return;
   }
   await this.tg.sendInvoice(cid,`${text("subscription",lang)} Threads Bot (${plan.days} ${text("days",lang)})`,`${plan.days} ${text("days",lang)}`+(author?(lang==="en"?" · Enable alerts after payment for @":" · После оплаты включите уведомления для @")+author:""),`sub_${uid}_${plan.days}`+(author?":"+author:""),plan.stars);
 }
 private async cryptoCheck(cb:CallbackQuery,id:number){
   const lang=await this.lang(cb.from.id);
   const notPaid=()=>this.tg.answerCallbackQuery(cb.id,{text:`⏳ ${text("not_found",lang)}`,show_alert:true}).catch(()=>{});
   if(!Number.isFinite(id)||id<=0){await notPaid();return}
   const response=await fetch(`https://pay.crypt.bot/api/getInvoices?invoice_ids=${id}`,{headers:{"Crypto-Pay-API-Token":this.env.CRYPTO_BOT_TOKEN}});
   const data:any=await response.json().catch(()=>null);
   const inv=data?.ok?data.result?.items?.[0]:null;
   if(!inv||inv.status!=="paid"){await notPaid();return}
   // Срок и получатель берутся из самого счёта (payload "uid:days"), а не из кнопки
   const [payUid,payDays]=String(inv.payload||"").split(":").map(Number);
   // 7 дней - старый тариф (до pr69): такие счета могли остаться неоплаченными в чатах
   const plan=planByDays(payDays)||(payDays===7?{days:7,usd:LIMITS.priceCryptoUsdWeek}:undefined);
   if(payUid!==cb.from.id||!plan){await notPaid();return}
   // Один счёт - одна активация: повторное нажатие «Я оплатил» не добавляет дни
   if(await this.db.state(`cinv:${id}`,"paid_invoice")){
     await this.tg.answerCallbackQuery(cb.id,{text:lang==="en"?"This invoice is already activated.":"Этот счёт уже активирован.",show_alert:true}).catch(()=>{});
     return;
   }
   await this.db.setState(`cinv:${id}`,"paid_invoice",String(cb.from.id));
   const exp=await this.db.activate(cb.from.id,"crypto",Number(inv.amount)||plan.usd,plan.days);
   await this.db.logEvent(cb.from.id,"subscribe",`crypto:${plan.days}d`);
   await this.tg.answerCallbackQuery(cb.id,{text:"✅!",show_alert:true}).catch(()=>{});
   await this.tg.editText(cb.message!.chat.id,cb.message!.message_id,`🎉 <b>${text("paid",lang)}!</b> ${text("until",lang)} ${fmtDate(exp)}`);
   await this.webLink({message_id:0,chat:{id:cb.message!.chat.id},from:cb.from} as any).catch(()=>{});
 }
 private async starsDonate(cid:number,uid:number,d:Donation){
   const lang=await this.lang(uid);
   const title=lang==="en"?"Donation to Threads Viewer":"Пожертвование проекту Threads Viewer";
   const desc=lang==="en"?"Voluntary donation. It does not unlock any features.":"Добровольное пожертвование. Не открывает платных функций.";
   await this.tg.sendInvoice(cid,title,desc,`don_${uid}_${d.rub}`,d.stars);
 }
 private async cryptoDonate(cid:number,uid:number,d:Donation){
   const lang=await this.lang(uid);
   const response=await fetch("https://pay.crypt.bot/api/createInvoice",{
     method:"POST",
     headers:{"content-type":"application/json","Crypto-Pay-API-Token":this.env.CRYPTO_BOT_TOKEN},
     body:JSON.stringify({asset:"USDT",amount:String(d.usd),description:"Threads Viewer — donation",payload:`don:${uid}:${d.rub}`,paid_btn_name:"callback",paid_btn_url:`https://t.me/${(await this.tg.getMe()).username}`})
   });
   const data:any=await response.json().catch(()=>null);
   if(!data?.ok){await this.tg.sendMessage(cid,"❌ Error.");return}
   await this.buttons(cid,lang==="en"?`💛 <b>Donation ${d.usd} USDT</b>\nVoluntary, unlocks nothing. Thank you!`:`💛 <b>Пожертвование ${d.usd} USDT</b>\nДобровольное, ничего не открывает. Спасибо!`,kb([[{text:`💎 ${text("pay",lang)}`,url:data.result.pay_url}],[{text:`✅ ${text("i_paid",lang)}`,callback_data:`don:check:${data.result.invoice_id}`}]]));
 }
 private async cryptoDonateCheck(cb:CallbackQuery,id:number){
   const lang=await this.lang(cb.from.id);
   const notPaid=()=>this.tg.answerCallbackQuery(cb.id,{text:`⏳ ${text("not_found",lang)}`,show_alert:true}).catch(()=>{});
   if(!Number.isFinite(id)||id<=0){await notPaid();return}
   const response=await fetch(`https://pay.crypt.bot/api/getInvoices?invoice_ids=${id}`,{headers:{"Crypto-Pay-API-Token":this.env.CRYPTO_BOT_TOKEN}});
   const data:any=await response.json().catch(()=>null);
   const inv=data?.ok?data.result?.items?.[0]:null;
   const [kind,payUid]=String(inv?.payload||"").split(":");
   if(!inv||inv.status!=="paid"||kind!=="don"||Number(payUid)!==cb.from.id){await notPaid();return}
   if(await this.db.state(`cinv:${id}`,"paid_invoice")){await this.tg.answerCallbackQuery(cb.id,{text:"💛",show_alert:false}).catch(()=>{});return}
   await this.db.setState(`cinv:${id}`,"paid_invoice",String(cb.from.id));
   await this.db.logEvent(cb.from.id,"donation",`crypto:${inv.amount}`);
   await this.tg.answerCallbackQuery(cb.id,{text:"💛",show_alert:false}).catch(()=>{});
   await this.tg.editText(cb.message!.chat.id,cb.message!.message_id,lang==="en"?"💛 <b>Thank you for supporting the project!</b>":"💛 <b>Спасибо, что поддержали проект!</b>");
   await this.notifyAdminsDonation(cb.from.id,`${inv.amount} USDT`);
 }
 private async notifyAdminsDonation(uid:number,amount:string){
   for(const aid of adminIds(this.env))await this.tg.sendMessage(aid,`💛 Пожертвование ${esc(amount)} от <code>${uid}</code>`).catch(()=>{});
 }
 /** Запрос на размещение рекламы (кнопка «Написать в Telegram» в рекламной заглушке на сайте). */
 private async adsRequest(m:TgMessage){
   const uid=m.from!.id,lang=await this.lang(uid);
   await this.db.setState(uid,"waiting_support","ads");
   await this.buttons(m.chat.id,lang==="en"?"📣 <b>Advertising on threadsviewer.online</b>\n\nDescribe what you want to advertise, the format and your contacts in one message. Or write directly: https://t.me/olekksiy\n\nTo view a Threads profile, just send the username.":"📣 <b>Реклама на threadsviewer.online</b>\n\nОпишите одним сообщением, что хотите рекламировать, формат и как с вами связаться. Или напишите напрямую: https://t.me/olekksiy\n\nЧтобы посмотреть профиль Threads, просто отправьте ник.",kb([[{text:"❌ Cancel",callback_data:"sup:cancel"}]]));
 }
 private async supportCallback(cb:CallbackQuery){const d=cb.data!,uid=cb.from.id,cid=cb.message!.chat.id,lang=await this.lang(uid);if(d.startsWith("sup:write:")){const type=d.split(":")[2];await this.db.setState(uid,"waiting_support",type);await this.buttons(cid,`${type==="suggestion"?"💡":"❓"} <b>${text(type==="suggestion"?"suggestion":"question",lang)}</b>\n\nSend your message:`,kb([[{text:"❌ Cancel",callback_data:"sup:cancel"}]]));return}if(d==="sup:cancel"){const payment=(await this.db.state(uid,"waiting_support"))==="payment";await this.db.clearState(uid,"waiting_support");await this.tg.editText(cid,cb.message!.message_id,payment?text("payment_support_cancelled",lang):"❌ Cancelled.");return}const tickets=await this.db.tickets(uid);let value=tickets.length?`📋 <b>${text("my_tickets",lang)}:</b>\n\n`: `📋 ${text("my_tickets",lang)}: —`;for(const t of tickets)value+=`${t.status==="answered"||t.status==="closed"?"✅":"⏳"}${t.ticket_type==="suggestion"?"💡":"❓"} <b>#${t.id}</b> (${String(t.created_at).slice(0,10)})\n   ${esc(String(t.message).slice(0,80))}\n${t.answer?`   💬 ${esc(String(t.answer).slice(0,80))}\n`:""}\n`;await this.buttons(cid,value,kb([[{text:`❓ ${text("question",lang)}`,callback_data:"sup:write:question"},{text:`💡 ${text("suggestion",lang)}`,callback_data:"sup:write:suggestion"}]]))}
 private async ticketCallback(cb:CallbackQuery){
  if(!isAdmin(this.env,cb.from.id))return;
  const cid=cb.message!.chat.id;
  if(cb.data==="ticket:cancel"){await this.db.clearState(cb.from.id,"admin_reply");await this.tg.editText(cid,cb.message!.message_id,"❌ Cancelled.");return}
  const match=/^ticket:(reply|close):([1-9]\d*)$/.exec(cb.data||"");
  if(!match)return;
  const id=Number(match[2]);
  if(!Number.isSafeInteger(id))return;
  if(match[1]==="close"){
   const result=await this.db.closeTicket(id);
   const changed=Number(result.meta.changes||0)>0;
   if(changed && await this.db.state(cb.from.id,"admin_reply")===String(id))await this.db.clearState(cb.from.id,"admin_reply");
   await this.tg.editMarkup(cid,cb.message!.message_id).catch(()=>{});
   await this.tg.sendMessage(cid,changed?`✅ Заявка #${id} закрыта без уведомления пользователя.`:`ℹ️ Заявка #${id} уже закрыта или не найдена.`);
   if(cb.message!.text?.startsWith("🆘 Open ("))await this.adminCallback({...cb,data:"adm:tickets"});
   return;
  }
  await this.db.setState(cb.from.id,"admin_reply",String(id));
  await this.buttons(cid,`💬 Reply to <b>#${id}</b>:`,kb([[{text:"❌ Cancel",callback_data:"ticket:cancel"}]]));
 }

 private async adminCallback(cb:CallbackQuery){
  if(!isAdmin(this.env,cb.from.id))return;
  const parts=cb.data!.split(":"),action=parts[1],cid=cb.message!.chat.id;
  const back=kb([[{text:"◀️",callback_data:"adm:back"}]]);
  if(action==="back"){
   const counts=await this.db.accountCounts(),subs=await this.db.subscribers(),tickets=await this.db.tickets();
   await this.buttons(cid,`🔐 🟢${counts.alive||0}/${counts.total}|👥${subs.length}|🆘${tickets.length}`,this.adminKb(tickets.length));return;
  }
  if(action==="report"){await this.sendOperationalReport(cid);return}
  if(action==="reset"){
   const changed=await resetAccountStatuses(this.env);
   await this.buttons(cid,`♻️ Statuses reset: ${changed}\n\nNo browsers were launched. Use an individual Test button to validate a session.`,back);return;
  }
  if(action==="probe"){
   const name=parts.slice(2).join(":");
   const result=await probeAccount(this.env,name);
   await this.buttons(cid,`${result.ok?'🟢':'🔴'} <b>${esc(result.name)}</b>\n${esc(result.message)}`,back);return;
  }
  if(action==="stats"||action==="health"||action==="detailed"){
   const stats:any[]=await this.db.accountStats();
   let value=`${action==="stats"?"📊 <b>Stats</b>":"🧪 <b>Threads accounts</b>"}\n\n`;
   const rows:any[][]=[];
   for(const account of stats){
    value+=`${account.is_alive?'🟢':'🔴'} <b>${esc(account.name)}</b>\n   📨${account.requests_count}|⏰${account.hourly_requests}/${LIMITS.accountHourly}|📝${account.posts_sent}|❌${account.errors_count}\n   🕐${account.last_used?String(account.last_used).slice(11,19):'—'}|${esc(account.last_error||'—')}\n\n`;
    if(action==="health")rows.push([{text:`🧪 ${account.name}`.slice(0,50),callback_data:`adm:probe:${account.name}`}]);
   }
   rows.push([{text:"♻️ Reset statuses",callback_data:"adm:reset"},{text:"◀️",callback_data:"adm:back"}]);
   await this.buttons(cid,value,kb(rows));return;
  }
  if(action==="banlist"){
   const rows:any[]=await this.db.banned();
   await this.buttons(cid,rows.length?`🚫 (${rows.length})\n\n${rows.map(r=>`• <code>${r.user_id}</code> — ${esc(r.reason)}`).join('\n')}`:"🚫 Empty",back);return;
  }
  if(action==="subs"){
   const rows:any[]=await this.db.subscribers();
   await this.buttons(cid,rows.length?`👥 (${rows.length})\n\n${rows.map(r=>`• <code>${r.user_id}</code> ${Math.max(0,Math.floor((new Date(String(r.expires_at)).getTime()-Date.now())/86_400_000))}d|${esc(r.payment_method)}`).join('\n')}`:"👥 None",back);return;
  }
  if(action==="tickets"){
   const rows:any[]=await this.db.tickets();let value=rows.length?`🆘 Open (${rows.length}):\n\n`:`🆘 No open tickets.`;
   for(const row of rows.slice(0,10))value+=`${row.ticket_type==="suggestion"?'💡':'❓'} <b>#${row.id}</b> @${esc(row.username||row.user_id)} (${String(row.created_at).slice(0,10)})\n   ${esc(String(row.message).slice(0,80))}\n\n`;
   if(rows.length)value+='\n💬 <b>Quick reply:</b> <code>ID text</code>';
   const closeRows=rows.slice(0,10).map(row=>[{text:`✅ Закрыть #${row.id} без ответа`,callback_data:`ticket:close:${row.id}`}]);
   await this.buttons(cid,value,kb([...closeRows,[{text:"🔄 Обновить",callback_data:"adm:tickets"},{text:"◀️",callback_data:"adm:back"}]]));return;
  }
  if(action==="analytics"){
   const [a, botLat, webLat, payments]=await Promise.all([this.db.analytics(), this.db.botLatencyStats(), this.db.webLatencyStats(), this.db.paymentSummary24h().catch(()=>null)]);
   await this.buttons(cid,`📈 <b>Analytics (24h)</b>\n\n👥 New users: ${a.newUsers}\n🔥 DAU: ${a.dau}\n📊 Active (7d): ${a.active7d}\n\n📨 Total requests: ${a.requests}\n📝 Text: ${a.text} | 📸 Img: ${a.img} | 💬 Cmts: ${a.comments}\n\n⚡ <b>Response time (24h)</b>\n• TG bot: avg ${botLat.avg24h > 0 ? botLat.avg24h + 's' : '-'} (min ${botLat.min24h}s, max ${botLat.max24h}s)\n• Website (server, cache misses): avg ${webLat.avg24h > 0 ? webLat.avg24h + 's' : '-'} (min ${webLat.min24h}s, max ${webLat.max24h}s)\n\n🚫 Hit limits: ${a.exhausted}\n💰 New subs: ${a.newSubs}\n💵 ${formatPaymentSummary(payments)}`,back);
  }
 }
 private async choice(cb:CallbackQuery){const t0=Date.now();const metric=this.env.EXPERIMENT_REQUEST_METRICS==="1"?newBotMetric(this.env,"bot_posts"):null;try{const [mode,username,pageRaw]=cb.data!.split(":"),page=Number(pageRaw),uid=cb.from.id,cid=cb.message!.chat.id,lang=await this.lang(uid);if(await this.maintenanceStop(cid,lang,uid))return;if(!Number.isSafeInteger(page)||page<0||page>=20)return;if(page===0){const access=await this.access(uid,mode==="text");if(!access.ok){await this.buttons(cid,"🔒",kb([[{text:text("subscribe_btn",lang),callback_data:"sub:choose"}],[siteProfileButton(this.env,username,lang,"limit")]]));return}const limited=await this.db.rateLimit(uid);if(limited){await this.tg.editText(cid,cb.message!.message_id,`⏳ ${limited}`);return}}if(!(await this.acquireLock(cid,lang)))return;await this.tg.editMarkup(cid,cb.message!.message_id).catch(()=>{});const loading=await this.tg.sendMessage(cid,`⏳ @${esc(username)}...`);try{
 const plan=mode==="text"?await this.sitePlan(uid):null;
 const metered=mode==="text"&&page>=6&&this.env.STORE_ENABLED==="1"&&this.env.STORE_LIMITS==="1"&&
   (!plan||plan.product==="history")&&!isAdmin(this.env,uid)&&!await this.db.hasSubscription(uid);
 const reader=metered?(plan?.owner_id||(await this.env.DB.prepare("SELECT owner_id FROM commerce_watch_links WHERE telegram_user_id=? ORDER BY created_ms,owner_id LIMIT 1").bind(uid).first<{owner_id:string}>())?.owner_id):null;
 const deeper=!!plan&&page>0;
 let posts=mode==="text"?await this.cachedPosts(username):null;
 if(deeper&&posts&&posts.length<=page*5)posts=null;
 let status:"ok"|string="ok",fetchError="";if(metric && posts) metric.source="d1_or_shared";if(!posts){if(page===0)await Promise.all([this.db.logRequest(uid,username),this.db.logEvent(uid,"search",username),this.db.logEvent(uid,"request",`${mode}:${username}`)]);const fetched=mode==="text"?await this.fetchTextPosts(username,Math.max(20,page*5+5)):await fetchPosts(this.env,username,"img",Math.max(20,page*5+5),page*5);posts=fetched.data;status=fetched.status;fetchError=fetched.error||"";if(metric)metric.source=mode==="img"?"browser":"unknown";if(page===0)this.db.logEvent(uid,"bot_latency",String(Date.now()-t0)).catch(()=>{});if(posts&&status==="ok"&&mode==="text")await this.db.setCache(username,mode,posts);if(posts&&status==="ok"&&page===0&&!await this.db.hasSubscription(uid)&&!isAdmin(this.env,uid))await this.db.logEvent(uid,"free_request",username)}else{if(page===0)this.db.logEvent(uid,"bot_latency",String(Date.now()-t0)).catch(()=>{});}await this.tg.deleteMessage(cid,loading.message_id).catch(()=>{});if(status==="all_dead"){await syncMaintenance(this.env).catch(()=>{});await this.tg.sendMessage(cid,text("all_dead",lang));return}if(status==="browser_busy"){await this.tg.sendMessage(cid,"⏳ Browser Run занят. Аккаунты не отключены; повторите запрос через 30 секунд.");return}if(status==="service_error"){await this.tg.sendMessage(cid,`⚠️ Браузер/Threads: <code>${esc((fetchError||"unknown").slice(0,300))}</code>`);return}if(status==="user_not_found"){await this.tg.sendMessage(cid,text("user_not_found",lang,{username}));return}if(!posts?.length){await this.tg.sendMessage(cid,text("no_posts",lang));return}await this.db.setState(cid,"last_username",username);const start=page*5;
 let current=posts.slice(start,start+5);
 let blocked=false;
 if(reader&&current.length){
   const {count}=await readExtras(this.env.DB,reader,username,current);
   blocked=count<current.length;
   current=current.slice(0,count);
   if(!count){await this.tg.sendMessage(cid,lang==="en"?"No extra posts left. /status":"Дополнительные посты закончились. /status");return}
 }
 const end=start+current.length;if(!current.length){await this.tg.sendMessage(cid,text("no_more",lang));return}if(page===0)await this.tg.sendMessage(cid,text("posts_found",lang,{username,count:posts.length}));let sent=0;for(let i=0;i<current.length;i++){if(await this.sendPost(cid,current[i],start+i+1,username,mode as "text"|"img",lang))sent++}if(metric){metric.posts=sent;metric.success=sent>0;metric.ok=sent>0;metric.status=sent>0?200:503;}if(!sent){await this.buttons(cid,lang==="en"?`⚠️ Could not show posts ${start+1}–${end}. Please try again.`:`⚠️ Не удалось показать посты ${start+1}–${end}. Попробуйте ещё раз.`,kb([[{text:lang==="en"?"🔄 Retry":"🔄 Повторить",callback_data:`${mode}:${username}:${page}`}]]));return}const more=!blocked&&end<100&&(posts.length>end||!!plan&&current.length===5),rows:any[][]=[];if(more)rows.push([{text:`➡️ ${text("more",lang)} (${end+1}–${Math.min(end+5,plan?100:posts.length)})`,callback_data:`${mode}:${username}:${page+1}`}]);rows.push([{text:mode==="text"?text("screens_btn",lang):text("text_btn",lang),callback_data:`${mode==="text"?"img":"text"}:${username}:0`}]);rows.push([siteProfileButton(this.env,username,lang,"posts")]);await this.buttons(cid,`✅ <b>${start+1}–${end} ${text("of",lang)} ${posts.length}</b>\n${more?text("more_available",lang):`📭 ${text("all",lang)}`}\n${text("reply_for_comments",lang)}\n${text("send_other",lang)}`,kb(rows))}catch(error){if(metric){metric.ok=false;metric.success=false;metric.status=503;}await this.tg.deleteMessage(cid,loading.message_id).catch(()=>{});if(isChatUnavailable(error))throw error;await this.alert(`Bot error: ${error}`);await this.tg.sendMessage(cid,`❌ <code>${esc(String(error).slice(0,300))}</code>`)}finally{await this.db.clearState(cid,"fetch_lock")}}finally{if(metric){metric.ms=Date.now()-t0;await writeRequestMetric(this.env,metric)}}}
 /** pr92: посты из кеша - свой кеш бота или кеш сайта, где постов больше */
 private async cachedPosts(username:string):Promise<Post[]|null>{
   const [own,web]=await Promise.all([this.db.cache<Post[]>(username,"text").catch(()=>null),this.db.cache<any>(username,"web_profile").catch(()=>null)]);
   const picked=pickBotPosts(own,web,username);
   if(picked&&picked!==own)await this.db.setCache(username,"text",picked).catch(()=>{});
   return picked;
 }
 /** pr92: текстовый режим собирает посты тем же сборщиком, что и сайт, и обновляет кеш сайта */
 private async fetchTextPosts(username:string,amount:number):Promise<{data:Post[]|null;status:string;error?:string}>{
   const r=await fetchProfileWithPosts(this.env,username,amount,{browserPurpose:"bot_posts"});
   if(r.status!=="ok"||!r.data)return{data:null,status:r.status,error:r.error};
   const existing=await this.db.cache<any>(username,"web_profile").catch(()=>null);
   const merged=mergeIntoWebProfile(existing,r.data,username);
   if(!merged.posts.length)return{data:null,status:"no_posts"};
   await this.db.setCache(username,"web_profile",merged).catch(()=>{});
   return{data:merged.posts,status:"ok"};
 }
 /** pr92: список постов, который видел пользователь (для комментариев по номеру) - до суток */
 private async shownPosts(username:string):Promise<Post[]|null>{
   const day=86_400_000;
   const [own,web]=await Promise.all([this.db.cacheStale<Post[]>(username,"text",day).catch(()=>null),this.db.cacheStale<any>(username,"web_profile",day).catch(()=>null)]);
   return pickBotPosts(own?.data,web?.data,username);
 }
 /**
  * Один пост в чат. Никогда не пропускает пост молча: если скриншот не снят или
  * Telegram отклонил сообщение - отправляет текстовую версию. true - пост доставлен.
  */
 private async sendPost(cid:number,p:Post,n:number,username:string,mode:"text"|"img",lang:string):Promise<boolean>{
   const indicator=p.has_image&&p.has_video?` (📷🎥 ${text("photo",lang)}+${text("video",lang)})`:p.has_image?` (📷 ${text("photo",lang)})`:p.has_video?` (🎥 ${text("video",lang)})`:"";
   if(mode==="img"&&p.image){
     try{await this.tg.sendPhoto(cid,p.image,`${n}. @${username}`);return true}catch{}
   }
   // Telegram ограничивает сообщение 4096 символами ПОСЛЕ экранирования HTML
   let raw=String(p.text||"").slice(0,3900),body=esc(raw);
   while(body.length>3800&&raw.length>0){raw=raw.slice(0,Math.floor(raw.length*0.9));body=esc(raw)}
   const note=mode==="img"&&!p.image?(lang==="en"?"\n<i>(screenshot unavailable, showing text)</i>":"\n<i>(скриншот не получился, показываю текст)</i>"):"";
   const link=p.postUrl?`\n<a href="${esc(p.postUrl.startsWith("/")?"https://www.threads.com"+p.postUrl:p.postUrl)}">${lang==="en"?"Open in Threads":"Открыть в Threads"}</a>`:"";
   try{await this.tg.sendMessage(cid,`<b>${n}.</b> @${esc(username)}\n${body||"…"}${indicator}${note}${!body?link:""}`);return true}catch{}
   try{await this.tg.sendMessage(cid,`${n}. @${esc(username)}\n${esc(raw.slice(0,1000))||"…"}`);return true}catch{return false}
 }
 private async replyComments(m:TgMessage){const t0=Date.now();const metric=this.env.EXPERIMENT_REQUEST_METRICS==="1"?newBotMetric(this.env,"bot_comments"):null;try{const uid=m.from!.id,cid=m.chat.id,lang=await this.lang(uid),replied=m.reply_to_message!,rawReplied=(replied.text||replied.caption||""),tagged=rawReplied.match(/^(\d+)\.\s*@([A-Za-z0-9._]+)/),match=rawReplied.match(/^(?:📷|🎥)?\s*(?:<b>)?(\d+)\./),fallback=(m.text||"").match(/^(\d+)$/),number=Number(tagged?.[1]||match?.[1]||fallback?.[1]);if(!number)return;const username=tagged?.[2]||await this.db.state(cid,"last_username");if(!username){await this.tg.sendMessage(cid,"❌ Send a username first.");return}const access=await this.access(uid);if(!access.ok){await this.db.logEvent(uid,"free_exhausted",access.kind);await this.buttons(cid,access.note,kb([[{text:text("subscribe_btn",lang),callback_data:"sub:choose"}],[siteProfileButton(this.env,username,lang,"comments_limit")]]));return}const limited=await this.db.rateLimit(uid);if(limited){await this.tg.sendMessage(cid,`⏳ ${limited}`);return}if(!(await this.acquireLock(cid,lang)))return;if(await this.maintenanceStop(cid,lang,uid)){await this.db.clearState(cid,"fetch_lock");return}const loading=await this.tg.sendMessage(cid,"💬 Загружаю комментарии...");try{const ref=postRefByNumber(await this.shownPosts(username),number);const siteKey=ref?`${username}_cmtc_${ref.code}`:"";const v2=this.env.COMMENTS_CACHE_V2==="1";const token=v2&&ref?await commentToken("post",username,ref.code):"";const authorToken=v2?await commentToken("author",username):"";const started=new Date().toISOString();const saved=token?await this.db.cacheStale<CommentCacheEntry>(token,"comments_v2",3*60*60_000).catch(()=>null):null;if(saved?.data.kind==="invalid"){await this.tg.deleteMessage(cid,loading.message_id).catch(()=>{});await this.tg.sendMessage(cid,saved.data.invalidStatus==="access_restricted"?"❌ Ответы ограничены автором.":"❌ Post not found.");return}const usable=!!saved&&commentCacheUsable(saved.data,saved.ageMs,ref?.expected||0,this.env);const siteCached=!v2&&siteKey?await this.db.cache<Comment[]>(siteKey,"comments").catch(()=>null):null;const found:CommentsResult=usable&&saved?{data:saved.data.comments,status:"ok",expected:saved.data.expected,partial:saved.data.kind==="partial",confirmedZero:saved.data.kind==="confirmed_empty"}:siteCached&&siteCached.length?{data:siteCached,status:"ok"}:ref?await fetchCommentsByCode(this.env,username,ref.code,30,ref.expected,this.env.BROWSER_LIFECYCLE_METRICS === "1" ? "bot_comments" : "comments",v2):await fetchComments(this.env,username,number-1,20,this.env.BROWSER_LIFECYCLE_METRICS === "1" ? "bot_comments" : "comments");if(v2&&token&&(found.status==="post_not_found"||found.status==="user_not_found"||found.status==="access_restricted")){await this.db.setCommentCache(token,{kind:"invalid",invalidStatus:found.status},started,0).catch(()=>this.db.deleteCache(token,"comments_v2").catch(()=>{}));await this.db.deleteCache(siteKey,"comments").catch(()=>{});await this.db.invalidateAuthorCommentCopies(username,authorToken).catch(()=>{})}if(v2&&token&&!usable&&found.status==="ok"){const entry=classifyCommentCache(found);if(entry&&commentCacheTtl(this.env,entry.kind)>0)await this.db.setCommentCache(token,entry,started,commentCacheTtl(this.env,"complete")*1000).catch(()=>{});const current=await this.db.cacheStale<CommentCacheEntry>(token,"comments_v2",3*60*60_000).catch(()=>null);if(current?.data.kind==="invalid"){await this.tg.deleteMessage(cid,loading.message_id).catch(()=>{});await this.tg.sendMessage(cid,current.data.invalidStatus==="access_restricted"?"❌ Ответы ограничены автором.":"❌ Post not found.");return}}if(metric){metric.ok=found.status==="ok";metric.status=metric.ok?200:503;metric.result=["post_not_found","user_not_found","access_restricted","session_expired","all_dead","browser_busy","service_error"].includes(found.status)?found.status:"unknown";metric.quality=found.partial?"partial":"unknown";metric.source=usable||siteCached?.length?"d1_or_shared":"browser";metric.posts=found.data?.length||0;metric.success=metric.ok&&metric.posts>0;}if(!v2&&siteKey&&!siteCached?.length&&found.status==="ok"&&found.data?.length&&!found.partial)await this.db.setCache(siteKey,"comments",found.data).catch(()=>{});this.db.logEvent(uid,"bot_latency",String(Date.now()-t0)).catch(()=>{});await this.tg.deleteMessage(cid,loading.message_id).catch(()=>{});if(found.status==="all_dead"){await this.tg.sendMessage(cid,text("all_dead",lang));return}if(found.status==="browser_busy"){await this.tg.sendMessage(cid,"⏳ Browser Run занят. Аккаунты не отключены; повторите через 30 секунд.");return}if(found.status==="service_error"){await this.tg.sendMessage(cid,`⚠️ Браузер/Threads: <code>${esc(String(found.error||"unknown").slice(0,300))}</code>`);return}if(found.status==="post_not_found"||found.status==="user_not_found"){await this.tg.sendMessage(cid,"❌ Post not found.");return}if(found.status==="access_restricted"){await this.tg.sendMessage(cid,"❌ Ответы ограничены автором.");return}if(!found.data?.length){await this.tg.sendMessage(cid,v2&&!found.confirmedZero?"⚠️ Threads не подтвердил список ответов. Попробуйте позже.":"😔 No comments.");return}await Promise.all([this.db.logRequest(uid,`${username}/cmt/${number}`),this.db.logEvent(uid,"comments_request",username),this.db.logEvent(uid,"request",`comments:${username}`)]);if(!await this.db.hasSubscription(uid)&&!isAdmin(this.env,uid))await this.db.logEvent(uid,"free_request",`cmt:${username}/${number}`);const key=`${username}_cmt_${number-1}`;const shortKey=`${authorToken}:${number-1}`;if(!v2)await this.db.setCache(key,"comments",found.data.map(c=>({text:c.text,author:c.author})));else if(!ref)await this.db.setCache(shortKey,"comments_bot_short",found.data);await this.tg.sendMessage(cid,`💬 <b>@${esc(username)}</b> (${found.data.length})${v2&&found.partial?"\n⚠️ Список может быть неполным.":""}`);await this.sendComments(cid,found.data.slice(0,5),0);if(found.data.length>5)await this.buttons(cid,`✅ 1–5 ${text("of",lang)} ${found.data.length}`,kb([[{text:`➡️ ${text("more",lang)} (6–${Math.min(10,found.data.length)})`,callback_data:v2?(ref?`c2:${token}:1`:`cs:${shortKey}:1`):`cmt:${username}:${number-1}:1`}]]));else await this.tg.sendMessage(cid,`✅ ${text("all",lang)} ${found.data.length}.`)}catch(error){if(metric){metric.ok=false;metric.success=false;metric.status=503;}await this.tg.deleteMessage(cid,loading.message_id).catch(()=>{});if(isChatUnavailable(error))throw error;await this.alert(`Bot error: ${error}`);await this.tg.sendMessage(cid,`❌ <code>${esc(String(error).slice(0,300))}</code>`)}finally{await this.db.clearState(cid,"fetch_lock")}}finally{if(metric){metric.ms=Date.now()-t0;await writeRequestMetric(this.env,metric)}}}
 private async sendComments(cid:number,comments:Comment[],start:number){for(let i=0;i<comments.length;i++)await this.tg.sendMessage(cid,`<b>${start+i+1}. ${esc(comments[i].author||"—")}</b>\n${esc(comments[i].text.slice(0,1000))}`)}
 private async commentsPage(cb:CallbackQuery){if(this.env.COMMENTS_CACHE_V2==="1"){await this.tg.sendMessage(cb.message!.chat.id,"⏳ Копия устарела. Откройте комментарии снова.");return}const [,username,indexRaw,pageRaw]=cb.data!.split(":"),index=Number(indexRaw),page=Number(pageRaw),cid=cb.message!.chat.id,lang=await this.lang(cb.from.id),comments=await this.db.cache<Comment[]>(`${username}_cmt_${index}`,"comments");await this.tg.editMarkup(cid,cb.message!.message_id).catch(()=>{});if(!comments){await this.tg.sendMessage(cid,"⏳ Cache expired.");return}const start=page*5,current=comments.slice(start,start+5),end=start+current.length;if(!current.length){await this.tg.sendMessage(cid,text("no_more",lang));return}await this.sendComments(cid,current,start);if(comments.length>end)await this.buttons(cid,`✅ ${start+1}–${end} ${text("of",lang)} ${comments.length}`,kb([[{text:`➡️ ${text("more",lang)} (${end+1}–${Math.min(end+5,comments.length)})`,callback_data:`cmt:${username}:${index}:${page+1}`}]]));else await this.tg.sendMessage(cid,`✅ ${text("all",lang)} ${comments.length}.`)}
 /** В V2 кнопка содержит только короткий хеш поста и номер страницы, не индекс ленты. */
 private async commentsPageV2(cb:CallbackQuery){
  const cid=cb.message!.chat.id,lang=await this.lang(cb.from.id),parts=cb.data!.split(":"),kind=parts[0];
  const token=parts[1]||"", index=kind==="cs"?parts[2]:"", page=Number(kind==="cs"?parts[3]:parts[2]);
  if(this.env.COMMENTS_CACHE_V2!=="1"||!/^[A-Za-z0-9_-]{43}$/.test(token)||!Number.isSafeInteger(page)||page<1||page>100|| (kind==="cs"&&!/^\d{1,10}$/.test(index))){await this.tg.sendMessage(cid,"⏳ Копия устарела. Откройте комментарии снова.");return}
  let comments:Comment[]|null=null;
  if(kind==="c2"){
    const saved=await this.db.cacheStale<CommentCacheEntry>(token,"comments_v2",3*60*60_000).catch(()=>null);
    if(saved?.data.kind==="invalid"){await this.tg.sendMessage(cid,saved.data.invalidStatus==="access_restricted"?"❌ Ответы ограничены автором.":"❌ Post not found.");return}
    if(saved&&commentCacheUsable(saved.data,saved.ageMs,0,this.env))comments=saved.data.comments;
  }else{
    const saved=await this.db.cacheStale<Comment[]>(`${token}:${index}`,"comments_bot_short",180_000).catch(()=>null);
    if(saved&&saved.ageMs>=0&&Array.isArray(saved.data))comments=saved.data;
  }
  await this.tg.editMarkup(cid,cb.message!.message_id).catch(()=>{});
  if(!comments){await this.tg.sendMessage(cid,"⏳ Cache expired.");return}
  const start=page*5,current=comments.slice(start,start+5),end=start+current.length;
  if(!current.length){await this.tg.sendMessage(cid,text("no_more",lang));return}
  await this.sendComments(cid,current,start);
  if(comments.length>end){const callback=kind==="c2"?`c2:${token}:${page+1}`:`cs:${token}:${index}:${page+1}`;await this.buttons(cid,`✅ ${start+1}–${end} ${text("of",lang)} ${comments.length}`,kb([[{text:`➡️ ${text("more",lang)} (${end+1}–${Math.min(end+5,comments.length)})`,callback_data:callback}]]))}
  else await this.tg.sendMessage(cid,`✅ ${text("all",lang)} ${comments.length}.`);
 }
 private async diag(m:TgMessage){
  if(!isAdmin(this.env,m.from!.id))return;
  const counts=await this.db.accountCounts();
  const queue=Boolean(this.env.UPDATES);
  const browser=Boolean(this.env.BROWSER);
  const version=this.env.VERSION||"unknown";
  const paidHint=(!queue||!browser)
    ?"\n⚠️ Нет Queue или Browser binding.\nНужен <b>Workers Paid</b> и деплой через <code>npx wrangler deploy</code>.\nСмена git-ветки в Cloudflare сама код не выкатывает — нужен успешный Build."
    :"\n✅ Bindings на месте. Если посты не идут — Workers → Logs и Queue threadsbot-updates.";
  await this.tg.sendMessage(m.chat.id,
    `🧭 <b>Diag</b>\nversion: <code>${esc(version)}</code>\nqueue: ${queue?"✅":"❌"} UPDATES\nbrowser: ${browser?"✅":"❌"} BROWSER\naccounts: ${counts.alive||0}/${counts.total} alive\n${paidHint}\n\nЕсли version unknown — это старый main, передеплой Arena-ветку.`);
 }
 // ============================
 // УПРАВЛЕНИЕ АККАУНТАМИ
 // ============================
 private async accountsList(m:TgMessage){
  if(!isAdmin(this.env,m.from!.id))return;
  const stats:any[]=await this.db.accountStats();
  if(!stats.length){await this.tg.sendMessage(m.chat.id,"📂 Аккаунтов нет.\nПришли <b>JSON файл</b> (Cookie-Editor/Playwright) — сохраню и запущу.");return}
  let value="📂 <b>Аккаунты</b>\n\n";
  for(const s of stats)value+=`${s.is_alive?'🟢':'🔴'} <b>${esc(s.name)}</b> ⏰${s.hourly_requests}/${LIMITS.accountHourly} | 📨${s.requests_count} | ❌${s.errors_count}\n`;
  value+="\n➕ Пришли JSON файл — добавить\n🩺 /account_check\n🗑 /account_del имя\n📦 /account_export имя";
  await this.tg.sendMessage(m.chat.id,value);
 }
 private async accountCheck(m:TgMessage){
  if(!isAdmin(this.env,m.from!.id))return;
  const loading=await this.tg.sendMessage(m.chat.id,"🩺 Проверяю cookies...");
  const stats:any[]=await this.db.accountStats();
  if(!stats.length){await this.tg.deleteMessage(m.chat.id,loading.message_id).catch(()=>{});await this.tg.sendMessage(m.chat.id,"📂 Аккаунтов нет. Пришли JSON файл.");return}
  const lines:string[]=[];
  for(const a of stats){
   const d=diagnoseAccountCookies(a.name,Boolean(a.is_alive),String(a.cookies||""));
   if(d.missingKeys.includes("sessionid")) await this.db.accountMarkDead(a.name,"no sessionid");
   const mark=d.missingKeys.includes("sessionid")?'🔴':(d.isAlive?'🟢':'🔴');
   const exp=d.expiresAt?` до ${String(new Date(d.expiresAt).getUTCDate()).padStart(2,'0')}.${String(new Date(d.expiresAt).getUTCMonth()+1).padStart(2,'0')}.${new Date(d.expiresAt).getUTCFullYear()}`:' без срока';
   const extra=d.issues.length?d.issues.join('; '):`ok, ${d.cookieCount} cookies${exp}`;
   const names=d.names.length?`\n   🍪 ${esc(d.names.slice(0,20).join(', '))}${d.names.length>20?'…':''}`:"";
   lines.push(`${mark} <b>${esc(d.name)}</b>: ${extra}${names}`);
  }
  await this.tg.deleteMessage(m.chat.id,loading.message_id).catch(()=>{});
  await this.tg.sendMessage(m.chat.id,`🩺 <b>Диагностика</b>\n\n${lines.join("\n")}`);
 }
 private async accountDelete(m:TgMessage){
  if(!isAdmin(this.env,m.from!.id))return;
  const p=(m.text||"").split(/\s+/,2);
  if(p.length<2){await this.tg.sendMessage(m.chat.id,"<code>/account_del имя</code>");return}
  const name=p[1];
  const account=await this.db.accountCookie(name);
  if(account)await this.db.accountDelete(name);
  await this.tg.sendMessage(m.chat.id,`${account?`🗑 <b>${esc(name)}</b> удалён`:`❌ Аккаунт "${esc(name)}" не найден`}`);
 }
 private async accountExport(m:TgMessage){
  if(!isAdmin(this.env,m.from!.id))return;
  const p=(m.text||"").split(/\s+/,2);
  if(p.length<2){await this.tg.sendMessage(m.chat.id,"<code>/account_export имя</code>");return}
  const name=p[1];
  const account=await this.db.accountCookie(name);
  if(!account){await this.tg.sendMessage(m.chat.id,`❌ Аккаунт "${esc(name)}" не найден`);return}
  await this.tg.sendMessage(m.chat.id,"⚠️ Файл содержит cookies — доступ к аккаунту Threads. Не используй одни cookies в двух местах одновременно.");
  const bytes=new TextEncoder().encode(account.cookies);
  await this.tg.sendDocument(m.chat.id,bytes,`${name}.json`);
 }
 /** Обработка документа (JSON-файла с cookies). Подпись сообщения = имя аккаунта. */
 private async handleDocument(m:TgMessage){
  if(!isAdmin(this.env,m.from!.id))return;
  if(!m.document)return;
  const fname=m.document.file_name||"";
  if(!fname.toLowerCase().endsWith(".json")){await this.tg.sendMessage(m.chat.id,"❌ Пришли файл <b>.json</b> с cookies (Cookie-Editor или Playwright).");return}
  const caption=(m.caption||"").trim();
  const name=(caption||fname.replace(/\.json$/i,"")).replace(/\s+/g,"_");
  if(!/^[\w.\-]{2,64}$/.test(name)){await this.tg.sendMessage(m.chat.id,"❌ Недопустимое имя. Используй латиницу/цифры или подпись к файлу.");return}
  const file=await this.tg.getFile(m.document.file_id);
  if(!file){await this.tg.sendMessage(m.chat.id,"❌ Не удалось скачать файл из Telegram.");return}
  const resp=await fetch(`https://api.telegram.org/file/bot${this.env.TELEGRAM_TOKEN}/${file}`);
  if(!resp.ok){await this.tg.sendMessage(m.chat.id,`❌ Telegram file HTTP ${resp.status}`);return}
  const raw=await resp.text();
  const normalized=normalizeCookiesJson(raw);
  if(!normalized.ok){await this.tg.sendMessage(m.chat.id,`❌ ${normalized.error}`);return}
  const d=diagnoseAccountCookies(name,true,normalized.json);
  const alive=!d.missingKeys.includes("sessionid");
  await this.db.accountUpsert(name,normalized.json,alive,alive?null:"no sessionid");
  const warn=d.issues.length?`\n⚠️ ${d.issues.join('; ')}`:`\n🍪 ${d.cookieCount} cookies`;
  const names=d.names.length?`\n🍪 ${esc(d.names.slice(0,25).join(', '))}`:"";
  const hint=alive?"":"\n\nsessionid — HttpOnly. Cookie-Editor: включи HttpOnly → Export JSON → пришли файл снова.";
  await this.tg.sendMessage(m.chat.id,`${alive?"✅":"⚠️"} <b>${esc(name)}</b> — cookies в D1${alive?"":" (не живой)"}${warn}${names}${hint}\n\n/accounts — список\n🩺 /account_check`);
 }
}

/** Старые Stars-счета (до pr69), которые могли быть выставлены и оплачены после обновления. */
const LEGACY_STARS: Record<number, number> = { 7: 49, 30: 149 };

/** Срок (дней) оплаченного Stars-счёта: из payload sub_<uid>_<days>, сумма должна покрывать цену. */
export function starsPlanFor(payload: string, amount: number): { days: number } | undefined {
  const m = /^sub_\d+_(\d+)(?::[a-z0-9._]{2,30})?$/i.exec(payload || "");
  const days = m ? Number(m[1]) : 0;
  const plan = planByDays(days);
  if (plan && amount >= plan.stars) return { days: plan.days };
  // Honour invoices issued before pr148 for their full original duration.
  if ((days===30 && amount===75) || (days===90 && amount===175) || (days===365 && amount===500)) return {days};
  if (LEGACY_STARS[days] && amount >= LEGACY_STARS[days]) return { days };
  // Нестандартный payload - по сумме (самый длинный тариф, который покрывает оплата)
  const byAmount = [...PLANS].reverse().find((p) => amount >= p.stars);
  return byAmount ? { days: byAmount.days } : undefined;
}
