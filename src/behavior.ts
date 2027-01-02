import {manualStats,economyText} from "./economyReport";
import {Database} from "./db";
import schema from "../migrations/0015_behavior.sql";
import type {Env} from "./config";
import {classifyTraffic,parseDevice} from "./analytics";
import {account} from "./store";
import {realOwner} from "./storeFunnel";

const labels:Record<string,string>={
 busy:"Браузер занят",network:"Связь или обработка ответа",empty:"Нет публикаций",
 throttled:"Частые запросы",background_manual:"Фоновое обновление без кнопки",
 comments_budget:"Лимит комментариев",more_budget:"Лимит продолжения",away:"Закрыли или свернули",home:"Главная",loading:"Загрузка",cache:"Кэш / готовая страница",http:"HTTP",browser:"Browser Run",
 manual:"Предложена загрузка",load:"Нажали загрузить",budget:"Лимит браузера",error:"Ошибка",
 private:"Закрытый профиль",missing:"Не найден",search:"Поиск",more:"Читать дальше",
 thread:"Открыть ветку",comments:"Показ комментариев",image:"Фото",video:"Видео",
 favorite:"Избранное",share:"Поделиться профилем",copy:"Скопирован профиль",
 post_share:"Поделиться постом",tg_share:"Поделиться в Telegram",subscribe:"Подписаться",
 bot:"Открыть бота",shop:"Магазин",pay:"Нажали оплату",failure:"Ошибка оплаты",leave:"Уход при загрузке"
};
async function ready<T>(db:D1Database,fn:()=>Promise<T>){
 try{return await fn()}catch(e){
   if(!String(e).includes("no such table: behavior_pages"))throw e;
   await db.prepare(schema.trim()).run();return fn();
 }
}
async function hash(value:string){
 const buf=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
 return Array.from(new Uint8Array(buf).slice(0,16),x=>x.toString(16).padStart(2,"0")).join("");
}
export async function collectBehavior(req:Request,env:Env){
 const h=req.headers,ua=h.get("user-agent")||"";
 if(req.method!=="POST"||h.get("origin")!==new URL(req.url).origin||h.get("dnt")==="1"||
    h.get("sec-gpc")==="1"||classifyTraffic(ua).kind!=="human"||Number(h.get("content-length")||1e6)>4096)return;
 const x:any=await req.json().catch(()=>null);
 const uuid=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
 const num=(v:number,max:number)=>Number.isInteger(v)&&v>=0&&v<=max;
 if(!x||!uuid(x.visitor)||!uuid(x.page)||!num(x.seq,120)||!x.seq||!num(x.seconds,86400)||
   !num(x.depth,1000)||!num(x.posts,1000)||typeof x.author!=="string"||!/^[a-zA-Z0-9_.]{0,40}$/.test(x.author)||
   !["home","loading","cache","http","browser","manual","budget","error","private","missing","busy","network","empty","throttled"].includes(x.state)||
   !["direct","share","internal","google","yandex","telegram","external"].includes(x.source)||
   !Array.isArray(x.events)||x.events.length>64||!x.events.every((e:any)=>Array.isArray(e)&&e.length===2&&
     num(e[0],x.seconds)&&typeof e[1]==="string"&&Object.prototype.hasOwnProperty.call(labels,e[1])))return;
 const country=h.get("cf-ipcountry")||"";
 const pageId=await hash("page:"+x.page);
 const visitor=await hash("visit:"+x.visitor);
 const author=x.author?await hash(x.visitor+":"+x.author.toLowerCase()):"";
 const owner=x.events.some((e:any)=>e[1]==="pay")?await account(req,env.DB).catch(()=>null):null;
 await ready(env.DB,()=>env.DB.prepare(`INSERT INTO behavior_pages VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(page) DO UPDATE SET seq=excluded.seq,seconds=excluded.seconds,depth=excluded.depth,
   posts=excluded.posts,state=excluded.state,events=excluded.events,owner=coalesce(behavior_pages.owner,excluded.owner)
   WHERE excluded.visitor=behavior_pages.visitor AND excluded.seq>behavior_pages.seq`)
   .bind(pageId,visitor,author,Date.now()-x.seconds*1000,x.seq,/^[A-Z]{2}$/.test(country)?country:"—",
     parseDevice(ua).device,x.lang==="en"?"en":"ru",x.source,owner,x.seconds,x.depth,x.posts,x.state,JSON.stringify(x.events)).run());
}

