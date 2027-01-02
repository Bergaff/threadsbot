import {startTrial,trialInfo,trialPause,trialDuration} from "./storeTrial";
import {classifyTraffic,visitorId} from "./analytics";
import {fetchPublicProfile} from "./threads";
import {movePremiumSlots,restoreRefundedSlots} from "./storeRenewal";
import {allowStoreSession} from "./storeRateLimit";
import {storeAuthorRestricted} from "./storeRestrictions";
import {readExtras,linkedSubscription} from "./storeReading";
import { nextReadingDay } from "./commerceCatalog";
import { checkoutDevice, recordStep } from "./storeFunnel";
import { stars } from "./storeStars";
import { Telegram } from "./telegram";
import type { Env } from "./config";
import {
  COMMERCE_POLICY,
  commerceTermsSnapshot,
  COMMERCE_CATALOG as catalog,
  type CommerceProduct as Product,
} from "./commerceCatalog";
import {
  createCommerceSession,
  findCommerceOwner,
  recoverCommerceSession,
  renewRecovery,
  confirmRecovery,
  commerceSessionCookie,
} from "./commerceSession";
import { createWatchLink, confirmWatchLink } from "./commerceWatchLink";
import {
  publicPostsHtml,
  publicPostsCsv,
  type PublicExportPost,
} from "./commerceExport";
import {
  reserveCommentBranch,
  releaseCommentBranch,
  confirmCommentBranch,
} from "./commerceCommentQuota";
import {
  createRollyPayment,
  lookupRollyPayment,
  rollyFailure,
  rollypayConfigured,
  rollypayTestMode,
  type RollyEvent,
} from "./rollypay";
import { postCodeOf, isPostCode } from "./postCode";
import { Database } from "./db";
import type { ProfileData, Post } from "./threads";

const headers = { "cache-control": "private, no-store" };
export const json = (data: unknown, status = 200) =>
  Response.json(data, { headers, status });
const fail = (error: string, status = 400) =>
  json({ ok: false, error }, status);
const iso = (n = Date.now()) => new Date(n).toISOString();
const id = () => crypto.randomUUID().replaceAll("-", "");
export function session(req: Request) {
  return (
    req.headers
      .get("cookie")
      ?.match(/(?:^|;\s*)__Host-commerce=([\w-]{43})(?:;|$)/)?.[1] || ""
  );
}
export async function account(req: Request, db: D1Database) {
  const t = session(req);
  return t ? findCommerceOwner(db, t, Date.now()) : null;
}
export function webProducts(env: Env) {
  if (
    env.STORE_ENABLED !== "1" ||
    !env.SITE_AUTH_SECRET ||
    !rollypayConfigured(env) ||
    !env.ROLLYPAY_TERMINAL_ID ||
    !env.ROLLYPAY_SIGNING_SECRET ||
    rollypayTestMode(env)
  )
    return [];
  return (Object.keys(catalog) as Product[]).filter((p) =>
    p !== "export" && env.STORE_PRODUCTS?.split(",").includes(p),
  );
}
export function products(env: Env) {
  return [
    ...new Set([
      ...webProducts(env),
      ...(Object.keys(stars(env)) as Product[]),
    ]),
  ];
}
export async function offers(env: Env) {
  const disabled = (
    await env.DB.prepare(
      "SELECT product FROM store_switch WHERE stopped=1",
    ).all<{ product: string }>()
  ).results;
  return products(env).filter((p) => !disabled.some((d) => d.product === p));
}
export async function rights(
  db: D1Database,
  owner: string | null,
  author: string,
) {
  if (!owner) return { all: false, history: false };
  const rows = (
    await db
      .prepare("SELECT product,author_id FROM store_active WHERE owner_id=?")
      .bind(owner)
      .all<{ product: string; author_id: string }>()
  ).results;
  const all = !!await linkedSubscription(db,owner) || rows.some((r) => r.product === "day" || r.product === "premium");
  return {
    all,
    history:
      all ||
      rows.some((r) => r.product === "history" && r.author_id === author),
  };
}
export async function limitedComments(
  req: Request,
  env: Env,
  load: () => Promise<Response>,
) {
  const code = new URL(req.url).searchParams.get("code");
  if (!isPostCode(code)) return fail("stable_post_required");
  const owner = await account(req, env.DB);
  if (!owner) return fail("session_required", 401);
  if ((await rights(env.DB, owner, "")).all) return load();
  const token = id(),
    key = "p_" + code,
    db = env.DB;
  const q = await reserveCommentBranch(db, owner, key, token, Date.now());
  if (q.kind === "limit")
    return json({ ok: false, offer: "day", retryAt: q.retryAt }, 402);
  if (q.kind === "pending") return fail("loading", 409);
  if (q.kind === "opened") return load();
  let used = false;
  try {
    const res = await load();
    const data = await res
      .clone()
      .json<{ ok: boolean; comments?: unknown[] }>()
      .catch(() => null);
    if (data?.ok && data.comments?.length) {
      used = await confirmCommentBranch(db, owner, key, token, Date.now());
      if (!used) return fail("retry", 409);
    }
    return res;
  } finally {
    if (!used) await releaseCommentBranch(db, owner, key, token, Date.now());
  }
}

