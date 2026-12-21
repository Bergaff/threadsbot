import {COMMERCE_POLICY} from "./commerceCatalog";
/** Сессии покупок сайта. Маршруты в store.ts. */
const enc=new TextEncoder();
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
// Предлагаемый срок первой реализации, не срок купленного права и не продление оплаты.
export const COMMERCE_SESSION_SECONDS=COMMERCE_POLICY.sessionLifetimeSeconds;
function randomToken():string {
  const bytes=crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
async function digest(kind:"session"|"recovery", token:string):Promise<string> {
  const bytes=await crypto.subtle.digest("SHA-256",enc.encode(`commerce:${kind}:${token}`));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
}
function validNow(now:number):boolean {
  return Number.isSafeInteger(now) && now>=0 && now<=Number.MAX_SAFE_INTEGER-COMMERCE_SESSION_SECONDS*1000;
}
export type NewCommerceSession={ownerId:string; sessionToken:string; recoveryCode:string; expiresAt:number};

/** Возвращаем код лишь при создании; храним только хеши, без IP и идентификаторов Telegram. */
export async function createCommerceSession(db:D1Database, now:number):Promise<NewCommerceSession> {
  if(!validNow(now))throw new RangeError("Invalid time");
  const ownerId=randomToken(),sessionToken=randomToken(),recoveryCode=randomToken();
  const sessionHash=await digest("session",sessionToken),recoveryHash=await digest("recovery",recoveryCode);
  const expiresAt=now+COMMERCE_SESSION_SECONDS*1000;
  await db.batch([
    db.prepare("INSERT INTO commerce_owners(id,created_ms) VALUES(?,?)").bind(ownerId,now),
    db.prepare("INSERT INTO commerce_sessions(token_hash,owner_id,created_ms,expires_ms) VALUES(?,?,?,?)").bind(sessionHash,ownerId,now,expiresAt),
    db.prepare("INSERT INTO commerce_recovery_codes(code_hash,owner_id,created_ms) VALUES(?,?,?)").bind(recoveryHash,ownerId,now),
  ]);
  return {ownerId,sessionToken,recoveryCode,expiresAt};
}

export async function findCommerceOwner(db:D1Database, sessionToken:string, now:number):Promise<string|null> {
  if(!TOKEN.test(sessionToken)||!validNow(now))return null;
  const row=await db.prepare("SELECT owner_id FROM commerce_sessions WHERE token_hash=? AND revoked_ms IS NULL AND expires_ms>?")
    .bind(await digest("session",sessionToken),now).first<{owner_id:string}>();
  return row?.owner_id||null;
}

/**
 * Одноразовый recovery: все SQL в атомарном D1 batch. Старые сессии отзываются,
 * а пользователю выдаётся новый recovery-код. Не вызывать без защиты от перебора и CSRF.
 * Если ответ потерян после commit, интерфейсу понадобится отдельная процедура восстановления.
 */
export async function recoverCommerceSession(db:D1Database, code:string, now:number):Promise<NewCommerceSession|null> {
  if(!TOKEN.test(code)||!validNow(now))return null;
  const sessionToken=randomToken(),recoveryCode=randomToken();
  const oldHash=await digest("recovery",code),sessionHash=await digest("session",sessionToken),newHash=await digest("recovery",recoveryCode);
  const expiresAt=now+COMMERCE_SESSION_SECONDS*1000;
  const results=await db.batch([
    db.prepare(`INSERT INTO commerce_sessions(token_hash,owner_id,created_ms,expires_ms)
      SELECT ?,owner_id,?,? FROM commerce_recovery_codes WHERE code_hash=? AND used_ms IS NULL
      RETURNING owner_id`).bind(sessionHash,now,expiresAt,oldHash),
    db.prepare(`UPDATE commerce_recovery_codes SET used_ms=?,used_by_session_hash=?
      WHERE code_hash=? AND used_ms IS NULL AND EXISTS (SELECT 1 FROM commerce_sessions s WHERE s.token_hash=? AND s.owner_id=commerce_recovery_codes.owner_id)`)
      .bind(now,sessionHash,oldHash,sessionHash),
    db.prepare(`INSERT INTO commerce_recovery_codes(code_hash,owner_id,created_ms)
      SELECT ?,owner_id,? FROM commerce_recovery_codes WHERE code_hash=? AND used_by_session_hash=?`)
      .bind(newHash,now,oldHash,sessionHash),
    db.prepare(`UPDATE commerce_sessions SET revoked_ms=? WHERE owner_id=(SELECT owner_id FROM commerce_recovery_codes WHERE code_hash=? AND used_by_session_hash=?)
      AND token_hash<>? AND revoked_ms IS NULL`).bind(now,oldHash,sessionHash,sessionHash),
  ]);
  const first=results[0]?.results?.[0] as {owner_id?:unknown}|undefined;
  if(typeof first?.owner_id!=="string")return null;
  return {ownerId:first.owner_id,sessionToken,recoveryCode,expiresAt};
}

/** Для HTTPS-обработчика; хранить токен в JS/localStorage нельзя. */
export function commerceSessionCookie(token:string, maxAge=COMMERCE_SESSION_SECONDS):string {
  if(!TOKEN.test(token)||!Number.isSafeInteger(maxAge)||maxAge<0||maxAge>COMMERCE_SESSION_SECONDS)throw new RangeError("Invalid cookie");
  return `__Host-commerce=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

// Replace only the current owner's unused code while their session is still valid.
export async function renewRecovery(db:D1Database, token:string, now:number) {
  const hash=await digest("session",token), code=randomToken();
  const current="SELECT owner_id FROM commerce_sessions WHERE token_hash=? AND revoked_ms IS NULL AND expires_ms>?";
  const [,insert]=await db.batch([
    db.prepare("DELETE FROM commerce_recovery_codes WHERE used_ms IS NULL AND owner_id IN ("+current+")").bind(hash,now),
    db.prepare("INSERT INTO commerce_recovery_codes(code_hash,owner_id,created_ms) SELECT ?,owner_id,? FROM ("+current+")")
      .bind(await digest("recovery",code),now,hash,now)
  ]);
  return insert.meta.changes ? code : null;
}
