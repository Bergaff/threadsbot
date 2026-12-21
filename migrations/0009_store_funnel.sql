CREATE TABLE IF NOT EXISTS store_funnel(
 day TEXT NOT NULL, owner_id TEXT NOT NULL, product TEXT NOT NULL, currency TEXT NOT NULL,
 step TEXT NOT NULL, lang TEXT NOT NULL, country TEXT NOT NULL, seen_at TEXT NOT NULL,
 n INTEGER NOT NULL,
 PRIMARY KEY(day,owner_id,product,currency,step,lang)
) WITHOUT ROWID;
