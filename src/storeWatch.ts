import {activeTrial,audience,hasTrials,trialPause} from "./storeTrial";
import {cleanStoreSessionRate} from "./storeRateLimit";
import {markStoreAuthorRestricted} from "./storeRestrictions";
import type { Env } from "./config";
import { Telegram, type TelegramUpdate } from "./telegram";
import { claimWatchLink, inspectWatchLink } from "./commerceWatchLink";
import { activate, snapshot, addSlot } from "./store";
import { fetchPublicProfile, fetchProfileWithPosts } from "./threads";
import { Database } from "./db";
import type { ProfileData } from "./threads";

const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
export async function watchBot(env: Env, u: TelegramUpdate, tg: Telegram) {
  const c = u.callback_query,
    m = c?.message || u.message,
    from = c?.from || m?.from;
  if (!from || !m || m.chat.id !== from.id) return false;
  const uid = from.id,
    txt = m.text || "",
    ru = from.language_code === "ru",
    tr = (r: string, e: string) => (ru ? r : e);
  const track = txt.match(/^\/track\s+@?([a-z0-9._]{1,30})$/i);
  if (track && !c) {
    const a = track[1].toLowerCase();
    const plan = await env.DB.prepare(
      "SELECT e.owner_id,e.id FROM store_active e JOIN commerce_watch_links l ON l.owner_id=e.owner_id WHERE l.telegram_user_id=? AND e.product='premium' ORDER BY e.expires_at DESC LIMIT 1",
    )
      .bind(uid)
      .first<{ id: string; owner_id: string }>();
    if (plan) {
      const pub = await fetchPublicProfile(a, { fast: true });
      const posts = snapshot(a, pub.feedPosts || []);
      const added =
        pub.exists &&
        posts.length &&
        (await addSlot(
          env.DB,
          plan.owner_id,
          a,
          plan.id,
          ru ? "ru" : "en",
          posts,
        ));
      await tg.sendMessage(
        uid,
        added
          ? tr("Включены уведомления для @", "Alerts enabled for @") + a
          : tr(
              "Проверьте доступность автора и свободные слоты /tracks",
              "Check profile availability and slots /tracks",
            ),
      );
      return true;
    }
  }
  const start = txt.match(/^\/start(?:@\w+)? (watch_[\w-]{43})$/)?.[1];
  const expired = tr(
    "Ссылка истекла. Вернитесь на сайт.",
    "Link expired. Return to the website.",
  );
  if (start && !c) {
    const intent = await inspectWatchLink(env.DB, start, uid, uid, Date.now());
    if (!intent) await tg.sendMessage(uid, expired);
    else
      await tg.sendMessage(
        uid,
        tr(
          "Связать Telegram с сайтом Threads Viewer для покупок и уведомлений? Подтверждайте только свой запрос со страницы @",
          "Link Telegram to Threads Viewer for purchases and alerts? Confirm only your own request from the page of @",
        ) +
          intent.author +
          ".",
        {
          inline_keyboard: [
            [
              {
                text: tr("Подтвердить", "Confirm"),
                callback_data: "w:" + start,
              },
            ],
          ],
        },
      );
    return true;
  }
  if (c?.data?.startsWith("w:watch_")) {
    const claim = await claimWatchLink(
      env.DB,
      c.data.slice(2),
      uid,
      uid,
      Date.now(),
    );
    await tg.answerCallbackQuery(c.id).catch(() => {});
    await tg.sendMessage(
      uid,
      claim
        ? tr("Введите на сайте код для @", "Enter the website code for @") +
            claim.author +
            ": <code>" +
            claim.code +
            "</code>"
        : expired,
    );
    return true;
  }
  const action = c?.data?.match(
    /^ws:(pause|resume|remove):([a-z0-9._]{1,30})$/,
  );
  const untrack = txt.match(/^\/untrack\s+@?([a-z0-9._]{1,30})$/i);
  if (!action && !untrack && !/^\/tracks(?:@\w+)?$/.test(txt)) return false;
  if (action || untrack) {
    const a = action?.[1] || "pause",
      author = action?.[2] || untrack![1].toLowerCase();
    const q =
      a === "remove"
        ? "DELETE FROM store_subs"
        : "UPDATE store_subs SET paused=" +
          (a === "resume" ? 0 : 1) +
          ",since=" +
          Date.now();
    const result = await env.DB.prepare(
      q +
        " WHERE owner IN (SELECT owner_id FROM commerce_watch_links WHERE telegram_user_id=?) AND author=?" +
        (a === "remove"
          ? " AND entitlement IN (SELECT id FROM store_active WHERE product='premium')"
          : ""),
    )
      .bind(uid, author)
      .run();
    if (c) await tg.answerCallbackQuery(c.id).catch(() => {});
    const trialChanged=a!=="remove" && await trialPause(env.DB,uid,author,a!=="resume");
    if (trialChanged || result.meta.changes)
      await tg.sendMessage(
        uid,
        tr("Настройки обновлены для @", "Settings updated for @") + author,
      );
    return !!action || trialChanged || !!result.meta.changes;
  }
  const rows = await env.DB.prepare(
    "SELECT author,paused,expires_at FROM store_subs JOIN store_active ON entitlement=store_active.id JOIN commerce_watch_links l ON l.owner_id=owner WHERE l.telegram_user_id=?",
  )
    .bind(uid)
    .all<{ author: string; paused: number; expires_at: string }>();
  if(await hasTrials(env.DB)){
    const trial=await env.DB.prepare("SELECT author,paused,expires_at FROM ("+activeTrial+") WHERE uid=?")
      .bind(uid).first<{author:string;paused:number;expires_at:string}>();
    if(trial)rows.results.push(trial);
  }
  for (const s of rows.results)
    await tg.sendMessage(
      uid,
      "@" + s.author + " · " + s.expires_at.slice(0, 10),
      controls(s.author, ru, !!s.paused),
    );
  return (
    rows.results.length > 0 && !(await new Database(env).hasSubscription(uid))
  );
}
function controls(author: string, ru: boolean, paused = false) {
  return {
    inline_keyboard: [
      [
        {
          text: paused
            ? ru
              ? "Возобновить"
              : "Resume"
            : ru
              ? "Пауза"
              : "Pause",
          callback_data: "ws:" + (paused ? "resume" : "pause") + ":" + author,
        },
        {
          text: ru ? "К профилю" : "View profile",
          url: "https://threadsviewer.online/@" + author,
        },
      ],
    ],
  };
}
export async function runStore(
  env: Env,
  fetchProfile = fetchPublicProfile,
  tg = new Telegram(env.TELEGRAM_TOKEN),
  fetchOlder = (author:string) => fetchProfileWithPosts(env,author,100,{browserOnly:true,browserPurpose:"tracking"}),
) {
  const db = env.DB,
    now = Date.now(),
    s = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args);
  const pending = await s(
    "SELECT id,author_id,product FROM commerce_orders WHERE status='paid' AND product IN ('watch','export') ORDER BY updated_at LIMIT 6",
  ).all<{ id: string; author_id: string; product: string }>();
  for (const o of pending.results) {
    const cached = await new Database(env).cache<ProfileData>(
      o.author_id,
      "web_profile",
    );
    const pub = await fetchProfile(o.author_id, { fast: true }).catch(
      () => null,
    );
    if (pub?.exists === false) await markStoreAuthorRestricted(db,o.author_id,Date.now());
    if (!pub?.exists || !pub.feedPosts?.length) {
      await s(
        "UPDATE commerce_orders SET updated_at=? WHERE id=? AND status='paid'",
        new Date(now).toISOString(),
        o.id,
      ).run();
      continue;
    }
    const posts = snapshot(
      o.author_id,
      o.product === "export" && cached?.posts?.length
        ? cached.posts
        : pub.feedPosts,
    );
    await activate(db, o.id, posts);
  }
  if (env.STORE_PAUSE === "1") return;
  const trials=await hasTrials(db);
  const following=trials?audience:"store_following";
  const lease = crypto.randomUUID();
  const due = await s(
    `UPDATE store_feeds SET lease=?,due=? WHERE author IN
 (SELECT f.author FROM store_feeds f WHERE due<=? AND EXISTS(SELECT 1 FROM ${following} v WHERE v.author=f.author) ORDER BY due LIMIT 12)
 RETURNING author,seen`,
    lease,
    now + 600000,
    now,
  ).all<{ author: string; seen: string }>();
  let backfillAttempted = false;
  for (const f of due.results) {
    const publicData = await fetchProfile(f.author, { fast: true }).catch(
      () => null,
    );
    if (publicData?.exists === false) await markStoreAuthorRestricted(db,f.author,Date.now());
    if (!publicData?.exists || !publicData.feedPosts?.length) continue;
    let posts = snapshot(f.author, publicData.feedPosts);
    if (!posts.length) continue;
    const seenIds:string[] = JSON.parse(f.seen || "[]");
    const known = new Set<string>(seenIds);
    // The first two items may be pinned; they do not prove continuity of the timeline.
    const anchors = new Set(seenIds.length > 2 ? seenIds.slice(2) : seenIds);
    let gap = anchors.size > 0 && !posts.some((p) => anchors.has(p.postId));
    if (gap && !backfillAttempted && (!trials || await s("SELECT 1 FROM store_following WHERE author=?",f.author).first())) {
      backfillAttempted = true;
      const older = await fetchOlder(f.author).catch(()=>null);
      if (older?.status === "access_restricted" || older?.status === "user_not_found") {
        await markStoreAuthorRestricted(db,f.author,Date.now());
        continue;
      }
      if (older?.status === "ok" && older.data?.source === "browser") {
        // Recheck anonymously after the browser call; never publish a browser-only
        // result when the public profile has disappeared or become inaccessible.
        const verify = await fetchProfile(f.author,{fast:true}).catch(()=>null);
        if (verify?.exists === false) await markStoreAuthorRestricted(db,f.author,Date.now());
        if (!verify?.exists || !verify.feedPosts?.length) continue;
        const extra = snapshot(f.author,older.data.posts || []);
        const unique = new Map(posts.map(p=>[p.postId,p]));
        for (const post of extra) if (!unique.has(post.postId)) unique.set(post.postId,post);
        posts = [...unique.values()].sort((a,b)=>(Date.parse(b.publishedAtUtc || "") || 0)-(Date.parse(a.publishedAtUtc || "") || 0));
        gap = !posts.some(p=>anchors.has(p.postId));
      }
    }
    const jobs = posts
      .filter((p) => !known.has(p.postId) && p.publishedAtUtc)
      .reverse()
      .map((p) =>
        s(
          `INSERT OR IGNORE INTO store_messages(owner,author,code,body,due,created)
 SELECT owner,author,?,?,?,? FROM ${following} WHERE author=? AND since<? AND EXISTS(SELECT 1 FROM store_feeds WHERE author=? AND lease=?)`,
          p.postId,
          p.text.slice(0, 480),
          now,
          now,
          f.author,
          Date.parse(p.publishedAtUtc!),
          f.author,
          lease,
        ),
      );
    // Never discard the last overlap anchor when the source returned only a short window.
    // The bounded backfill may fail or not reach the anchor: alert and retry rather
    // than silently treating the newer window as complete history.
    if (gap) jobs.push(s(
      `INSERT OR IGNORE INTO store_messages(owner,author,code,body,due,created)
       SELECT owner,author,?,'',?,? FROM ${following} WHERE author=? AND since<?
       AND EXISTS(SELECT 1 FROM store_feeds WHERE author=? AND lease=?)`,
      'gap:' + [...known][0],now,now,f.author,now,f.author,lease,
    ));
    const seen = gap ? f.seen : JSON.stringify(
      [...new Set([...posts.map((p) => p.postId), ...known])].slice(0, 300),
    );
    await db.batch([
      ...jobs,
      s(
        "UPDATE store_feeds SET seen=?,due=?,lease=NULL,gap=? WHERE author=? AND lease=?",
        seen,
        now + (gap ? 3600000 : 21600000),
        gap ? 1 : 0,
        f.author,
        lease,
      ),
    ]);
  }
  await s(
    `INSERT OR IGNORE INTO store_messages(owner,author,code,body,due,created)
 SELECT owner,author,'expiry:'||entitlement,'',?,? FROM ${following} WHERE expires_at<=?`,
    now,
    now,
    new Date(now + 86400000).toISOString(),
  ).run();
  const queue = await s(
    `UPDATE store_messages SET due=?,attempts=attempts+1 WHERE id IN (SELECT id FROM store_messages WHERE sent IS NULL AND due<=? AND attempts<7 ORDER BY due,id LIMIT 20) RETURNING *`,
    now + 180000,
    now,
  ).all<{
    id: number;
    author: string;
    owner: string;
    code: string;
    body: string;
    attempts: number;
    created: number;
  }>();
  for (const item of queue.results) {
    const sub = await s(
      `SELECT uid,lang,entitlement FROM ${following} WHERE owner=? AND author=? AND since<=?`,
      item.owner,
      item.author,
      item.created,
    ).first<{ uid: number; lang: string; entitlement:string }>();
    if (!sub) {
      await s("DELETE FROM store_messages WHERE id=?", item.id).run();
      continue;
    }
    const ru = sub.lang === "ru",
      author = item.author,
      link = "https://threadsviewer.online/@" + author;
    if(item.code.endsWith(":trial") && sub.entitlement!=="trial"){
      await s("DELETE FROM store_messages WHERE id=?",item.id).run();
      continue;
    }
    const msg = item.code==="start:trial"
      ? (ru?"Бесплатные уведомления на 3 дня включены для @":"Free alerts for 3 days enabled for @")+author+(ru?". Без автопродления. /tracks":". No automatic renewal. /tracks")
      : item.code==="expiry:trial"
      ? (ru?"Пробные уведомления скоро закончатся. Списаний не будет. ":"Trial alerts end soon. You won’t be charged. ")+'<a href="'+link+'?alerts=1&amp;lang='+sub.lang+'">'+(ru?"Продолжить отслеживание @":"Continue tracking @")+author+'</a>'
      : item.code.startsWith("start:")
      ? (ru ? "Слежение включено для @" : "Alerts activated for @") +
        author +
        " · /tracks"
      : item.code.startsWith("gap:")
        ? (ru ? "Часть публикаций могла быть пропущена: источник показал неполную ленту. Проверьте профиль вручную." : "Some posts may have been missed because the source returned an incomplete feed. Please check the profile manually.") +
          ' · <a href="' + link + '">@' + author + '</a>'
      : item.code.startsWith("expiry:")
        ? (ru ? "Наблюдение скоро закончится" : "Monitoring expires soon") +
          ' · <a href="' +
          link +
          '">@' +
          author +
          "</a>"
        : "<b>@" +
          author +
          "</b>\n" +
          escape(item.body || (ru ? "Новая публикация" : "New post")) +
          '\n<a href="' +
          link +
          "/post/" +
          item.code +
          '">' +
          (ru ? "Открыть пост" : "Open post") +
          "</a>";
    try {
      const sent = await tg.sendMessage(sub.uid, msg, controls(author, ru));
      await s(
        "UPDATE store_messages SET sent=?,body='' WHERE id=?",
        sent.message_id,
        item.id,
      ).run();
    } catch (e) {
      if (sub.entitlement==="trial" && /blocked|forbidden|deactivated/i.test(String(e)))await trialPause(db,sub.uid,author,true);
      if (/blocked|forbidden|deactivated/i.test(String(e)))
        await s(
          "UPDATE store_subs SET paused=1 WHERE owner=?",
          item.owner,
        ).run();
      const wait = Number(String(e).match(/retry after (\d+)/i)?.[1] || 0);
      await s(
        "UPDATE store_messages SET due=? WHERE id=?",
        now + 1000 * Math.max(wait, 60 * 2 ** item.attempts),
        item.id,
      ).run();
    }
  }
}
export async function cleanStore(db: D1Database) {
  await cleanStoreSessionRate(db).catch(()=>{});
  await db.prepare("DELETE FROM store_packs WHERE expires<=?").bind(Date.now()).run().catch(()=>{});
  await db.prepare("DELETE FROM store_funnel WHERE day<date('now','-13 days')").run().catch(()=>{});
  const now = Date.now(),
    past = new Date(now - 86400000).toISOString();
  await db.batch([
    db.prepare("DELETE FROM store_exports WHERE expires<=?").bind(now),
    db
      .prepare("DELETE FROM commerce_comment_branches WHERE expires_at_ms<=?")
      .bind(now),
    db
      .prepare("DELETE FROM commerce_watch_link_intents WHERE expires_ms<=?")
      .bind(now),
    db
      .prepare("DELETE FROM store_messages WHERE created<?")
      .bind(now - 7 * 86400000),
    db
      .prepare(
        "UPDATE commerce_orders SET status='refund_pending' WHERE status='paid' AND created_at<?",
      )
      .bind(past),
    db
      .prepare(
        "UPDATE commerce_orders SET status='cancelled' WHERE status IN ('created','pending') AND created_at<?",
      )
      .bind(past),
  ]);
}
