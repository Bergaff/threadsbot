import {COMMERCE_POLICY} from "./commerceCatalog";

/** Этот слой только связывает учётные записи. Активация мониторинга выполняется отдельно. */
const encoder=new TextEncoder();
const tokenPattern=/^watch_[A-Za-z0-9_-]{43}$/;
const hash=async(value:string):Promise<string>=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(value))),b=>b.toString(16).padStart(2,"0")).join("");
function randomToken():string {
  const bytes=crypto.getRandomValues(new Uint8Array(32));
  return `watch_${btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")}`;
}
function randomCode():string {
  // Отбрасываем смещённый хвост, чтобы все шестизначные коды были равновероятны.
  const max=4_294_000_000;
  let n:number; do { n=crypto.getRandomValues(new Uint32Array(1))[0]; } while(n>=max);
  return String(n%1_000_000).padStart(6,"0");
}
function validTime(now:number):boolean {return Number.isSafeInteger(now)&&now>=0&&now<=Number.MAX_SAFE_INTEGER-COMMERCE_POLICY.linkingLifetimeSeconds*1000;}
function validToken(token:string):boolean{return tokenPattern.test(token);}

/** Вызывающий обязан заранее проверить владение сессией и публичную доступность автора. */
export async function createWatchLink(db:D1Database, ownerId:string, author:string, stableAuthorId:string|null, now:number):Promise<{startParameter:string;expiresAt:number}> {
  const normalized=author.toLowerCase();
  if(!ownerId || !validTime(now) || !/^[a-z0-9._]{1,30}$/.test(normalized) || normalized.startsWith(".") || normalized.endsWith(".") || normalized.includes("..") || (stableAuthorId!==null && (!stableAuthorId || stableAuthorId.length>128))) throw new RangeError("Invalid watch intent");
  const startParameter=randomToken(), expiresAt=now+COMMERCE_POLICY.linkingLifetimeSeconds*1000;
  await db.prepare(`INSERT INTO commerce_watch_link_intents(token_hash,owner_id,author,stable_author_id,state,created_ms,expires_ms)
    VALUES(?,?,?,?,'waiting',?,?)`).bind(await hash(startParameter),ownerId,normalized,stableAuthorId,now,expiresAt).run();
  return {startParameter,expiresAt};
}

/** Предпросмотр автора нужен до согласия в боте; он не закрепляет чат и не изменяет намерение. */
export async function inspectWatchLink(db:D1Database, token:string, telegramUserId:number, chatId:number, now:number):Promise<{author:string}|null> {
  if(!validToken(token)||!validTime(now)||!Number.isSafeInteger(telegramUserId)||telegramUserId<=0||chatId!==telegramUserId)return null;
  return await db.prepare("SELECT author FROM commerce_watch_link_intents WHERE token_hash=? AND state='waiting' AND expires_ms>?")
    .bind(await hash(token),now).first<{author:string}>() || null;
}

/** Только после явного подтверждения бота в личном чате. Код показывают пользователю в Telegram. */
export async function claimWatchLink(db:D1Database, token:string, telegramUserId:number, chatId:number, now:number):Promise<{code:string;author:string}|null> {
  if(!validToken(token)||!validTime(now)||!Number.isSafeInteger(telegramUserId)||telegramUserId<=0||chatId!==telegramUserId)return null;
  const code=randomCode();
  const claimed=await db.prepare(`UPDATE commerce_watch_link_intents SET state='claimed',telegram_user_id=?,code_hash=?
    WHERE token_hash=? AND state='waiting' AND expires_ms>? RETURNING author`)
    .bind(telegramUserId,await hash(`${token}:${code}`),await hash(token),now).first<{author:string}>();
  return claimed ? {code,author:claimed.author} : null;
}

/** Исходная сессия подтверждает код; неправильный код блокирует намерение после пяти попыток. */
export async function confirmWatchLink(db:D1Database, token:string, ownerId:string, code:string, now:number):Promise<{telegramUserId:number;author:string;stableAuthorId:string|null}|null> {
  if(!validToken(token)||!ownerId||!/^\d{6}$/.test(code)||!validTime(now))return null;
  const codeHash=await hash(`${token}:${code}`), tokenHash=await hash(token);
  // Связь и погашение выполняются одним batch: при конфликте чужой учётной записи
  // намерение не погашается и ни одна из сторон не перепривязывается автоматически.
  const result=await db.batch([
    db.prepare(`INSERT INTO commerce_watch_links(owner_id,telegram_user_id,created_ms)
      SELECT owner_id,telegram_user_id,? FROM commerce_watch_link_intents
      WHERE token_hash=? AND owner_id=? AND code_hash=? AND state='claimed' AND expires_ms>?
      ON CONFLICT DO NOTHING`).bind(now,tokenHash,ownerId,codeHash,now),
    db.prepare(`UPDATE commerce_watch_link_intents SET
      state=CASE WHEN code_hash=? AND EXISTS (SELECT 1 FROM commerce_watch_links l WHERE l.owner_id=commerce_watch_link_intents.owner_id AND l.telegram_user_id=commerce_watch_link_intents.telegram_user_id)
        THEN 'consumed' WHEN attempts+1>=5 THEN 'locked' ELSE state END,
      attempts=attempts+1
      WHERE token_hash=? AND owner_id=? AND state='claimed' AND expires_ms>?
      RETURNING state,telegram_user_id,author,stable_author_id`).bind(codeHash,tokenHash,ownerId,now),
  ]);
  const row=result[1]?.results?.[0] as {state:string;telegram_user_id:number;author:string;stable_author_id:string|null}|undefined;
  return row?.state==='consumed'?{telegramUserId:row.telegram_user_id,author:row.author,stableAuthorId:row.stable_author_id}:null;
}

/** Reveal a link conflict only after the site session presents the correct Telegram code. */
export async function watchLinkConflict(db:D1Database, token:string, ownerId:string, code:string, now:number):Promise<boolean> {
  if(!validToken(token)||!ownerId||!/^\d{6}$/.test(code)||!validTime(now))return false;
  const row=await db.prepare(`SELECT 1 AS conflict FROM commerce_watch_link_intents i
    JOIN commerce_watch_links l ON l.telegram_user_id=i.telegram_user_id AND l.owner_id<>i.owner_id
    WHERE i.token_hash=? AND i.owner_id=? AND i.code_hash=? AND i.state IN ('claimed','locked') AND i.expires_ms>?`)
    .bind(await hash(token),ownerId,await hash(`${token}:${code}`),now).first();
  return !!row;
}
