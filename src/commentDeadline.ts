export class CommentDeadlineError extends Error { constructor(){super("comment deadline exceeded");this.name="CommentDeadlineError";} }
/** Optional: 1..120 seconds; absent or invalid means the original uncapped path. */
export function commentDeadlineMs(value?:string):number {
  if (!value || !/^\d+$/.test(value)) return 0;
  const seconds=Number(value); return Number.isInteger(seconds) && seconds>=1 && seconds<=120 ? seconds*1000 : 0;
}
/** A late successful resource acquisition is disposed instead of being leaked. */
export async function beforeCommentDeadline<T>(work:Promise<T>, deadline:number, onTimeout?:()=>void, onLate?:(value:T)=>void):Promise<T> {
  if (!deadline) return work;
  if (deadline <= Date.now()) {
    try { onTimeout?.(); } catch {}
    void work.then(value => { if (onLate) { try { onLate(value); } catch {} } }, () => {});
    throw new CommentDeadlineError();
  }
  let timer:ReturnType<typeof setTimeout>|undefined, expired=false;
  const wrapped=work.then(value=>{if(expired && onLate) {try {onLate(value);} catch {}} return value;});
  const timeout=new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{expired=true;try{onTimeout?.();}catch{} reject(new CommentDeadlineError());},Math.max(0,deadline-Date.now()));
  });
  try { return await Promise.race([wrapped,timeout]); }
  finally { if(timer!==undefined) clearTimeout(timer); }
}
