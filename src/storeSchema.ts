import migration from "../migrations/0008_store_eur.sql";

export async function euroReady(db: D1Database) {
  const count = await db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('commerce_orders','commerce_payment_charges') AND instr(sql,'''EUR''')>0",
  ).first<{n:number}>();
  return count?.n === 2;
}

// D1 batch is atomic. Split at statement boundaries, preserving trigger bodies.
export async function enableEuro(db: D1Database) {
  if (await euroReady(db)) return;
  const statements = migration.replace(/^--.*$/gm,"").split(/;\s*(?=CREATE|DROP|INSERT|$)/i)
    .map(sql=>sql.trim()).filter(Boolean);
  await db.batch(statements.map(sql=>db.prepare(sql)));
}
