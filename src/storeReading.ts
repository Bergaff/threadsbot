import schema from "../migrations/0010_store_reading.sql";
import { COMMERCE_POLICY, readingDay } from "./commerceCatalog";

// Only store completed free pages, never generate progress for idle days.
export async function freeDepth(db:D1Database, owner:string|null, author:string, now:number):Promise<number> {
  const step = COMMERCE_POLICY.freePosts;
  if (!owner || !author) return step;
  const read=()=>db.prepare("SELECT depth,day FROM store_reading WHERE owner=? AND author=?")
    .bind(owner,author).first<{depth:number;day:number}>();
  const row=await read().catch(async err=>{
    if (!String(err).includes("no such table: store_reading")) throw err;
    await db.prepare(schema.trim()).run();
    return read();
  });
  return row ? Math.min(100,row.depth + (row.day < readingDay(now) ? step : 0)) : step;
}

export async function completePage(db:D1Database, owner:string, author:string, depth:number, now:number) {
  if (depth>=100 || depth<30 || depth%30!==0) return;
  await db.prepare(`INSERT INTO store_reading VALUES(?,?,?,?)
    ON CONFLICT(owner,author) DO UPDATE SET depth=excluded.depth,day=excluded.day
    WHERE excluded.day>store_reading.day AND excluded.depth>store_reading.depth`)
    .bind(owner,author,depth,readingDay(now)).run();
}
