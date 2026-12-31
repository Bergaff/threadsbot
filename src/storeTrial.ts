import schema from "../migrations/0014_watch_trial.sql";

// The permanent row is the redemption receipt. Never create an order or charge.
export const trialDuration=72*3600000;
export async function hasTrials(db:D1Database){
  return !!await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='store_trials'").first();
}
export async function trialInfo(db:D1Database,owner:string){
  if(!await hasTrials(db))return null;
  return db.prepare(`SELECT t.author,t.expires_at,t.paused FROM store_trials t
    JOIN commerce_watch_links l ON l.telegram_user_id=t.uid WHERE l.owner_id=?`)
    .bind(owner).first<{author:string;expires_at:string;paused:number}>();
}
export async function startTrial(db:D1Database,owner:string,author:string,lang:string,postIds:string[],now:number){
  if(!postIds.length)return false;
  if(!await hasTrials(db))await db.prepare(schema.trim()).run();
  const expires=new Date(now+trialDuration).toISOString();
  const result=await db.batch([
    db.prepare(`INSERT OR IGNORE INTO store_trials(uid,owner,author,since,expires_at,lang)
      SELECT telegram_user_id,owner_id,?,?,?,? FROM commerce_watch_links l
      WHERE owner_id=? AND NOT EXISTS(SELECT 1 FROM store_active e JOIN commerce_watch_links x ON x.owner_id=e.owner_id
        WHERE x.telegram_user_id=l.telegram_user_id AND e.product IN ('premium','watch'))`)
      .bind(author,now,expires,lang,owner),
    db.prepare(`INSERT OR IGNORE INTO store_feeds(author,due,seen)
      SELECT author,?,? FROM store_trials WHERE owner=? AND since=? AND author=?`)
      .bind(now+21600000,JSON.stringify(postIds),owner,now,author),
    db.prepare(`INSERT OR IGNORE INTO store_messages(owner,author,code,body,due,created)
      SELECT owner,author,'start:trial','',?,? FROM store_trials WHERE owner=? AND since=? AND author=?`)
      .bind(now,now,owner,now,author)
  ]);
  return result[0].meta.changes===1;
}

// A paid subscription takes precedence even if purchased in another linked browser.
export const activeTrial=`SELECT t.owner,t.author,'trial' AS entitlement,t.paused,t.since,t.lang,t.uid,t.expires_at
 FROM store_trials t JOIN commerce_watch_links link ON link.owner_id=t.owner AND link.telegram_user_id=t.uid
 WHERE t.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 AND NOT EXISTS(SELECT 1 FROM store_subs s JOIN store_active e ON e.id=s.entitlement
 JOIN commerce_watch_links x ON x.owner_id=s.owner WHERE x.telegram_user_id=t.uid AND s.author=t.author)`;
export const audience="(SELECT * FROM store_following UNION ALL SELECT * FROM ("+activeTrial+") WHERE paused=0)";
export async function trialPause(db:D1Database,uid:number,author:string,paused:boolean){
  if(!await hasTrials(db))return false;
  const r=await db.prepare("UPDATE store_trials SET paused=?,since=? WHERE uid=? AND author=? AND expires_at>?")
    .bind(paused?1:0,Date.now(),uid,author,new Date().toISOString()).run();
  return !!r.meta.changes;
}
