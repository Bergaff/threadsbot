/** Only a live Premium entitlement suppresses ads for website purchases. */
export async function adFree(db:D1Database,owner:string|null) {
  if (!owner) return false;
  return !!await db.prepare("SELECT 1 FROM store_active WHERE owner_id=? AND product='premium' LIMIT 1")
    .bind(owner).first();
}
