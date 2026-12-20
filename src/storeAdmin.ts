import type { Env } from "./config";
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
  if (req.method === "POST") {
    if (req.headers.get("origin") !== new URL(req.url).origin)
      return new Response(null, { status: 403 });
    const f = await req.formData(),
      p = String(f.get("product"));
    if (!Object.hasOwn(catalog, p)) return new Response(null, { status: 400 });
    await env.DB.prepare("INSERT OR REPLACE INTO store_switch VALUES(?,?)")
      .bind(p, f.get("stop") === "1" ? 1 : 0)
      .run();
    return Response.redirect(new URL("/admin/store", req.url).href, 303);
  }
  const active = await offers(env),
    allowed = products(env);
  const [orders, traffic, watch, issues] = await env.DB.batch<
    Record<string, unknown>
  >([
    env.DB.prepare(
      "SELECT product,status,currency,count(*) AS orders,sum(amount_minor)/100.0 AS total FROM commerce_orders WHERE created_at>=datetime('now','-7 days') GROUP BY product,status,currency",
    ),
    env.DB.prepare(
      "SELECT day,country,network,lang,product,event,n FROM store_events WHERE day>=date('now','-6 days') ORDER BY day DESC,n DESC LIMIT 200",
    ),
    env.DB.prepare(
      "SELECT count(*) AS subscriptions,count(distinct author) AS authors FROM store_following",
    ),
    env.DB.prepare(
      "SELECT id,product,status,created_at FROM commerce_orders WHERE status IN ('paid','refund_pending','failed') ORDER BY updated_at DESC LIMIT 50",
    ),
  ]);
  return new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Продажи</title><style>body{font:16px system-ui;max-width:920px;margin:auto;padding:20px;color:#192838}table{border-collapse:collapse;width:100%}td,th{padding:9px;border-bottom:1px solid #ddd;text-align:left}div{overflow:auto}form{padding:8px}button{padding:6px}</style><a href="/admin">← Админка</a><h1>Продажи</h1><p>Остановка новых продаж сохраняет купленные права.</p>
${Object.values(catalog)
  .map(
    (p) =>
      '<form method="post"><input type="hidden" name="product" value="' +
      p.product +
      '">' +
      p.product +
      " · " +
      p.amountMinor / 100 +
      " ₽ " +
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
<h2>Заказы за 7 дней</h2>${table(orders.results)}<h2>Ожидание, ошибки и возвраты</h2>${table(issues.results)}<h2>Уведомления</h2>${table(watch.results)}<h2>Показы и клики за 7 дней</h2><p>События интерфейса, без проверки уникальности.</p>${table(traffic.results)}</html>`,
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
