/** Устойчивая отметка известной недоступности автора для выдачи сохранённого экспорта. */
const key="store_author_restricted";
const scope=(author:string)=>`store_author:${author.toLowerCase()}`;
export async function markStoreAuthorRestricted(db:D1Database,author:string,observedAt:number):Promise<void>{
  const stamp=new Date(observedAt).toISOString();
  await db.prepare(`INSERT INTO bot_state(scope,state_key,value,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(scope,state_key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
    WHERE CAST(bot_state.value AS INTEGER)<=CAST(excluded.value AS INTEGER)`)
    .bind(scope(author),key,String(observedAt),stamp).run();
}
/** Очистка допустима только для публичного ответа, запрос которого начался после отметки. */
export async function clearStoreAuthorRestriction(db:D1Database,author:string,fetchStartedAt:number):Promise<void>{
  await db.prepare("DELETE FROM bot_state WHERE scope=? AND state_key=? AND CAST(value AS INTEGER)<?")
    .bind(scope(author),key,fetchStartedAt).run();
}
export async function storeAuthorRestricted(db:D1Database,author:string):Promise<boolean>{
  return !!await db.prepare("SELECT value FROM bot_state WHERE scope=? AND state_key=?")
    .bind(scope(author),key).first();
}
