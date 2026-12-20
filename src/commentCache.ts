import type { Env } from "./config";
import type { Comment, CommentsResult } from "./threads";

export type CommentCacheKind = "complete" | "partial" | "expected_empty" | "confirmed_empty" | "invalid";
export type CommentCacheEntry = {kind: CommentCacheKind; comments: Comment[]; expected: number; invalidStatus?:"post_not_found"|"user_not_found"|"access_restricted"};

/** Unknown/invalid values retain experimental defaults. Zero disables that category. */
function seconds(value: string | undefined, fallback: number, maximum: number): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const n = Number(value);
  return Number.isSafeInteger(n) && n <= maximum ? n : fallback;
}
export function commentCacheTtl(env: Env, kind: CommentCacheKind): number {
  switch (kind) {
    case "complete": return seconds(env.COMMENTS_TTL_COMPLETE_SECONDS, 10800, 10800);
    case "partial": return seconds(env.COMMENTS_TTL_PARTIAL_SECONDS, 180, 10800);
    case "expected_empty": return seconds(env.COMMENTS_TTL_EXPECTED_EMPTY_SECONDS, 60, 10800);
    case "confirmed_empty": return seconds(env.COMMENTS_TTL_CONFIRMED_EMPTY_SECONDS, 900, 10800);
    default: return 0;
  }
}
/** A requested count or a missing r is not proof that Threads confirmed zero. */
export function classifyCommentCache(result: CommentsResult): CommentCacheEntry | null {
  if (result.status !== "ok" || !Array.isArray(result.data)) return null;
  const expected = Math.max(0, Math.floor(Number(result.expected) || 0));
  const count = result.data.length;
  if (!count) {
    if (result.confirmedZero) return {kind:"confirmed_empty", comments:[], expected:0};
    if (expected > 0) return {kind:"expected_empty", comments:[], expected};
    return null;
  }
  // A complete answer requires an observed counter and no fewer replies than it reports.
  const complete = result.expectedConfirmed === true && expected > 0 && count >= expected && !result.partial;
  return {kind:complete ? "complete" : "partial", comments:result.data, expected};
}
export function commentCacheUsable(entry: CommentCacheEntry, ageMs: number, currentExpected: number, env: Env): boolean {
  if (!entry || !["complete","partial","expected_empty","confirmed_empty"].includes(entry.kind) || !Array.isArray(entry.comments)) return false;
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs >= commentCacheTtl(env, entry.kind) * 1000) return false;
  if ((entry.kind === "complete" || entry.kind === "confirmed_empty") && currentExpected > entry.expected) return false;
  return true;
}
export function commentCacheBody(entry: CommentCacheEntry) {
  return {ok:true, cached:true, comments:entry.comments, quality:entry.kind,
    ...(entry.kind === "partial" ? {partial:true, expected:entry.expected} : {}),
    ...(entry.kind === "expected_empty" ? {expected:true} : {}),
    ...(entry.kind === "confirmed_empty" ? {expected:false, confirmedZero:true} : {})};
}

/** Ключ уже известного публичного поста, без ника или кода в D1. */
export async function commentRefreshScope(username: string, code: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${username}/${code}`));
  return "comment-refresh:" + Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,"0")).join("");
}

/** Короткий необратимый ключ помещается в Telegram callback_data (макс. 64 байта). */
export async function commentToken(namespace: "post" | "author", username: string, code = ""): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([namespace,username.toLowerCase(),code]))));
  let raw=""; for (const n of bytes) raw+=String.fromCharCode(n);
  return btoa(raw).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
