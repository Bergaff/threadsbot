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

export async function funnelReport(db:D1Database) {
  // Client events cannot create a payment or delivery milestone.
  const source=`WITH steps AS (
    SELECT owner_id,product,currency,step,seen_at,lang,country,n FROM store_funnel
      WHERE day>=date('now','-13 days')
    UNION ALL
    SELECT owner_id,product,currency,'order',created_at,json_extract(terms_json,'$.lang'),'',1
      FROM commerce_orders WHERE created_at>=date('now','-13 days')
    UNION ALL
    SELECT owner_id,product,currency,
      CASE WHEN currency='XTR' AND status='pending' AND created_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')
      THEN 'expired' ELSE status END,updated_at,json_extract(terms_json,'$.lang'),'',1
      FROM commerce_orders WHERE updated_at>=date('now','-13 days') AND status!='created'
  ) `;
  return withTable(db,()=>db.batch<Record<string,unknown>>([
    db.prepare(source+`SELECT product AS Тариф,currency AS Валюта,lang AS Язык,
      count(DISTINCT CASE WHEN step='click' THEN owner_id END) AS Нажали,
      count(DISTINCT CASE WHEN step='link' THEN owner_id END) AS Привязка,
      count(DISTINCT CASE WHEN step='linked' THEN owner_id END) AS Привязали,
      count(DISTINCT CASE WHEN step='order' THEN owner_id END) AS Заказ,
      count(DISTINCT CASE WHEN step='redirect' THEN owner_id END) AS Переход,
      count(DISTINCT CASE WHEN step='precheck' THEN owner_id END) AS Предпроверка,
      count(DISTINCT CASE WHEN step IN ('paid','fulfilled','refund_pending','refunded') THEN owner_id END) AS Оплатили,
      count(DISTINCT CASE WHEN step='fulfilled' THEN owner_id END) AS Выдано,
      count(DISTINCT CASE WHEN step='refunded' THEN owner_id END) AS Возврат
      FROM steps GROUP BY product,currency,lang ORDER BY 4 DESC`),
    db.prepare(source+`SELECT datetime(s.seen_at,'+3 hours') AS МСК,substr(s.owner_id,1,10) AS Посетитель,
      l.telegram_user_id AS Telegram,s.country AS Страна,s.lang AS Язык,s.product AS Тариф,
      s.currency AS Валюта,s.step AS Этап,s.n AS Раз
      FROM steps s LEFT JOIN commerce_watch_links l ON l.owner_id=s.owner_id
      ORDER BY s.seen_at DESC, s.step='order' LIMIT 200`),
    db.prepare(`WITH clicks AS (
      SELECT owner_id,product,currency,lang,min(seen_at) AS clicked FROM store_funnel
      WHERE day>=date('now','-13 days') AND step='click' GROUP BY owner_id,product,currency,lang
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
  click:"Нажал оплату",link:"Начал привязку",linked:"Привязал Telegram",resume:"Продолжил оплату",
  redirect:"Переход к кассе или боту",blocked:"Есть другой счёт",error:"Ошибка оформления",
  order:"Создан заказ",pending:"Счёт ждёт оплаты",precheck:"Stars проверены",paid:"Оплачен",
  fulfilled:"Доступ выдан",cancelled:"Отменён",expired:"Истёк",failed:"Ошибка счёта",
  refund_pending:"Ожидает возврата",refunded:"Возврат"
};
