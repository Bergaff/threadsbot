import schema from "../migrations/0011_store_packs.sql";
import {COMMERCE_POLICY as policy, COMMERCE_CATALOG} from "./commerceCatalog";
import {postCodeOf} from "./postCode";
import type {Post} from "./threads";

/** Only a live Premium entitlement suppresses ads for website purchases. */
export async function adFree(db:D1Database,owner:string|null) {
  if (!owner) return false;
  return !!await linkedSubscription(db,owner) || !!await db.prepare("SELECT 1 FROM store_active WHERE owner_id=? AND product='premium' LIMIT 1")
    .bind(owner).first();
}

type Ledger = { reset:number; free:string[]; packs:Record<string,string[]> };
type Row = {revision:number|null; data:string|null; id:string|null; expires_at:string};
const capacity = COMMERCE_CATALOG.history.extraPosts!;

async function readLedger(db:D1Database,owner:string) {
  const read=()=>db.prepare(`SELECT l.revision,l.data,e.id,e.expires_at FROM (SELECT ? AS user) u
    LEFT JOIN store_packs l ON l.owner=u.user
    LEFT JOIN store_active e ON e.owner_id=u.user AND e.product='history' AND e.author_id IS NULL
    ORDER BY e.expires_at,e.id`).bind(owner).all<Row>();
  try { return (await read()).results; }
  catch(error) {
    if(!String(error).includes("no such table: store_packs")) throw error;
    await db.prepare(schema.trim()).run();
    return (await read()).results;
  }
}

async function postKey(author:string,post:Post) {
  const code=postCodeOf(post);
  if(code)return code;
  const bytes=new TextEncoder().encode(JSON.stringify([author,post.date,post.text]));
  return "#"+Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("");
}

// One conditional write per page. Concurrent tabs retry against the winning balance.
export async function readExtras(db:D1Database,owner:string,author="",posts:Post[]=[],now=Date.now()){
  const keys=await Promise.all(posts.map(p=>postKey(author,p)));
  for(let attempt=0;attempt<5;attempt++){
    const rows=await readLedger(db,owner);
    const {revision,data}=rows[0];
    const old:Ledger=data?JSON.parse(data):{reset:0,free:[],packs:{}};
    const ledger:Ledger={reset:old.reset>now?old.reset:0,free:old.reset>now?old.free:[],packs:{}};
    const expiry:number[]=[];
    for(const row of rows)if(row.id){
      ledger.packs[row.id]=old.packs[row.id]||[];
      expiry.push(Date.parse(row.expires_at));
    }
    const packs=Object.values(ledger.packs);
    const seen=new Set([...ledger.free,...packs.flat()]);
    let count=0,changed=false;
    for(const key of keys){
      if(!seen.has(key)){
        const bucket=ledger.free.length<policy.bonusPosts?ledger.free:packs.find(a=>a.length<capacity);
        if(!bucket)break;
        if(bucket===ledger.free&&!ledger.reset)ledger.reset=now+policy.bonusSeconds*1000;
        bucket.push(key);
        seen.add(key);
        changed=true;
      }
      count++;
    }
    if(changed){
      const args=[JSON.stringify(ledger),Math.max(ledger.reset,...expiry)];
      const write=revision===null
        ?db.prepare("INSERT OR IGNORE INTO store_packs(data,expires,owner,revision) VALUES(?,?,?,1)").bind(...args,owner)
        :db.prepare("UPDATE store_packs SET data=?,expires=?,revision=revision+1 WHERE owner=? AND revision=?").bind(...args,owner,revision);
      if(!(await write.run()).meta.changes)continue;
    }
    return {count,reading:{free:policy.bonusPosts-ledger.free.length,reset:ledger.reset,
      paid:packs.reduce((n,a)=>n+capacity-a.length,0),expires:expiry[0]||0}};
  }
  throw new Error("Reading balance busy");
}

// Read the original entitlement on every check so refunds and expiry take effect
// in both clients without creating a second subscription or extending it twice.
export async function telegramPlan(db:D1Database,uid:number) {
  return db.prepare(`SELECT e.owner_id,e.product,e.expires_at FROM store_active e
    LEFT JOIN commerce_watch_links l ON e.owner_id=l.owner_id
    LEFT JOIN commerce_payment_events a ON a.id='xtr:'||e.order_id AND a.provider='stars_precheck'
    WHERE (CASE WHEN a.id IS NOT NULL THEN a.event_type='payer:'||CAST(?1 AS INTEGER) ELSE l.telegram_user_id=?1 END) AND (e.product IN ('premium','day') OR
      (e.product='history' AND e.author_id IS NULL))
    ORDER BY CASE e.product WHEN 'premium' THEN 0 WHEN 'day' THEN 1 ELSE 2 END,e.expires_at DESC LIMIT 1`)
    .bind(uid).first<{owner_id:string;product:"premium"|"day"|"history";expires_at:string}>();
}

export async function linkedSubscription(db:D1Database,owner:string){
  return db.prepare(`SELECT s.expires_at FROM commerce_watch_links l JOIN subscriptions s ON s.user_id=l.telegram_user_id
    WHERE l.owner_id=? AND s.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
    .bind(owner).first<{expires_at:string}>();
}
