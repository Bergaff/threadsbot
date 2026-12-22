/** Best-effort per-isolate protection: no durable network identifiers or external calls. */
const buckets=new Map<string,{count:number;until:number}>();
const maxEntries=10000;
export function allowStoreSession(ip:string, action:'init'|'recover', now=Date.now()):boolean {
  // Cloudflare supplies this header in production. Do not combine all unknown users.
  if(!ip || ip.length>128)return true;
  const key=action+':'+ip, limit=action==='init'?20:10, windowMs=600000;
  const old=buckets.get(key);
  if(old && old.until>now){
    if(old.count>=limit)return false;
    old.count++;return true;
  }
  if(buckets.size>=maxEntries){
    for(const [k,v] of buckets){if(v.until<=now)buckets.delete(k);}
    if(buckets.size>=maxEntries)buckets.delete(buckets.keys().next().value!);
  }
  buckets.set(key,{count:1,until:now+windowMs});
  return true;
}
