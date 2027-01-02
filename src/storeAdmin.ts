import { deviceFunnel, realOwner, salesSummary, funnelReport, stepLabels } from "./storeFunnel";
import { storeHealth } from "./storeHealth";
import type { Env } from "./config";
import { stars } from "./storeStars";
import { enableEuro, euroReady } from "./storeSchema";
import { COMMERCE_CATALOG as catalog } from "./commerceCatalog";
import { offers, products } from "./store";
const esc = (x: unknown) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
function table(rows: Record<string, unknown>[]) {
  if (!rows.length) return "<p>Нет данных</p>";
  return (
    "<div><table><tr>" +
    Object.keys(rows[0])
      .map((k) => "<th>" + esc(k) + "</th>")
      .join("") +
    "</tr>" +
    rows
      .map(
        (r) =>
          "<tr>" +
          Object.values(r)
            .map((v) => "<td>" + esc(v) + "</td>")
            .join("") +
          "</tr>",
      )
      .join("") +
    "</table></div>"
  );
}
// Called after verifyAdmin only.
export async function storeAdmin(req: Request, env: Env) {
  const health = req.method === "GET" ? await storeHealth(env,new URL(req.url)) : null;
  const checks = health ? `<section><h2>Диагностика магазина</h2><p>Версия ${esc(env.VERSION || "не указана")}</p>
    ${table(health.rows)}<p><a href="/admin/store?telegram=1">Проверить вебхук Telegram</a></p>
    <p>Проверка настроек не создаёт счета и не подтверждает прохождение платежей.</p></section>` : "";
  if (env.STORE_ENABLED !== "1" || (health && !health.ready)) {
    // An admin can inspect the catalog even before the commerce migrations.
    if (req.method !== "GET") return new Response(null, { status: 403 });
    const names = {
      history: "Мини · 150 постов · 72 ч",
      day: "Доступ на сутки",
      export: "Экспорт CSV и HTML",
      watch: "Уведомления в Telegram",
      premium: "Premium",
    };
    return new Response(
      `<!doctype html><html lang="ru"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Продажи</title>
      <style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:16px/1.5 system-ui;max-width:640px;margin:auto;padding:20px}
      table{width:100%;border-collapse:collapse;table-layout:fixed}td,th{padding:8px;overflow-wrap:anywhere;border-bottom:1px solid #8885;text-align:left}li{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #8885}ul{padding:0}b{white-space:nowrap}code{overflow-wrap:anywhere}</style>
      <a href="/admin">← Админка</a><h1>Продажи</h1><h2>${env.STORE_ENABLED==="1" ? "Проверьте схему D1" : "Магазин выключен"}</h2>
      ${checks}<h2>Цены каталога</h2>
      <ul>${Object.values(catalog).filter(item=>item.product!=="export")
        .map(
          (p) =>
            "<li>" +
            names[p.product] +
            "<b>" +
            p.amountMinor / 100 +
            " ₽</b></li>",
        )
        .join("")}</ul>
      <p>Переменные Worker можно изменить в Settings → Variables and Secrets.</p></html>`,
      {
        headers: {
          "content-type": "text/html;charset=utf-8",
          "cache-control": "private,no-store",
          "content-security-policy":
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        },
      },
    );
  }
  if (req.method === "POST") {
    if (req.headers.get("origin") !== new URL(req.url).origin)
      return new Response(null, { status: 403 });
    const f = await req.formData(),
      p = String(f.get("product"));
    if (f.get("action") === "enable-eur") {
      if (!(await storeHealth(env, new URL("/admin/store", req.url))).ready)
        return new Response("Проверьте схему D1 до 0007", {status:409});
      await enableEuro(env.DB);
      return Response.redirect(new URL("/admin/store", req.url).href, 303);
    }
    if (!Object.hasOwn(catalog, p)) return new Response(null, { status: 400 });
    await env.DB.prepare("INSERT OR REPLACE INTO store_switch VALUES(?,?)")
      .bind(p, f.get("stop") === "1" ? 1 : 0)
      .run();
    return Response.redirect(new URL("/admin/store", req.url).href, 303);
  }
  const eur = await euroReady(env.DB);
  const funnel = await funnelReport(env.DB,env).catch(()=>null);
  const summary=await salesSummary(env).catch(()=>"");
  const devices=await deviceFunnel(env).catch(()=>null);
  const mobileHtml=`<h2>Мобильная воронка продаж · 14 дней</h2>
  <p>Уникальные покупатели на каждом этапе по устройству и способу. Переход означает попытку открыть кассу или Telegram. Возврат фиксируется при возвращении во вкладку. Чтение учитывается после выдачи доступа. Оплата подтверждена сервером. Этапы считаются независимо, тестовые покупатели исключены.</p>
  ${devices?table(devices):"Данные временно недоступны"}`;
  const funnelHtml = funnel ? `<pre style="white-space:pre-wrap;font:inherit">${esc(summary)}</pre><h2>Путь к оплате за 14 дней</h2>
  <p>Доля покупателей, у которых после выбора способа оплаты зарегистрирован платёж за тот же тариф в той же валюте и языковой версии. Возвраты показаны отдельно.</p>
  ${table(funnel[2].results)}
  <p>Уникальные покупатели на каждом этапе по тарифу, валюте и языку. Переход учитывает открытие кассы или бота и проверку счёта Telegram после сканирования QR-кода. Оплату и выдачу подтверждает сервер.</p>
  ${table(funnel[0].results)}
  <details open><summary>Действия покупателей · последние 200 записей</summary>
  <p>Один код на аккаунт сайта. Telegram ID виден после привязки. Одинаковые действия за день объединены, время последнего указано по Москве. Дни учитываются по UTC. Для отказов RollyPay показаны HTTP-код и подсказка по ответу кассы. Номер заказа для поддержки указан ниже. В новых заказах RollyPay сам предлагает доступные способы оплаты.</p>
  ${table(funnel[1].results.map(r=>({...r,Этап:stepLabels[String(r.Этап)]||r.Этап})))}</details>` : "<p>Статистика этапов временно недоступна.</p>";
  const starPrices = stars(env);
  const active = await offers(env),
    allowed = products(env);
  const [orders, traffic, watch, issues] = await env.DB.batch<
    Record<string, unknown>
  >([
    env.DB.prepare(
      `SELECT product,status,currency,count(*) AS orders,sum(amount_minor)/CASE WHEN currency='XTR' THEN 1.0 ELSE 100.0 END AS total FROM commerce_orders WHERE created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days') AND ${realOwner(env,"owner_id")} GROUP BY product,status,currency`,
    ),
    env.DB.prepare(
      "SELECT day,country,network,lang,product,event,n FROM store_events WHERE day>=date('now','-6 days') ORDER BY day DESC,n DESC LIMIT 200",
    ),
    env.DB.prepare(
      "SELECT count(*) AS subscriptions,count(distinct author) AS authors FROM store_following",
    ),
    env.DB.prepare(
      "SELECT id AS order_id,substr(owner_id,1,10) AS Посетитель,product AS Тариф,status AS Статус,currency AS Валюта,amount_minor/CASE WHEN currency='XTR' THEN 1 ELSE 100.0 END AS Сумма,CASE WHEN currency='EUR' OR json_extract(terms_json,'$.method')='intl_card' THEN 'intl_card' WHEN currency='XTR' THEN 'Stars' ELSE 'RollyPay' END AS Метод,datetime(created_at,'+3 hours') AS МСК FROM commerce_orders WHERE status IN ('created','pending','paid','refund_pending','failed') ORDER BY updated_at DESC LIMIT 50",
    ),
  ]);
  return new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Продажи</title><style>body{font:16px system-ui;max-width:920px;margin:auto;padding:20px;color:#192838}table{border-collapse:collapse;width:100%}td,th{overflow-wrap:anywhere;padding:9px;border-bottom:1px solid #ddd;text-align:left}div{overflow:auto}form{padding:8px}button{padding:6px}</style><a href="/admin">← Админка</a><h1>Продажи</h1><p>Остановка новых продаж сохраняет купленные права.</p>
<p>EN — только Telegram Stars. RU — рубли и Telegram Stars.</p>
${eur ? "" : '<form method="post"><button name="action" value="enable-eur">Обновить D1 до 0008</button></form>'}
${Object.values(catalog).filter(item=>item.product!=="export")
  .map(
    (p) =>
      '<form method="post"><input type="hidden" name="product" value="' +
      p.product +
      '">' +
      p.product +
      " · " +
      p.amountMinor / 100 +
      " ₽ " +
      (starPrices[p.product] ? "· " + starPrices[p.product] + " Stars " : "") +
      (allowed.includes(p.product)
        ? '<button name="stop" value="' +
          (active.includes(p.product) ? 1 : 0) +
          '">' +
          (active.includes(p.product) ? "Остановить" : "Разрешить") +
          "</button>"
        : "Выключено в конфигурации") +
      "</form>",
  )
  .join("")}
${mobileHtml}${funnelHtml}${checks}<h2>Заказы за 7 дней</h2>${table(orders.results)}<h2>Ожидание, ошибки и возвраты</h2>${table(issues.results)}<h2>Уведомления</h2>${table(watch.results)}<h2>Показы и выбор тарифа за 7 дней</h2><p>view — показ, select — выбор тарифа, click — клики прежних версий. Повторы учитываются.</p>${table(traffic.results)}</html>`,
    {
      headers: {
        "content-type": "text/html;charset=utf-8",
        "cache-control": "private,no-store",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      },
    },
  );
}
