import type { Env } from "./config";
import { Database } from "./db";
import { COMMERCE_CATALOG } from "./commerceCatalog";
import { rollypayTestMode } from "./rollypay";
import { webProducts } from "./store";
import { stars } from "./storeStars";

// Check named objects, so unrelated indexes cannot hide a missing migration.
const schema = {
  table: "commerce_orders commerce_payment_events commerce_entitlements commerce_comment_branches commerce_watch_link_intents commerce_payment_charges commerce_owners commerce_sessions commerce_recovery_codes commerce_watch_links store_invoices store_exports store_usage store_subs store_feeds store_messages store_events store_switch",
  view: "store_active store_following",
  trigger: "commerce_order_snapshot_immutable commerce_charge_matches_order commerce_charge_immutable commerce_entitlement_matches_paid_order commerce_entitlement_identity_immutable",
  index: "commerce_orders_owner_time commerce_orders_status_time commerce_payment_events_order commerce_entitlements_owner_expiry commerce_comment_branches_expiry commerce_watch_link_expiry commerce_payment_charges_order commerce_sessions_owner commerce_sessions_expiry commerce_recovery_owner store_one_checkout store_export_owner store_sub_author store_due store_send",
};

async function telegramStatus(env: Env, host: string) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getWebhookInfo`, {
      signal: AbortSignal.timeout(4000), redirect: "manual",
    });
    const data = await res.json<{ok:boolean;result?:{url:string;allowed_updates?:string[];pending_update_count?:number}}>();
    const info = data.result;
    if (!res.ok || !data.ok || !info) return "Telegram не подтвердил настройки";
    if (info.url !== `https://${env.SITE_DOMAIN || host}/telegram/${env.WEBHOOK_SECRET}`)
      return "Адрес отличается. Проверьте привязку в основной админке";
    if (info.allowed_updates?.length && !["message","callback_query","pre_checkout_query"].every(k=>info.allowed_updates!.includes(k)))
      return "Неполный список событий. Повторно привяжите бота без очистки очереди";
    return "Адрес и события совпадают. В очереди " + Number(info.pending_update_count || 0);
  } catch { return "Не удалось получить ответ Telegram"; }
}

export async function storeHealth(env: Env, url: URL) {
  const rows: {Проверка:string;Результат:string}[] = [];
  const add = (name:string, value:string) => rows.push({Проверка:name,Результат:value});
  const enabled = env.STORE_ENABLED === "1";
  add("STORE_ENABLED",enabled ? "Включён" : env.STORE_ENABLED === undefined ? "Отсутствует. Добавьте STORE_ENABLED=1" : "Выключен. Для включения задайте 1");
  const expected = Object.keys(COMMERCE_CATALOG).filter(p=>p!=="export");
  const items = env.STORE_PRODUCTS?.split(",") || [];
  const missing = expected.filter(p=>!items.includes(p));
  add("STORE_PRODUCTS", !env.STORE_PRODUCTS ? "Не задано. Для всех товаров укажите " + expected.join(",") :
    (missing.length ? "Не включены " + missing.join(", ") : "Все четыре товара") +
    (items.some(p=>p!=="export"&&!expected.includes(p)) ? ". Уберите пробелы или неизвестные коды" : ""));
  add("STORE_LIMITS",env.STORE_LIMITS==="1" ? "Включено при доступном предложении" : "Чтение без ограничений магазина");
  add("SITE_AUTH_SECRET",env.SITE_AUTH_SECRET ? "Задан" : "Отсутствует");
  let ready = false;
  try {
    const objects = (await env.DB.prepare("SELECT type,name FROM sqlite_master WHERE name GLOB 'commerce_*' OR name GLOB 'store_*'").all<{type:string;name:string}>()).results;
    const absent = Object.entries(schema).flatMap(([type,names])=>names.split(" ").filter(name=>!objects.some(o=>o.name===name&&o.type===type)));
    ready = !absent.length;
    add("Несколько браузеров Telegram", objects.some(o=>o.type==="index"&&o.name==="commerce_watch_links_telegram") ? "Миграция 0013 применена" : "Нужна миграция 0013 перед обновлением");
    add("D1 до 0007",ready ? "Все 40 объектов найдены" : "Отсутствуют " + absent.join(", "));
  } catch { add("D1","Нет доступа к схеме. Проверьте привязку DB"); }
  const credentials = (keys:(keyof Env)[])=>keys.filter(k=>!String(env[k] || "").trim());
  const pay = credentials(["ROLLYPAY_API_KEY","ROLLYPAY_SIGNING_SECRET","ROLLYPAY_TERMINAL_ID"]);
  add("RollyPay",pay.length ? "Не заданы " + pay.join(", ") : rollypayTestMode(env) ? "Тестовый режим. Продажи картой выключены" : "Параметры заданы. Товаров в конфигурации " + webProducts(env).length);
  const bot = credentials(["TELEGRAM_TOKEN","WEBHOOK_SECRET"]);
  add("Telegram Stars",bot.length ? "Не заданы " + bot.join(", ") : "Товаров с ценой " + Object.keys(stars(env)).length + (env.STORE_STARS===undefined ? " по умолчанию" : " из STORE_STARS"));
  if(!bot.length && url.searchParams.get("telegram")==="1") add("Вебхук",await telegramStatus(env,url.host));
  add("Уведомления",env.STORE_PAUSE==="1" ? "Приостановлены через STORE_PAUSE" : "Пауза не задана");
  if(enabled){
    const stamp = await new Database(env).state("store","store_cron_ok").catch(()=>null);
    const age = Math.floor((Date.now()-Number(stamp))/60000);
    add("Очередь */5 * * * *", !stamp || !Number.isFinite(age) ? "Нет отметки. После обновления подождите 5–10 минут, затем проверьте Cron Triggers" :
      "Последнее завершение " + Math.max(0,age) + " мин назад" + (age>=15 ? ". Проверьте расписание и логи Worker" : ""));
  }
  return {ready,rows};
}
