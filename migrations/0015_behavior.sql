CREATE TABLE IF NOT EXISTS behavior_pages (
  page TEXT PRIMARY KEY NOT NULL,
  visitor TEXT NOT NULL,
  author TEXT NOT NULL,
  started INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  country TEXT NOT NULL,
  device TEXT NOT NULL,
  lang TEXT NOT NULL,
  source TEXT NOT NULL,
  owner TEXT,
  seconds INTEGER NOT NULL,
  depth INTEGER NOT NULL,
  posts INTEGER NOT NULL,
  state TEXT NOT NULL,
  events TEXT NOT NULL
);
