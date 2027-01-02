import schema from "../migrations/0009_store_funnel.sql";

// Older dashboards may not have applied 0009 yet. Never block payment on analytics.
async function withTable<T>(db:D1Database, run:()=>Promise<T>) {
  try { return await run(); }
  catch (err) {
    if (!String(err).includes("no such table: store_funnel")) throw err;
    await db.prepare(schema.trim()).run();
    return run();
  }
}

export async function recordStep(db:D1Database, owner:string, product:string, currency:string,
  step:string, lang:string, country:string) {
  const at=new Date().toISOString();
  await withTable(db,()=>db.prepare(`INSERT INTO store_funnel VALUES(?,?,?,?,?,?,?,?,1)
    ON CONFLICT DO UPDATE SET n=n+1,seen_at=excluded.seen_at,country=excluded.country`)
    .bind(at.slice(0,10),owner,product,currency,step,lang,country,at).run())
    .catch(()=>console.warn("Store metric unavailable"));
}

export async function funnelReport(db:D1Database,env?:Env) {
  // Client events cannot create a payment or delivery milestone.
  const source=`WITH raw AS (
    SELECT owner_id,product,currency,step,seen_at,lang,country,n FROM store_funnel
      WHERE day>=date('now','-13 days') AND step NOT LIKE 'd/%'
    UNION ALL
    SELECT owner_id,product,currency,'order',created_at,json_extract(terms_json,'$.lang'),'',1
      FROM commerce_orders WHERE created_at>=date('now','-13 days')
    UNION ALL
    SELECT owner_id,product,currency,
      CASE WHEN currency='XTR' AND status='pending' AND created_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')
      THEN 'expired' ELSE status END,updated_at,json_extract(terms_json,'$.lang'),'',1
      FROM commerce_orders WHERE updated_at>=date('now','-13 days') AND status!='created'
  ), steps AS (SELECT * FROM raw WHERE ${env?realOwner(env,"owner_id"):"1"} AND step!='test_owner') `;
  return withTable(db,()=>db.batch<Record<string,unknown>>([
    db.prepare(source+`SELECT product AS Тариф,currency AS Валюта,lang AS Язык,
      count(DISTINCT CASE WHEN step='click' THEN owner_id END) AS Нажали,
      count(DISTINCT CASE WHEN step='link' THEN owner_id END) AS Привязка,
      count(DISTINCT CASE WHEN step='linked' THEN owner_id END) AS Привязали,
      count(DISTINCT CASE WHEN step='order' THEN owner_id END) AS Заказ,
      count(DISTINCT CASE WHEN step IN ('redirect','precheck') THEN owner_id END) AS Переход,
      count(DISTINCT CASE WHEN step='precheck' THEN owner_id END) AS Предпроверка,
      count(DISTINCT CASE WHEN step IN ('paid','fulfilled','refund_pending','refunded') THEN owner_id END) AS Оплатили,
      count(DISTINCT CASE WHEN step='fulfilled' THEN owner_id END) AS Выдано,
      count(DISTINCT CASE WHEN step='refunded' THEN owner_id END) AS Возврат
      FROM steps WHERE currency NOT IN ('-','trial') GROUP BY product,currency,lang ORDER BY 4 DESC`),
    db.prepare(source+`SELECT datetime(s.seen_at,'+3 hours') AS МСК,substr(s.owner_id,1,10) AS Посетитель,
      l.telegram_user_id AS Telegram,s.country AS Страна,s.lang AS Язык,s.product AS Тариф,
      s.currency AS Валюта,s.step AS Этап,s.n AS Раз
      FROM steps s LEFT JOIN commerce_watch_links l ON l.owner_id=s.owner_id
      WHERE s.step!='impression' ORDER BY s.seen_at DESC, s.step='order' LIMIT 200`),
    db.prepare(`WITH clicks AS (
      SELECT owner_id,product,currency,lang,min(seen_at) AS clicked FROM store_funnel
      WHERE day>=date('now','-13 days') AND step='click' AND ${env?realOwner(env,'owner_id'):'1'} GROUP BY owner_id,product,currency,lang
    ), buyers AS (
      SELECT c.*,EXISTS(SELECT 1 FROM commerce_orders o
        JOIN commerce_payment_charges a ON a.order_id=o.id
        WHERE o.owner_id=c.owner_id AND o.product=c.product AND o.currency=c.currency
          AND json_extract(o.terms_json,'$.lang')=c.lang AND a.confirmed_at>=c.clicked) AS converted FROM clicks c
    ) SELECT product AS Тариф,currency AS Валюта,lang AS Язык,count(*) AS Нажали,
      sum(converted) AS Оплатили,round(100.0*avg(converted),1) AS "Конверсия %"
      FROM buyers GROUP BY product,currency,lang`)
  ]));
}