const day=86400000;
async function overview(db:D1Database,since:number){
 return ready(db,()=>db.prepare(`SELECT count(DISTINCT visitor) people,count(*) pages,
 count(nullif(author,'')) profiles,count(case when depth>=5 then 1 end) five,
 count(case when depth>=15 then 1 end) deep,count(case when events like '%"subscribe"%' then 1 end) subs,
 count(case when events like '%"pay"%' then 1 end) pay,
 count(case when events like '%budget"%' then 1 end) budget,
 count(case when events like '%"leave"%' then 1 end) lost
 FROM behavior_pages WHERE started>=?`).bind(since).first<Record<string,number>>());
}
export async function behaviorSummary(db:D1Database,usage?:Parameters<typeof economyText>[1]){
 const since=Date.now()-day;
 const r=await overview(db,since);
 const m=await manualStats(db,since).catch(()=>null);
 return r?.pages?`Поведение за 24 ч · ${r.people} посетителей · ${r.profiles} просмотров профилей\nВидели 5+ карточек · ${r.five}, 15+ · ${r.deep}\nУшли при загрузке · ${r.lost}, лимит · ${r.budget}\nНажали «Подписаться» · ${r.subs}, оплату · ${r.pay} (по страницам)\n${economyText(m,usage)}`:"";
}
type Row=Record<string,unknown>;
function esc(v:unknown){return String(v??"—").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")}
function table(title:string,rows:Row[]){
 const tr=(r:unknown[],tag="td")=>"<tr>"+r.map(x=>"<"+tag+">"+esc(x)+"</"+tag+">").join("")+"</tr>";
 return "<section><h2>"+esc(title)+"</h2>"+(rows.length?"<div><table>"+tr(Object.keys(rows[0]),"th")+rows.map(r=>tr(Object.values(r))).join("")+"</table></div>":"Нет данных")+"</section>";
}

export async function behaviorAdmin(req:Request,env:Env){
 const db=env.DB,params=new URL(req.url).searchParams;
 const days=[1,7,14].find(n=>String(n)===params.get("days"))||1, now=Date.now(),since=now-days*day;
 const rows=async(sql:string,...args:(string|number)[])=>(await db.prepare(sql).bind(...args).all<Row>()).results;
 const r=(await overview(db,since))!;
 const m=await manualStats(db,since);
 const usage=days===1?await new Database(env).browserBreakdown24h().catch(()=>null):null;
 const depth=await rows(`WITH levels(n) AS (VALUES(3),(5),(10),(15),(30))
 SELECT n AS Карточек,count(case when posts>=n then 1 end) AS Доступно,
 count(case when depth>=n then 1 end) AS Увидели FROM levels LEFT JOIN behavior_pages ON started>=? AND author!='' GROUP BY n`,since);
 const duration=await rows(`SELECT CASE WHEN seconds<=5 THEN '0–5' WHEN seconds<=15 THEN '6–15'
 WHEN seconds<=30 THEN '16–30' WHEN seconds<=60 THEN '31–60' WHEN seconds<=180 THEN '61–180' ELSE '181+' END Секунд,
 count(*) Страниц FROM behavior_pages WHERE started>=? GROUP BY 1 ORDER BY min(seconds)`,since);
 const actions=await rows(`SELECT json_extract(e.value,'$[1]') Действие,count(*) Раз,count(distinct visitor) Посетителей
 FROM behavior_pages p,json_each(p.events) e WHERE started>=? GROUP BY 1 ORDER BY 2 DESC`,since);
 for(const a of actions)a.Действие=labels[String(a.Действие)];
 const outcomes=await rows(`SELECT state Итог,count(*) Страниц,count(case when posts between 1 and 4 then 1 end) AS "1–4 поста",
 count(case when posts=0 then 1 end) AS "Без постов" FROM behavior_pages WHERE started>=? AND author!='' GROUP BY state ORDER BY 2 DESC`,since);
 for(const o of outcomes)o.Итог=labels[String(o.Итог)];
 const repeats=await rows(`WITH visits AS (SELECT visitor,min(started) first,max(started) last,
 count(nullif(author,''))>count(distinct nullif(author,'')) again FROM behavior_pages WHERE started>=? GROUP BY visitor)
 SELECT count(case when first>=? then 1 end) "Впервые в периоде",count(case when first<? then 1 end) "Уже бывали",
 count(case when last-first>=86400000 then 1 end) "Интервал ≥ суток",
 count(case when last-first>=604800000 then 1 end) "Интервал ≥ 7 дней",
 count(case when again then 1 end) "Повтор профиля" FROM visits WHERE last>=?`,now-14*day,since,since,since);
 // Assign a confirmed order to just one observed checkout page. Don't infer sales from clicks.
 const payments=`SELECT visitor FROM (
   SELECT b.visitor,row_number() over(partition by o.id order by b.started desc,b.page) n
   FROM commerce_orders o JOIN commerce_payment_charges c ON c.order_id=o.id
   JOIN behavior_pages b ON b.owner=o.owner_id
   WHERE b.started>=? AND b.started<=unixepoch(c.confirmed_at)*1000+999
   AND o.status IN ('fulfilled','paid') AND ${realOwner(env,"o.owner_id")}
 ) WHERE n=1`;
 const segments=(paid:string,...args:number[])=>rows(`WITH paid AS (${paid}), visits AS (
 SELECT *,row_number() over(partition by visitor order by started,page) rn,
 max(events like '%"pay"%') over(partition by visitor) clicked,
 max(events like '%"subscribe"%') over(partition by visitor) sub
 FROM behavior_pages WHERE started>=?), firsts AS (
 SELECT *,visitor IN (SELECT visitor FROM paid) bought FROM visits WHERE rn=1)
 ${["country","device","lang","source"].map((k,i)=>`SELECT '${["Страна","Устройство","Язык","Источник"][i]}' Срез,
 ${k} Группа,count(*) Людей,sum(sub) Подписаться,sum(clicked) Оплата,sum(bought) Купили,
 round(100.0*sum(bought)/count(*),2) AS "%" FROM firsts GROUP BY ${k}`).join(" UNION ALL ")}
 ORDER BY 1,3 DESC`,...args,since);
 let conversion:Row[],warning="";
 try{conversion=await segments(payments,since)}catch{
   conversion=await segments("SELECT NULL visitor WHERE 0");
   warning="Данные подтверждения платежей недоступны.";
   for(const c of conversion){c.Купили=null;c["%"]=null}
 }
 const filter=params.get("v")||"";
 const timeline=await rows(`SELECT datetime(started/1000,'unixepoch','+3 hours') МСК,substr(visitor,1,10) Посетитель,
 country Страна,CASE WHEN author='' THEN 'Главная' ELSE substr(author,1,6) END Профиль,
 seconds Секунд,depth Карточек,state Итог,events Действия FROM behavior_pages
 WHERE started>=? AND (?='' OR substr(visitor,1,10)=?) ORDER BY started DESC LIMIT 100`,since,filter,filter);
 for(const t of timeline){
   t.Итог=labels[String(t.Итог)];
   t.Действия=JSON.parse(String(t.Действия)).map(([s,k]:[number,string])=>s+"с "+labels[k]).join(" → ")||"—";
 }
 return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Поведение · Threads Viewer</title><style>
 :root{color-scheme:light dark}body{max-width:1100px;margin:auto;padding:20px;font:16px/1.5 system-ui;background:light-dark(#f6f1e7,#191916);color:light-dark(#30291f,#efe8d8)}
 a{color:inherit;margin-right:14px}section{margin:16px 0;padding:16px;background:light-dark(#fffcf6,#262522);border-radius:14px}h2{font-size:19px;margin:0 0 10px}
 div{overflow:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:8px;border-bottom:1px solid #9887;white-space:nowrap}td:last-child{white-space:normal}input,button{padding:8px;font:inherit;max-width:60%}</style>
 <a href="/admin">Админка</a><a href="/admin/store">Продажи</a><h1>Поведение · ${days*24} ч</h1>
 <a href="?days=1">24 часа</a><a href="?days=7">7 дней</a><a href="?days=14">14 дней</a>
 <section><strong>${r.people} посетителей · ${r.pages} страниц · ${r.profiles} просмотров профилей</strong><br>
 Уход при загрузке · ${r.lost} страниц. Лимит браузера · ${r.budget}.</section>
 <section><h2>Ручная загрузка</h2><p style="white-space:pre-line">${esc(economyText(m,usage))}</p>
 Учитываются страницы с доступной аналитикой. Сворачивание вкладки может быть временным. Данные об уходах появятся после обновления страниц. Оценка минут доступна за 24 часа.</section>
 ${table("Глубина просмотра профиля",depth)}
 Видимость минимум 10% карточки в течение секунды. Считаем страницы, где было доступно или просмотрено хотя бы столько карточек.
 ${table("Активное время на странице",duration)}Учитываем видимую вкладку до минуты после последнего действия.
 ${table("Возвращаемость",repeats)}История за последние 14 дней для посетителей выбранного периода. Повтор включает обновления страницы.
 ${table("Загрузка профилей",outcomes)}Последнее состояние на момент отправки. Уход включает сворачивание вкладки.
 ${table("Действия и события",actions)}
 ${table("Конверсия по первому визиту в периоде",conversion)}
 ${warning} «Подписаться» и «Оплата» показывают клики уникальных посетителей. «Купили» учитывает подтверждённые покупки с привязкой к браузеру через сессию магазина, исключая тестовые заказы.
 <h2>Путь посетителя</h2><form><input type="hidden" name="days" value="${days}"><input name="v" placeholder="Код посетителя" maxlength="10" value="${/^[0-9a-f]{10}$/.test(filter)?filter:""}"><button>Показать</button> <a href="?days=${days}">Все</a></form>
 ${table("Последние 100 страниц · МСК",timeline)}
 Секунды от начала активности. Код профиля сопоставим только у одного посетителя. До 64 событий на страницу. Счётчик работает с JavaScript и учитывает DNT/GPC. Блокировки и очистка хранилища влияют на цифры.</html>`,
 {headers:{"content-type":"text/html;charset=UTF-8","cache-control":"private,no-store","referrer-policy":"no-referrer"}});
}