// Called only after verification of the signed raw webhook body.
export async function settle(env: Env, ev: RollyEvent, test: boolean) {
  const db = env.DB,
    order = ev.order_id || "",
    status = ev.status,
    now = iso();
  const row = await db
    .prepare(
      "SELECT o.*,i.terminal FROM commerce_orders o JOIN store_invoices i ON i.order_id=o.id WHERE o.id=? AND i.payment_id=?",
    )
    .bind(order, ev.payment_id || "")
    .first<{
      amount_minor: number;
      currency: string;
      terminal: string;
      status: string;
      product: string;
      terms_json: string;
    }>();
  if (!row) return fail("invoice_pending", 503);
  if (
    test ||
    row.terminal !== env.ROLLYPAY_TERMINAL_ID ||
    (row.currency !== "RUB" && row.currency !== "EUR") ||
    ev.currency !== row.currency ||
    !/^\d+(\.\d{1,2})?$/.test(String(ev.amount)) ||
    Math.round(Number(ev.amount) * 100) !== row.amount_minor
  )
    return fail("invalid_invoice");
  const refund = status === "refunded" || status === "chargeback";
  const paid = status === "paid";
  if (!paid && !refund && status !== "expired" && status !== "canceled")
    return json({ ok: true });
  const sql = (q: string, ...args: unknown[]) => db.prepare(q).bind(...args);
  const event = sql(
    "INSERT OR IGNORE INTO commerce_payment_events VALUES(?,'rolly',?,?,?,?)",
    id(),
    ev.payment_id + ":" + status,
    order,
    status,
    now,
  );
  if (refund) {
    await db.batch([
      event,
      sql(
        "UPDATE commerce_orders SET status='refunded',updated_at=? WHERE id=?",
        now,
        order,
      ),
      sql(
        "UPDATE commerce_entitlements SET revoked_at=coalesce(revoked_at,?) WHERE order_id=?",
        now,
        order,
      ),
      restoreRefundedSlots(db,order),
    ]);
  } else if (!paid) {
    await db.batch([
      event,
      sql(
        "UPDATE commerce_orders SET status='cancelled',updated_at=? WHERE id=? AND status IN ('created','pending')",
        now,
        order,
      ),
    ]);
  } else {
    const terms = JSON.parse(row.terms_json);
    await db.batch([
      event,
      sql(
        "INSERT OR IGNORE INTO commerce_payment_charges VALUES('rolly',?,?,?,?,?)",
        ev.payment_id,
        order,
        row.amount_minor,
        row.currency,
        now,
      ),
      sql(
        "UPDATE commerce_orders SET status='paid',updated_at=? WHERE id=? AND status IN ('created','pending','cancelled')",
        now,
        order,
      ),
      sql(
        `INSERT OR IGNORE INTO commerce_entitlements
 SELECT o.id,o.id,o.owner_id,o.product,o.author_id,?,strftime('%Y-%m-%dT%H:%M:%fZ',
 CASE WHEN o.product IN ('day','history','premium') THEN max(?,coalesce((SELECT max(e.expires_at) FROM commerce_entitlements e WHERE e.owner_id=o.owner_id AND e.product=o.product AND e.author_id IS o.author_id AND e.revoked_at IS NULL),?)) ELSE ? END,?),NULL
 FROM commerce_orders o WHERE o.id=? AND o.status='paid' AND o.product NOT IN ('watch','export')`,
        now,
        now,
        now,
        now,
        "+" + terms.durationSeconds + " seconds",
        order,
      ),
      movePremiumSlots(db,order),
      sql(
        "UPDATE commerce_orders SET status='fulfilled',updated_at=? WHERE id=? AND status='paid' AND EXISTS(SELECT 1 FROM commerce_entitlements WHERE id=?)",
        now,
        order,
        order,
      ),
    ]);
  }
  return json({ ok: true });
}

