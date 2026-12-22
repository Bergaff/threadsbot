-- Time-limited pseudonymous buckets; never stores network addresses.
CREATE TABLE IF NOT EXISTS store_session_rate (
  bucket TEXT NOT NULL,
  action TEXT NOT NULL,
  window_ms INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(bucket,action,window_ms)
);
CREATE INDEX IF NOT EXISTS store_session_rate_expiry ON store_session_rate(window_ms);
