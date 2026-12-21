/** Экспериментальный каталог изолирован от старых PLANS. Доступность проверяет store.offers. */
export const COMMERCE_POLICY_VERSION = "2026-12-21-v7" as const;
export type CommerceProduct = "history" | "day" | "export" | "watch" | "premium";
export type OfferChannel = "web" | "telegram";
export interface CommerceTerms {
  readonly product: CommerceProduct;
  readonly amountMinor: number;
  readonly currency: "RUB" | "EUR";
  readonly durationSeconds: number;
  readonly extraPosts?: number;
  readonly maxPosts: number;
  readonly authorBound: boolean;
  readonly exportCount: number;
  readonly watchSlots: number;
  readonly commentsUnlimited: boolean;
  readonly autoRenew: false;
}
const DAY = 86_400;
export const COMMERCE_POLICY = Object.freeze({
  version: COMMERCE_POLICY_VERSION,
  freePosts: 30,
  bonusPosts: 15,
  bonusSeconds: 3*DAY,
  freeCommentBranches: 5,
  commentWindowSeconds: DAY,
  watchPollSeconds: 6 * 3600,
  linkingLifetimeSeconds: 600,
  activationDeadlineSeconds: DAY,
  snapshotRetentionSeconds: DAY,
  sessionLifetimeSeconds: 365*DAY,
});
const offsetMs=3*3600_000;
export const readingDay=(now:number)=>Math.floor((now+offsetMs)/86400_000);
export const nextReadingDay=(now:number)=>(readingDay(now)+1)*86400_000-offsetMs;
// Read one extra post to distinguish an actual paywall from a short profile.
export function profileFetchTarget(have: number, cached: number, limited: boolean, step: number, max: number, depth:number=COMMERCE_POLICY.freePosts) {
  return Math.min(limited ? Math.min(max,depth+1) : max, Math.max(have, cached) + step);
}
export const COMMERCE_CATALOG: Readonly<Record<CommerceProduct, Readonly<CommerceTerms>>> = Object.freeze({
  history: Object.freeze({product:"history",amountMinor:2900,currency:"RUB",durationSeconds:3*DAY,maxPosts:100,extraPosts:150,authorBound:false,exportCount:0,watchSlots:0,commentsUnlimited:false,autoRenew:false}),
  day: Object.freeze({product:"day",amountMinor:4900,currency:"RUB",durationSeconds:DAY,maxPosts:100,authorBound:false,exportCount:0,watchSlots:0,commentsUnlimited:true,autoRenew:false}),
  export: Object.freeze({product:"export",amountMinor:5900,currency:"RUB",durationSeconds:DAY,maxPosts:100,authorBound:true,exportCount:1,watchSlots:0,commentsUnlimited:false,autoRenew:false}),
  watch: Object.freeze({product:"watch",amountMinor:9900,currency:"RUB",durationSeconds:30*DAY,maxPosts:0,authorBound:true,exportCount:0,watchSlots:0,commentsUnlimited:false,autoRenew:false}),
  premium: Object.freeze({product:"premium",amountMinor:14900,currency:"RUB",durationSeconds:30*DAY,maxPosts:100,authorBound:false,exportCount:5,watchSlots:5,commentsUnlimited:true,autoRenew:false}),
});

/** Без параметров окружения продажи всегда закрыты. Для рабочих проверок использовать store.offers. */
export function commerceSaleAvailable(_product: CommerceProduct, _channel: OfferChannel): boolean {
  return false;
}

/** Отдельная копия фиксируемых условий, не ссылка на изменяемую конфигурацию. */
export const EUR_CENTS: Readonly<Record<CommerceProduct, number>> = Object.freeze({
  history: 100, day: 129, export: 149, watch: 199, premium: 299,
});

export function commerceTermsSnapshot(product: CommerceProduct, currency: "RUB" | "EUR" = "RUB"): CommerceTerms & {policyVersion: typeof COMMERCE_POLICY_VERSION} {
  const terms = COMMERCE_CATALOG[product];
  return {...terms, currency, amountMinor: currency === "EUR" ? EUR_CENTS[product] : terms.amountMinor, policyVersion: COMMERCE_POLICY_VERSION};
}

export interface CommerceEntitlement {
  product: CommerceProduct;
  authorId?: string | null;
  startsAt: string;
  expiresAt: string;
  revoked?: boolean;
}
function active(e: CommerceEntitlement, nowMs: number): boolean {
  const start = Date.parse(e.startsAt), end = Date.parse(e.expiresAt);
  return !e.revoked && Number.isFinite(nowMs) && Number.isFinite(start) && Number.isFinite(end) && start <= nowMs && end > nowMs;
}
/** Только расчёт прав: это ещё не серверная авторизация и не замена проверок API. */
export function commerceReadingAccess(rights: readonly CommerceEntitlement[], authorId: string, nowMs: number): {maxPosts:number; commentsUnlimited:boolean} {
  let maxPosts: number = COMMERCE_POLICY.freePosts, commentsUnlimited = false;
  for (const right of rights) {
    if (!active(right, nowMs)) continue;
    if (right.product === "day" || right.product === "premium") {
      maxPosts = Math.max(maxPosts, COMMERCE_CATALOG[right.product].maxPosts);
      commentsUnlimited = true;
    } else if (right.product === "history" && authorId && right.authorId === authorId) {
      maxPosts = Math.max(maxPosts, COMMERCE_CATALOG.history.maxPosts);
    }
  }
  return {maxPosts,commentsUnlimited};
}

/** Продление разрешено только после явного выбора пользователем; вызов сам по себе ничего не активирует. */
export function commerceExtensionEnd(nowMs:number, oldEndMs:number | null, durationSeconds:number): number {
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(durationSeconds) || durationSeconds <= 0 ||
      (oldEndMs !== null && !Number.isFinite(oldEndMs))) throw new RangeError("Invalid extension input");
  const result = Math.max(nowMs, oldEndMs ?? nowMs) + durationSeconds * 1000;
  if (!Number.isSafeInteger(result)) throw new RangeError("Invalid extension result");
  return result;
}
