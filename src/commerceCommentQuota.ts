import { COMMERCE_POLICY } from "./commerceCatalog";

/** Внутренний строительный блок, пока НЕ подключён к API. Владелец, права и код поста должны быть проверены вызывающим кодом. */
export type QuotaReservation = {kind:"reserved"} | {kind:"opened"} | {kind:"pending"} | {kind:"limit"; retryAt:number | null};
const PENDING_MS=120_000;
function assertInputs(owner:string,postId:string,token:string,now:number):void {
  // Числовой индекс ленты и пустые строки нельзя использовать как идентификатор поста.
  if (!owner || !/^[A-Za-z0-9_-]{4,100}$/.test(postId) || /^\d+$/.test(postId) || !token || !Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER-COMMERCE_POLICY.commentWindowSeconds*1000) throw new RangeError("Invalid quota input");
}
export const RESERVE_COMMENT_SQL = `INSERT INTO commerce_comment_branches(owner_id,post_id,state,reservation_id,expires_at_ms)
    SELECT ?,?,'pending',?,? WHERE (SELECT COUNT(*) FROM commerce_comment_branches WHERE owner_id=? AND expires_at_ms>?) < ?
    ON CONFLICT(owner_id,post_id) DO UPDATE SET state='pending',reservation_id=excluded.reservation_id,expires_at_ms=excluded.expires_at_ms
    WHERE commerce_comment_branches.expires_at_ms<=?
    RETURNING state`;
/** Одна SQL-команда проверяет лимит и занимает место, поэтому независимые Worker не могут занять четвёртое. */
export async function reserveCommentBranch(db:D1Database,owner:string,postId:string,token:string,now:number):Promise<QuotaReservation> {
  assertInputs(owner,postId,token,now);
  const row=await db.prepare(RESERVE_COMMENT_SQL).bind(owner,postId,token,now+PENDING_MS,owner,now,COMMERCE_POLICY.freeCommentBranches,now).first<{state:string}>();
  if (row) return {kind:"reserved"};
  const existing=await db.prepare("SELECT state FROM commerce_comment_branches WHERE owner_id=? AND post_id=? AND expires_at_ms>?")
    .bind(owner,postId,now).first<{state:"pending"|"opened"}>();
  if (existing) return {kind:existing.state};
  const first=await db.prepare("SELECT MIN(expires_at_ms) AS retry_at FROM commerce_comment_branches WHERE owner_id=? AND expires_at_ms>?")
    .bind(owner,now).first<{retry_at:number|null}>();
  return {kind:"limit",retryAt:first?.retry_at ?? null};
}
/** Успешная непустая ветка; владелец резервирования один, время идёт от успеха. */
export async function confirmCommentBranch(db:D1Database,owner:string,postId:string,token:string,now:number):Promise<boolean> {
  assertInputs(owner,postId,token,now);
  const r=await db.prepare(`UPDATE commerce_comment_branches SET state='opened',reservation_id=NULL,expires_at_ms=?
    WHERE owner_id=? AND post_id=? AND state='pending' AND reservation_id=? AND expires_at_ms>?`)
    .bind(now+COMMERCE_POLICY.commentWindowSeconds*1000,owner,postId,token,now).run();
  return Number(r.meta?.changes || 0)===1;
}
/** Ошибки и пустые ответы освобождают только принадлежащую этому сбору бронь. */
export async function releaseCommentBranch(db:D1Database,owner:string,postId:string,token:string,now:number):Promise<boolean> {
  assertInputs(owner,postId,token,now);
  const r=await db.prepare("DELETE FROM commerce_comment_branches WHERE owner_id=? AND post_id=? AND state='pending' AND reservation_id=?")
    .bind(owner,postId,token).run();
  return Number(r.meta?.changes || 0)===1;
}
