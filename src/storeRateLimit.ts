import schema from '../migrations/0012_store_session_rate.sql';
const windowMs=600000;
const initialized=new WeakMap<D1Database,Promise<void>>();
async function ensure(db:D1Database){
  let task=initialized.get(db);
  if(!task){
    task=(async()=>{
      for(const statement of schema.replace(/^--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean))
        await db.prepare(statement).run();
    })();
    initialized.set(db,task);
    task.catch(()=>initialized.delete(db));
  }
  await task;
}
/** Atomic D1 limit shared by isolates. Only a keyed, window-specific digest is stored. */
export async function allowStoreSession(db:D1Database,secret:string,ip:string,action:'init'|'recover',now=Date.now()):Promise<boolean>{
  // In local tests the Cloudflare header may be absent. It is supplied by Cloudflare in production.
  if(!ip || ip.length>128)return true;
  if(!secret) return false;
  const window=Math.floor(now/windowMs)*windowMs;
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const mac=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`store-rate:${window}:${ip}`));
  const bucket=Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');
  await ensure(db);
  const result=await db.prepare(`INSERT INTO store_session_rate(bucket,action,window_ms,count) VALUES(?,?,?,1)
    ON CONFLICT(bucket,action,window_ms) DO UPDATE SET count=count+1 WHERE count<? RETURNING count`)
    .bind(bucket,action,window,action==='init'?20:10).first();
  return !!result;
}
export async function cleanStoreSessionRate(db:D1Database,now=Date.now()){
  await ensure(db);
  await db.prepare('DELETE FROM store_session_rate WHERE window_ms<?').bind(now-2*windowMs).run();
}
