import {movePremiumSlots,restoreRefundedSlots} from "./storeRenewal";
import { recordStep } from "./storeFunnel";
import type { Env } from "./config";
import type { TelegramUpdate, Telegram } from "./telegram";
import {
  COMMERCE_CATALOG as catalog,
  type CommerceProduct,
} from "./commerceCatalog";
export const DEFAULT_STARS: Readonly<Record<CommerceProduct, number>> = Object.freeze({
  history: 20, day: 30, export: 35, watch: 60, premium: 90,
});

export function stars(env: Env, includeLegacy = false) {
  const prices: Partial<Record<CommerceProduct, number>> = {};
  if (env.STORE_ENABLED !== "1" || !env.SITE_AUTH_SECRET || !env.TELEGRAM_TOKEN || !env.WEBHOOK_SECRET)
    return prices;
  try {
    const values = env.STORE_STARS === undefined ? DEFAULT_STARS : JSON.parse(env.STORE_STARS);
    for (const p of Object.keys(catalog) as CommerceProduct[]) {
      if (p === "export" && !includeLegacy) continue;
      const n = values[p];
      if (
        Number.isSafeInteger(n) &&
        n > 0 &&
        n <= 10000 &&
        env.STORE_PRODUCTS?.split(",").includes(p)
      )
        prices[p] = n;
    }
  } catch {}
  return prices;
}
export async function starUpdate(
  env: Env,
  update: TelegramUpdate,
  tg: Telegram,
) {
  const pre = update.pre_checkout_query,
    paid = update.message?.successful_payment,
    refund = update.message?.refunded_payment;
  const payment = pre || paid || refund;
  const order = payment?.invoice_payload;
  if (!payment || !order?.startsWith("xshop_")) return false;
  const uid = pre?.from.id || update.message?.from?.id;
  const db = env.DB,
    now = new Date().toISOString();
  const s = (q: string, ...args: unknown[]) => db.prepare(q).bind(...args);
  const row = await s(
    `SELECT o.*,l.telegram_user_id,a.event_type AS payer FROM commerce_orders o
    LEFT JOIN commerce_watch_links l ON l.owner_id=o.owner_id
    LEFT JOIN commerce_payment_events a ON a.id='xtr:'||o.id AND a.provider='stars_precheck' WHERE o.id=? AND o.currency='XTR'`,
    order,
  ).first<{
    owner_id: string;
    telegram_user_id: number|null;
    payer:string|null;
    product: CommerceProduct;
    amount_minor: number;
    status: string;
    terms_json: string;
    created_at: string;
  }>();
  const direct=row?.terms_json && JSON.parse(row.terms_json).directStars===true;
  const payer="payer:"+uid;
  const valid =
    row &&
    !!uid && (direct ? (pre ? (!row.telegram_user_id || row.telegram_user_id===uid) &&
      (row.product!=="watch" || row.telegram_user_id===uid) : row.payer===payer) : row.telegram_user_id===uid) &&
    payment.currency === "XTR" &&
    row.amount_minor === payment.total_amount;
  if (pre) {
    const enabled =
      valid &&
      stars(env, true)[row.product] === row.amount_minor &&
      !(await s(
        "SELECT 1 FROM store_switch WHERE product=? AND stopped=1",
        row.product,
      ).first());
    let allow =
      enabled &&
      row.status === "pending" &&
      Date.now() - Date.parse(row.created_at) < 900000;
    // A Telegram link is shareable. Approve only one checkout per order,
    // allowing redelivery of the very same Telegram update.
    if(allow && direct){
      const lock="xtr:"+order;
      await s(`INSERT OR IGNORE INTO commerce_payment_events
        SELECT ?,'stars_precheck',?,o.id,?,? FROM commerce_orders o
        WHERE o.id=? AND o.status='pending'`,lock,pre.id,payer,now,order).run();
      allow=!!await s("SELECT 1 FROM commerce_payment_events WHERE id=? AND provider='stars_precheck' AND provider_event_id=? AND event_type=?",lock,pre.id,payer).first();
    }
    await tg.answerPreCheckoutQuery(pre.id, !!allow);
    if (allow && row) await recordStep(db,row.owner_id,row.product,"XTR","precheck",
      JSON.parse(row.terms_json).lang==="en"?"en":"ru","");
    return true;
  }
  const charge = (paid || refund)?.telegram_payment_charge_id;
  if (!valid || !charge || !uid) throw Error("Unmatched store payment");
  if (refund) {
    const charged = await s(
      "SELECT order_id FROM commerce_payment_charges WHERE provider='stars' AND charge_id=?",
      charge,
    ).first<{order_id:string}>();
    if (charged && charged.order_id !== order) throw Error("Unmatched Stars refund");
    if (!charged && (row.status === "paid" || row.status === "fulfilled" || row.status === "refund_pending"))
      throw Error("Unknown Stars charge");
    await db.batch([
      s(
        "UPDATE commerce_orders SET status='refunded',updated_at=? WHERE id=?",
        now,
        order,
      ),
      s(
        "UPDATE commerce_entitlements SET revoked_at=coalesce(revoked_at,?) WHERE order_id=?",
        now,
        order,
      ),
      restoreRefundedSlots(db,order),
    ]);
    return true;
  }
  if(direct && await s("SELECT 1 FROM commerce_payment_charges WHERE order_id=? AND charge_id<>?",order,charge).first())
    throw Error("Duplicate Stars charge");
  const result = await db.batch([
    s(
      "INSERT OR IGNORE INTO commerce_payment_charges VALUES('stars',?,?,?,'XTR',?)",
      charge,
      order,
      row.amount_minor,
      now,
    ),
    s(
      "UPDATE commerce_orders SET status='paid',updated_at=? WHERE id=? AND status IN ('pending','cancelled') AND EXISTS(SELECT 1 FROM commerce_payment_charges WHERE provider='stars' AND charge_id=? AND order_id=?)",
      now,
      order,
      charge,
      order,
    ),
    s(
      `INSERT OR IGNORE INTO commerce_entitlements SELECT o.id,o.id,o.owner_id,o.product,o.author_id,?,strftime('%Y-%m-%dT%H:%M:%fZ',
      CASE WHEN o.product IN ('day','history','premium') THEN max(?,coalesce((SELECT max(e.expires_at) FROM commerce_entitlements e WHERE e.owner_id=o.owner_id AND e.product=o.product AND e.author_id IS o.author_id AND e.revoked_at IS NULL),?)) ELSE ? END,
      '+'||json_extract(o.terms_json,'$.durationSeconds')||' seconds'),NULL FROM commerce_orders o WHERE o.id=? AND o.status='paid' AND o.product NOT IN ('watch','export')`,
      now,
      now,
      now,
      now,
      order,
    ),
    movePremiumSlots(db,order),
    s(
      "UPDATE commerce_orders SET status='fulfilled',updated_at=? WHERE id=? AND status='paid' AND EXISTS(SELECT 1 FROM commerce_entitlements WHERE id=?)",
      now,
      order,
      order,
    ),
  ]);
  if (result[1].meta.changes)
    await tg.sendMessage(
      uid,
      JSON.parse(row.terms_json).lang === "ru"
        ? "Оплата принята. Проверить тариф в боте можно через /status. Вернитесь на сайт в том же браузере. Статус обновится автоматически. Помощь /paysupport"
        : "Payment received. Check your plan with /status. Return to the same browser. Payment status updates automatically. Help /paysupport",
    ).catch(()=>console.warn("Stars receipt message unavailable"));
  return true;
}
