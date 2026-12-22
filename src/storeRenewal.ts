/** Keep existing Premium subscriptions on the newest independent right. */
export function movePremiumSlots(db:D1Database,order:string){
 return db.prepare(`UPDATE store_subs SET entitlement=? WHERE owner=(SELECT owner_id FROM store_active WHERE id=? AND product='premium')
   AND entitlement IN (SELECT id FROM store_active WHERE product='premium' AND owner_id=store_subs.owner AND id<>?)
   AND EXISTS(SELECT 1 FROM store_active n JOIN store_active old ON old.id=store_subs.entitlement WHERE n.id=? AND n.expires_at>=old.expires_at)`)
   .bind(order,order,order,order);
}
/** Refund changes only its own right; restore slots to a still-valid right of the same type. */
export function restoreRefundedSlots(db:D1Database,order:string){
 return db.prepare(`UPDATE store_subs SET entitlement=(SELECT e.id FROM store_active e JOIN commerce_entitlements r ON r.id=?
   WHERE e.owner_id=store_subs.owner AND e.product=r.product AND (e.product='premium' OR (e.product='watch' AND e.author_id=store_subs.author))
   ORDER BY e.expires_at DESC,e.id DESC LIMIT 1)
   WHERE entitlement=? AND EXISTS(SELECT 1 FROM store_active e JOIN commerce_entitlements r ON r.id=?
   WHERE e.owner_id=store_subs.owner AND e.product=r.product AND (e.product='premium' OR (e.product='watch' AND e.author_id=store_subs.author)))`)
   .bind(order,order,order);
}