export const stepLabels:Record<string,string>={
  open:"Открыл магазин",impression:"Увидел отслеживание",trial:"Включил пробный период",bot_open:"Открыл бота",view:"Увидел тариф",select:"Выбрал тариф",
  click:"Нажал оплату",link:"Начал привязку",linked:"Привязал Telegram",resume:"Продолжил оплату",
  redirect:"Переход к кассе или боту",blocked:"Есть другой счёт",error:"Ошибка оформления",
  order:"Создан заказ",pending:"Счёт ждёт оплаты",precheck:"Stars проверены",paid:"Оплачен",
  fulfilled:"Доступ выдан",cancelled:"Отменён",expired:"Истёк",failed:"Ошибка счёта",
  refund_pending:"Ожидает возврата",refunded:"Возврат"
};

import {adminIds,excludedIds,type Env} from "./config";

// Only verified admin sessions and linked excluded accounts are marked by the server.
// The owner identified by the operator in the historical checkout diagnostics was a test.
export function realOwner(env:Env,col:string){
  const ids=[...new Set([...adminIds(env),...excludedIds(env)])].filter(Number.isSafeInteger);
  const prefixes=(env.STORE_TEST_VISITORS||"").split(",").map(x=>x.trim()).filter(x=>/^[a-zA-Z0-9_-]{10}$/.test(x));
  return `${col} NOT IN (SELECT owner_id FROM commerce_watch_links WHERE telegram_user_id IN (${ids.join(",")||"0"}))
    AND ${col} NOT IN (SELECT o.owner_id FROM commerce_payment_events a JOIN commerce_orders o ON o.id=a.order_id
      JOIN commerce_payment_charges c ON c.order_id=o.id WHERE a.provider='stars_precheck' AND a.event_type IN (${ids.map(id=>"'payer:"+id+"'").join(",")||"''"}))
    AND ${col} NOT IN (SELECT owner_id FROM store_funnel WHERE step='test_owner')
    ${prefixes.map(x=>"AND substr("+col+",1,10)!='"+x+"'").join(" ")}`;
}