export function snapshot(author: string, posts: Post[]): PublicExportPost[] {
  const map = new Map<string, PublicExportPost>();
  for (const p of posts) {
    const code = postCodeOf(p);
    if (
      !code ||
      map.has(code) ||
      (p.author && p.author.toLowerCase().replace(/^@/, "") !== author)
    )
      continue;
    map.set(code, {
      author,
      postId: code,
      text: p.text || "",
      publishedAtUtc:
        p.date && Number.isFinite(Date.parse(p.date))
          ? iso(Date.parse(p.date))
          : null,
      url: "https://www.threads.com/@" + author + "/post/" + code,
      likes: /^\d+$/.test(p.likes || "") ? Number(p.likes) : null,
      replies: /^\d+$/.test(p.replies || "") ? Number(p.replies) : null,
    });
    if (map.size === 100) break;
  }
  return [...map.values()];
}
export async function addSlot(
  db: D1Database,
  owner: string,
  author: string,
  entitlement: string,
  lang: string,
  posts: PublicExportPost[],
) {
  const now = Date.now();
  const s = (q: string, ...args: unknown[]) => db.prepare(q).bind(...args);
  const result = await db.batch([
    s(
      "DELETE FROM store_subs WHERE owner=? AND author=? AND entitlement NOT IN (SELECT id FROM store_active WHERE owner_id=?)",
      owner,
      author,
      owner,
    ),
    s(
      `INSERT OR IGNORE INTO store_subs
       SELECT ?,?,e.id,0,?,? FROM store_active e WHERE e.id=(SELECT id FROM store_active WHERE owner_id=? AND product='premium' ORDER BY expires_at DESC,id DESC LIMIT 1)
       AND (SELECT count(*) FROM store_subs WHERE entitlement=e.id)<5
       AND EXISTS(SELECT 1 FROM store_active WHERE id=? AND owner_id=? AND product='premium')`,
      owner,
      author,
      now,
      lang,
      owner,
      entitlement,
      owner,
    ),
    s(
      "INSERT OR IGNORE INTO store_feeds(author,due,seen) SELECT author,?,? FROM store_subs WHERE owner=? AND author=?",
      now + 21600000,
      JSON.stringify(posts.map((x) => x.postId)),
      owner,
      author,
    ),
  ]);
  return !!result[1].meta.changes;
}
export async function activate(
  db: D1Database,
  order: string,
  posts: PublicExportPost[],
) {
  if (!posts.length) return;
  const now = Date.now(),
    stamp = iso(now),
    data = JSON.stringify(posts);
  const s = (q: string, ...args: unknown[]) => db.prepare(q).bind(...args);
  const author = posts[0].author;
  if (new TextEncoder().encode(data).length > 1500000) return;
  await db.batch([
    s(
      `INSERT OR IGNORE INTO commerce_entitlements SELECT o.id,o.id,o.owner_id,o.product,o.author_id,?,
 strftime('%Y-%m-%dT%H:%M:%fZ',CASE WHEN o.product='watch' THEN max(?,coalesce((SELECT max(e.expires_at) FROM commerce_entitlements e WHERE e.owner_id=o.owner_id AND e.product='watch' AND e.author_id IS o.author_id AND e.revoked_at IS NULL),?)) ELSE ? END, '+'||json_extract(o.terms_json,'$.durationSeconds')||' seconds'),NULL FROM commerce_orders o
 WHERE o.id=? AND o.author_id=? AND o.status='paid' AND o.product IN ('watch','export')`,
      stamp,
      stamp,
      stamp,
      stamp,
      order,
      author,
    ),
    s(
      `INSERT OR IGNORE INTO store_exports SELECT id,owner_id,id,author_id,?,? FROM store_active WHERE id=? AND product='export'`,
      data,
      now + 86400000,
      order,
    ),
    s(
      `INSERT INTO store_subs SELECT owner_id,author_id,id,0,?,json_extract(terms_json,'$.lang') FROM commerce_orders WHERE status='paid' AND product='watch' AND id=? AND author_id=? AND EXISTS(SELECT 1 FROM store_active WHERE id=?)
 ON CONFLICT(owner,author) DO UPDATE SET entitlement=excluded.entitlement
 WHERE NOT EXISTS(SELECT 1 FROM store_active e WHERE e.id=store_subs.entitlement AND e.product='premium')`,
      now,
      order,
      author,
      order,
    ),
    s(
      "INSERT OR IGNORE INTO store_feeds(author,due,seen) SELECT author,?,? FROM store_subs WHERE entitlement=?",
      now + 21600000,
      JSON.stringify(posts.map((p) => p.postId)),
      order,
    ),
    s(
      "INSERT OR IGNORE INTO store_messages(owner,author,code,body,due,created) SELECT owner,author,'start:'||entitlement,'',?,? FROM store_subs WHERE entitlement=?",
      now,
      now,
      order,
    ),
    s(
      "UPDATE commerce_orders SET status='fulfilled',updated_at=? WHERE id=? AND status='paid' AND EXISTS(SELECT 1 FROM store_active WHERE id=?)",
      stamp,
      order,
      order,
    ),
  ]);
}
export async function storeApi(req: Request, env: Env, admin=false) {
  const db = env.DB,
    url = new URL(req.url),
    now = Date.now();
  const owner = await account(req, db);
  if (req.method === "GET" && url.pathname === "/store/download" && owner) {
    const row = await db
      .prepare(
        "SELECT x.* FROM store_exports x JOIN commerce_entitlements e ON x.entitlement=e.id WHERE x.id=? AND x.owner=? AND x.expires>? AND e.revoked_at IS NULL",
      )
      .bind(url.searchParams.get("id"), owner, now)
      .first<{ data: string; author: string }>();
    if (!row) return fail("expired", 404);
    if (await storeAuthorRestricted(db,row.author)) return fail("unavailable",410);
    const cache = await new Database(env).cache<any>(row.author, "web_profile");
    if (cache?.notFound || cache?.status === "user_not_found" || cache?.status === "access_restricted")
      return fail("unavailable", 410);
    const csv = url.searchParams.get("format") === "csv",
      posts = JSON.parse(row.data);
    return new Response(
      csv
        ? publicPostsCsv(posts)
        : publicPostsHtml(
            posts,
            url.searchParams.get("lang") === "en" ? "en" : "ru",
          ),
      {
        headers: {
          ...headers,
          "content-type": csv
            ? "text/csv;charset=utf-8"
            : "text/html;charset=utf-8",
          "content-security-policy":
            "sandbox; default-src 'none'; style-src 'unsafe-inline'",
          "content-disposition":
            "attachment; filename=threads-" +
            row.author +
            (csv ? ".csv" : ".html"),
        },
      },
    );
  }
  if (
    req.method !== "POST" ||
    req.headers.get("origin") !== url.origin ||
    req.headers.get("content-type") !== "application/json"
  )
    return fail("origin", 403);
  const body = await req.json<Record<string, string>>().catch(() => null);
  if (
    !body ||
    typeof body.action !== "string" ||
    Object.values(body).some((v) => typeof v !== "string" || v.length > 150)
  )
    return fail("input");
  const { action, product, author = "" } = body,
    lang = body.lang === "en" ? "en" : "ru";
  if (action === "recover" || (action === "init" && !owner)) {
    if (!await allowStoreSession(db,env.SITE_AUTH_SECRET || "",req.headers.get("cf-connecting-ip") || "",action,now))
      return json({ok:false,error:"rate_limited"},429);
    const newSession =
      action === "recover"
        ? await recoverCommerceSession(db, body.code, now)
        : await createCommerceSession(db, now);
    if (!newSession) return fail("recovery_failed");
    const response = json({ ok: true, recovery: newSession.recoveryCode });
    response.headers.append(
      "Set-Cookie",
      commerceSessionCookie(newSession.sessionToken),
    );
    return response;
  }
  if(action==="metric" && (admin||classifyTraffic(req.headers.get("user-agent")||"").kind!=="human"))return json({ok:true});
  if(action==="metric" && body.event==="impression"){
    await recordStep(db,owner||"anon_"+await visitorId(req,env),"watch","-","impression",lang,String(req.cf?.country||"--"));
    return json({ok:true});
  }
  if(action==="premium_hint"){
    if(env.STORE_PAUSE==="1"||!(await offers(env)).includes("premium"))return json({ok:true,show:false});
    if(owner && (await rights(db,owner,author)).all)return json({ok:true,show:false});
    return json({ok:true,show:!!stars(env).premium||lang==="ru"&&webProducts(env).includes("premium")});
  }
  if (!owner) return fail("session_required", 401);
  if(admin && ["buy","status","trial","checkout"].includes(action))await recordStep(db,owner,"admin","-","test_owner",lang,"--");
  if(action==="metric" && body.event==="open"){
    await recordStep(db,owner,"shop","-","open",lang,String(req.cf?.country||"--"));
    return json({ok:true});
  }
  const s = (q: string, ...args: unknown[]) => db.prepare(q).bind(...args);
  if(action==="metric" && ["offer","back","read"].includes(body.event) && Object.hasOwn(catalog,product) &&
      ["RUB","XTR"].includes(body.currency)){
    if(body.event!=="offer"){
      const row=await s("SELECT status FROM commerce_orders WHERE owner_id=? AND id=? AND product=? AND currency=?",
        owner,body.order||"",product,body.currency).first<{status:string}>();
      if(!row || (body.event==="read" && row.status!=="fulfilled"))return fail("check_status",409);
    }
    await recordStep(db,owner,product,body.currency,"d/"+checkoutDevice(req)+"/"+body.event,lang,"--");
    return json({ok:true});
  }
  if (action==="metric" && body.currency && Object.hasOwn(catalog,product) &&
      (["click","link","linked","resume","redirect","blocked","error","bot_open"].includes(body.event) &&
      ["RUB","EUR","XTR"].includes(body.currency) || body.currency==="trial" && ["link","linked","bot_open"].includes(body.event))) {
    if(["click","redirect"].includes(body.event))await recordStep(db,owner,product,body.currency,"d/"+checkoutDevice(req)+"/"+body.event,lang,"--");
    await recordStep(db,owner,product,body.currency,body.event,lang,String(req.cf?.country || "--"));
    return json({ok:true});
  }
  if(action==="payment_status" && body.order){
    const row=await s("SELECT status,created_at,currency,product FROM commerce_orders WHERE owner_id=? AND id=?",owner,body.order)
      .first<{status:string;created_at:string;currency:string;product:string}>();
    if(!row)return fail("check_status",404);
    return json({ok:true,product:row.product,currency:row.currency,status:row.currency==="XTR"&&row.status==="pending"&&Date.parse(row.created_at)+900000<=now?"expired":row.status});
  }
  const linked = !!(await s(
    "SELECT 1 FROM commerce_watch_links WHERE owner_id=?",
    owner,
  ).first());
  const active = await offers(env);
  if (
    action === "metric" &&
    Object.hasOwn(catalog, product) &&
    ["view", "select", "click"].includes(body.event)
  ) {
    await recordStep(db,owner,product,"-",body.event,lang,String(req.cf?.country||"--"));
    const cf = req.cf;
    const network =
      cf?.asn === 15169 ? "google" : cf?.asn === 24940 ? "hetzner" : "other";
    await s(
      "INSERT INTO store_events VALUES(?,?,?,?,?,?,1) ON CONFLICT DO UPDATE SET n=n+1",
      iso(now).slice(0, 10),
      product,
      body.event,
      cf?.country || "--",
      lang,
      network,
    ).run();
    return json({ ok: true });
  }
  if (action === "confirm_recovery") {
    return await confirmRecovery(db, session(req), body.code, now) ? json({ok:true}) : fail("recovery_failed");
  }
  if (action === "renew_recovery") {
    const recovery = await renewRecovery(db, session(req), now);
    return recovery ? json({ok:true,recovery}) : fail("session_required",401);
  }
  if (action === "checkout" && body.order) {
    const row = await s(
      `SELECT o.currency,o.created_at,o.amount_minor,i.payment_id,i.terminal FROM commerce_orders o
       LEFT JOIN store_invoices i ON i.order_id=o.id
       WHERE o.id=? AND o.owner_id=? AND o.status='pending'`,
      body.order, owner,
    ).first<{currency:string;created_at:string;amount_minor:number;payment_id:string|null;terminal:string|null}>();
    if (!row) return fail("check_status",409);
    if(lang==="en" && row.currency!=="XTR" && body.checkOnly!=="1")return fail("stars_only",409);
    if (row.currency==="XTR")
      return Date.parse(row.created_at)+900000>now
        ? row.terminal==="stars_link" && row.payment_id
          ? json({ok:true,invoiceUrl:row.payment_id,order:body.order,serverNow:Date.now(),expires:Date.parse(row.created_at)+900000})
          : json({ok:true,sent:true,order:body.order}) : fail("check_status",409);
    if (!row.payment_id || row.terminal !== env.ROLLYPAY_TERMINAL_ID) return fail("missing_url",409);
    const bill = await lookupRollyPayment(env,row.payment_id);
    if (!bill || bill.payment_id !== row.payment_id || bill.order_id !== body.order ||
        bill.payment_currency !== row.currency || Math.round(Number(bill.amount)*100) !== row.amount_minor)
      return fail("missing_url",409);
    if (bill.status === "expired" || bill.status === "canceled") {
      await s("UPDATE commerce_orders SET status='cancelled',updated_at=? WHERE id=? AND owner_id=? AND status='pending'",
        iso(now),body.order,owner).run();
      return fail("expired_invoice",409);
    }
    if (bill.status !== "created") return fail("check_status",409);
    if (body.checkOnly==="1") return json({ok:true,active:true,expires:bill.expires_at});
    if (!bill.pay_url?.startsWith("https://")) return fail("missing_url",409);
    return json({ok:true,url:bill.pay_url,order:body.order,expires:Date.parse(bill.expires_at||"")||undefined});
  }
  if (action === "init") return json({ ok: true });
  if (action === "status") {
    const preview =
      author && /^[a-z0-9_][a-z0-9._]{0,29}$/.test(author)
        ? await new Database(env).cache<ProfileData>(author, "web_profile",0,env.WEB_PROFILE_CACHE_MINUTES==="90"?90:undefined)
        : null;
    const cards=lang==="ru"?webProducts(env):[];
    const [used, orders, files, subs, plans] = await db.batch([
      s(
        "SELECT count(*) n FROM store_usage JOIN store_active ON entitlement=id WHERE owner_id=?",
        owner,
      ),
      s(
        "SELECT id,product,json_extract(terms_json,'$.eurCents') AS eur_cents,CASE WHEN currency='XTR' AND status IN ('created','pending') AND created_at<=? THEN 'cancelled' ELSE status END AS status,author_id,created_at,amount_minor,currency FROM commerce_orders WHERE owner_id=? ORDER BY status IN ('created','pending') DESC, created_at DESC LIMIT 50",
        iso(now-900000),
        owner,
      ),
      s(
        "SELECT x.id,x.author,x.expires FROM store_exports x JOIN commerce_entitlements e ON e.id=x.entitlement WHERE x.owner=? AND x.expires>? AND e.revoked_at IS NULL",
        owner,
        now,
      ),
      s(
        "SELECT author,paused,product FROM store_subs JOIN store_active ON entitlement=id WHERE owner=?",
        owner,
      ),
      s(
        "SELECT product,author_id,expires_at FROM store_active WHERE owner_id=?",
        owner,
      ),
    ]);
    return json({
      ok: true,
      linked,
      active,
      trial:linked?await trialInfo(db,owner):null,
      trialEnabled:env.STORE_PAUSE!=="1"&&active.includes("watch"),
      stars: stars(env),
      web: cards,
      webCurrency: lang==="ru"?"RUB":"XTR",
      botSubscription: linked ? await linkedSubscription(db,owner) : null,
      reading: (await readExtras(db,owner)).reading,
      freeDepth: COMMERCE_POLICY.freePosts,
      resetAt: nextReadingDay(now),
      exportsUsed: (used.results[0] as { n: number }).n,
      count: snapshot(author, preview?.posts || []).length,
      orders: orders.results,
      files: files.results,
      subs: subs.results,
      plans: plans.results,
    });
  }
  if (action === "confirm")
    return (await confirmWatchLink(db, body.token, owner, body.code, now))
      ? json({ ok: true }) : fail("code");
  if (author && !/^[a-z0-9_][a-z0-9._]{0,29}$/.test(author))
    return fail("author");
  if (["pause", "resume", "remove"].includes(action)) {
    if(action!=="remove" && linked){
      const link=await s("SELECT telegram_user_id FROM commerce_watch_links WHERE owner_id=?",owner).first<{telegram_user_id:number}>();
      if(link)await trialPause(db,link.telegram_user_id,author,action==="pause");
    }
    if (action === "remove")
      await s(
        "DELETE FROM store_subs WHERE owner=? AND author=? AND entitlement IN (SELECT id FROM store_active WHERE product='premium')",
        owner,
        author,
      ).run();
    else
      await s(
        "UPDATE store_subs SET paused=?,since=? WHERE owner=? AND author=?",
        action === "pause" ? 1 : 0,
        now,
        owner,
        author,
      ).run();
    return json({ ok: true });
  }
  if (action === "link" && author && !linked && !author.endsWith(".") && !author.includes("..")) {
    // Binding creates no subscription. Paid author-specific orders still check the profile below.
    return json({ok:true,...(await createWatchLink(db, owner, author, null, now))});
  }
  if(action==="trial"){
    if(!linked||!author||author.endsWith(".")||author.includes("..")||product!=="watch"||
      !active.includes("watch")||env.STORE_PAUSE==="1")return fail("trial_unavailable",409);
    if(await trialInfo(db,owner)||await linkedSubscription(db,owner))return fail("trial_used",409);
    if(await storeAuthorRestricted(db,author))return fail("refresh_profile");
    const pub=await fetchPublicProfile(author,{fast:true}).catch(()=>null);
    const ids=pub?.exists?snapshot(author,pub.feedPosts||[]).map(p=>p.postId):[];
    if(!ids.length)return fail("refresh_profile");
    const start=Date.now();
    if(!await startTrial(db,owner,author,lang,ids,start))return fail("trial_used",409);
    await recordStep(db,owner,"watch","-","trial",lang,String(req.cf?.country||"--"));
    return json({ok:true,expiresAt:iso(start+trialDuration)});
  }
  const p = product as Product;
  if (!Object.hasOwn(catalog, p)) return fail("product");
  if (action==="buy" && lang==="en" && body.method!=="stars")return fail("stars_only",409);
  if (action==="buy" && linked && ["history","day","premium","watch"].includes(p) && await linkedSubscription(db,owner))return fail("already_active");
  const terms = commerceTermsSnapshot(p);
  const bound = terms.authorBound ? author : null;
  const cached = bound
    ? await new Database(env).cache<ProfileData>(author, "web_profile",0,env.WEB_PROFILE_CACHE_MINUTES==="90"?90:undefined)
    : null;
  const posts = bound ? snapshot(author, cached?.posts || []) : [];
  if (
    terms.authorBound &&
    (!author ||
      !posts.length ||
      !cached?.profile ||
      cached.profile.username?.toLowerCase().replace(/^@/, "") !== author)
  )
    return fail("refresh_profile");
  if (p === "watch" && !linked) return fail("link_first");
  const existing = await s(
    "SELECT id,product FROM store_active WHERE owner_id=? AND (product='premium' OR (product=? AND author_id IS ?)) ORDER BY product='premium' DESC,expires_at DESC",
    owner,
    p,
    bound,
  ).first<{ id: string; product: string }>();
  if (action === "use" && existing) {
    if (p === "watch" && existing.product === "premium") {
      return (await addSlot(db, owner, author, existing.id, lang, posts))
        ? json({ ok: true })
        : fail("limit");
    }
    if (p === "export" && existing.product === "premium") {
      const fileId = id();
      if (new TextEncoder().encode(JSON.stringify(posts)).length > 1500000)
        return fail("too_large");
      const result = await db.batch([
        s(
          "INSERT OR IGNORE INTO store_usage SELECT ?,? WHERE (SELECT count(*) FROM store_usage WHERE entitlement=?)<5 AND EXISTS(SELECT 1 FROM store_active WHERE id=?) AND NOT EXISTS(SELECT 1 FROM store_exports WHERE entitlement=? AND author=? AND expires>?)",
          existing.id,
          fileId,
          existing.id,
          existing.id,
          existing.id,
          author,
          now,
        ),
        s(
          "INSERT INTO store_exports SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM store_usage WHERE entitlement=? AND author=?)",
          fileId,
          owner,
          existing.id,
          author,
          JSON.stringify(posts),
          now + 86400000,
          existing.id,
          fileId,
        ),
      ]);
      return result[1].meta.changes ? json({ ok: true }) : fail("limit");
    }
  }
  if (
    action === "buy" &&
    p === "export" &&
    new TextEncoder().encode(JSON.stringify(posts)).length > 1500000
  )
    return fail("too_large");
  if (action !== "buy" || !active.includes(p)) return fail("unavailable");
  if (
    (existing && !(existing.product === p && body.renew === "1" && ["day","history","watch","premium"].includes(p)) && (p !== "history" || existing.product==="premium" || (await readExtras(db,owner)).reading.paid>0)) ||
    (p === "history" && (await rights(db, owner, author)).all)
  )
    return fail("already_active");

  if (
    p === "watch" && body.renew !== "1" &&
    (await s(
      "SELECT 1 FROM store_following WHERE owner=? AND author=?",
      owner,
      author,
    ).first())
  )
    return fail("already_active");
  const xtr = body.method === "stars";
  if (!xtr && body.method !== "web") return fail("method");
  const invoiceMinor=terms.amountMinor;
  if (!xtr && ((body.currency || "RUB") !== terms.currency ||
      (body.amountMinor !== undefined && body.amountMinor !== String(invoiceMinor))))
    return fail("price_changed", 409);
  const price = xtr ? stars(env)[p] : invoiceMinor;
  if (!price || (!xtr && !webProducts(env).includes(p)))
    return fail("unavailable");
  if (xtr && (body.currency !== "XTR" || body.amountMinor !== String(price)))
    return fail("price_changed", 409);
  const order = (xtr ? "xshop_" : "shop_") + id(),
    stamp = iso(now);
  // Telegram pre-checkout rejects an invoice after 15 minutes. Release that checkout slot.
  await s("UPDATE commerce_orders SET status='cancelled',updated_at=? WHERE owner_id=? AND product=? AND author_id IS ? AND currency='XTR' AND status IN ('created','pending') AND created_at<=?",
    stamp,owner,p,bound,iso(now-900000)).run();
  const created = await s(
    "INSERT OR IGNORE INTO commerce_orders VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    order,
    owner,
    p,
    price,
    xtr ? "XTR" : terms.currency,
    terms.policyVersion,
    JSON.stringify({
      ...terms,
      lang,
      checkoutDevice:checkoutDevice(req),
      ...(xtr?{directStars:true}:{}),
      amountMinor: price,
      currency: xtr ? "XTR" : terms.currency,
    }),
    bound,
    "created",
    stamp,
    stamp,
  ).run();
  if (!created.meta.changes) return fail("pending", 409);
  if (xtr) {
    try {
      const title="Threads Viewer · "+(p==="history"?"Mini":p);
      const description=(bound?"@"+bound+" · ":"")+terms.durationSeconds/86400+
        (lang==="ru"?" дн. Разовая оплата для браузера, где создан заказ. Не пересылайте счёт.":" days. One-time payment for the browser that created this order. Do not forward.");
      const invoiceUrl=await new Telegram(env.TELEGRAM_TOKEN).createInvoiceLink(title,description,order,price);
      await db.batch([
        s("INSERT INTO store_invoices VALUES(?,?,'stars_link')",order,invoiceUrl),
        s("UPDATE commerce_orders SET status='pending' WHERE id=? AND status='created'",order)
      ]);
      return json({ok:true,invoiceUrl,order,serverNow:Date.now(),expires:now+900000});
    } catch {
      await s("UPDATE commerce_orders SET status='failed',updated_at=? WHERE id=? AND status='created'",iso(),order).run();
      return fail("invoice",502);
    }
  }
  const back = new URL(
    author ? "/@" + author : "/",
    env.SITE_URL || url.origin,
  );
  back.searchParams.set("purchases", "1");
  back.searchParams.set("lang", lang);
  const result = await createRollyPayment(env, {
    orderId: order,
    amount: price / 100,
    currency: terms.currency,
    // Omit payment_method so the hosted form offers only enabled options.
    description: "Threads Viewer " + (p==="history"?"Mini · 150 posts · 72h":p),
    successUrl: back.href,
    failUrl: back.href,
  }).catch(() => null);
  if (
    !result?.ok ||
    !result.paymentId ||
    !result.payUrl?.startsWith("https://")
  ) {
    await s(
      "UPDATE commerce_orders SET status='failed',updated_at=? WHERE id=? AND status='created'",
      iso(),order,
    ).run();
    const reason=rollyFailure(result);
    await recordStep(db,owner,p,terms.currency,reason,lang,String(req.cf?.country || "--"));
    return fail("payment_failed", 502);
  }
  await db.batch([
    s(
      "INSERT INTO store_invoices VALUES(?,?,?)",
      order,
      result.paymentId,
      env.ROLLYPAY_TERMINAL_ID,
    ),
    s(
      "UPDATE commerce_orders SET status='pending' WHERE id=? AND status='created'",
      order,
    ),
  ]);
  return json({ ok: true, url: result.payUrl,order,expires:Date.parse(result.expiresAt||"")||undefined });
}