export async function salesSummary(env:Env,now=Date.now()){
  const db=env.DB;
  const result=await withTable(db,()=>db.batch<Record<string,number>>([1,7].map(days=>{
    const from=new Date(now-days*86400000).toISOString();
    return db.prepare(`WITH events AS (
      SELECT owner_id,step FROM store_funnel WHERE day>=substr(?1,1,10) AND seen_at>=?1 AND step!='test_owner'
      UNION ALL SELECT o.owner_id,'charged' FROM commerce_orders o JOIN commerce_payment_charges c
        ON o.id=c.order_id WHERE c.confirmed_at>=?2 AND o.status IN ('paid','fulfilled')
    ), people AS (
      SELECT owner_id,max(step='impression') seen,max(step='open') opened,max(step='view') viewed,
      max(step='select') chosen,max(step='click') clicked,max(step='bot_open') bot,
      max(step='linked') linked,max(step IN ('redirect','precheck')) sent,max(step='charged') paid,
      max(step='trial') trial,max(step='error') failed
      FROM events WHERE ${realOwner(env,"owner_id")} GROUP BY owner_id
    ) SELECT sum(seen) seen,sum(opened) opened,sum(viewed) viewed,sum(chosen) chosen,sum(clicked) clicked,
       sum(bot) bot,sum(linked) linked,sum(sent) sent,sum(paid) paid,sum(trial) trial,sum(failed) failed,
       sum(viewed AND NOT chosen AND NOT clicked AND NOT paid AND NOT trial) no_choice,
       sum(chosen AND NOT clicked AND NOT sent AND NOT paid) no_click,
       sum(clicked AND NOT sent AND NOT paid) no_send,sum(sent AND NOT paid) no_paid FROM people`).bind(from,from);
  })));
  const count=(key:string)=>result.map(r=>Number(r.results[0]?.[key]||0)).join(" / ");
  return [
    "Магазин · 24 ч / 7 дней",
    "Увидели предложение отслеживания ≈ "+count("seen"),
    "Открыли магазин "+count("opened")+" · видели тарифы "+count("viewed"),
    "Пробных запусков "+count("trial"),
    "Выбрали тариф "+count("chosen")+" · нажали оплату "+count("clicked"),
    "Открыли бота для привязки "+count("bot")+" · привязали "+count("linked"),
    "Перешли к счёту "+count("sent")+" · оплатили "+count("paid"),
    "Ошибки оформления "+count("failed"),
    "Без следующего шага за период",
    "После показа тарифа "+count("no_choice")+" · после выбора "+count("no_click"),
    "До перехода к счёту "+count("no_send")+" · после перехода "+count("no_paid"),
    "Уникальные профили магазина. Показы до входа приблизительны. Известные тесты исключены."
  ].join("\n");
}

// Checkout device is derived on the Worker. Only the server can supply the
// invoice and paid stages. Counts are unique owners per stage, not clicks.
export function checkoutDevice(req:Request){
  const ua=req.headers.get("user-agent")||"";
  return /Android/i.test(ua)?"Android":/iPhone|iPad|iPod/i.test(ua)?"iOS":"Desktop";
}
export async function deviceFunnel(env:Env){
  const result=await env.DB.prepare(`WITH orders AS (
    SELECT o.owner_id,o.currency,o.id,o.status,json_extract(o.terms_json,'$.checkoutDevice') device
    FROM commerce_orders o WHERE o.created_at>=date('now','-13 days') AND o.currency IN ('RUB','XTR')
  ), events AS (
    SELECT owner_id,currency,substr(step,3,instr(substr(step,3),'/')-1) device,
      substr(step,instr(substr(step,3),'/')+3) stage FROM store_funnel
      WHERE day>=date('now','-13 days') AND step LIKE 'd/%' AND currency IN ('RUB','XTR')
    UNION ALL SELECT o.owner_id,o.currency,o.device,'invoice' FROM orders o JOIN store_invoices i ON i.order_id=o.id
    UNION ALL SELECT o.owner_id,o.currency,o.device,'confirmed' FROM orders o JOIN commerce_payment_charges c ON c.order_id=o.id
      WHERE o.status IN ('paid','fulfilled')
  ), users AS (
    SELECT owner_id,device,currency,max(stage='offer') a,max(stage='click') b,max(stage='invoice') c,
      max(stage='redirect') d,max(stage='back') e,max(stage='confirmed') f,max(stage='read') g
    FROM events WHERE device IN ('Android','iOS','Desktop') AND ${realOwner(env,'owner_id')}
    GROUP BY owner_id,device,currency
  )
  SELECT CASE device WHEN 'Desktop' THEN 'ПК' WHEN 'iOS' THEN 'iPhone / iPad' ELSE device END Устройство,
    CASE currency WHEN 'XTR' THEN 'Stars' ELSE 'RollyPay' END Способ,
    sum(a) Предложение,sum(b) Нажали,sum(c) Счёт,sum(d) Переход,sum(e) Возврат,sum(f) Оплатили,sum(g) Читают
  FROM users GROUP BY device,currency ORDER BY currency,device`).all<Record<string,unknown>>();
  return result.results;
}
