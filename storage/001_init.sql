-- SQLite. Apply once through the migration runner, with foreign_keys=ON on every connection.
PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;
CREATE TABLE migrations(version INTEGER PRIMARY KEY, applied_s INTEGER NOT NULL);
CREATE TABLE devices(
  device_id TEXT PRIMARY KEY, label TEXT NOT NULL,
  token_sha256 BLOB NOT NULL UNIQUE CHECK(length(token_sha256)=32),
  issued_s INTEGER NOT NULL, revoked_s INTEGER, last_seen_s INTEGER, fw_version TEXT
);
CREATE TABLE bars(
  symbol TEXT NOT NULL, trading_day TEXT NOT NULL, close_e4 INTEGER NOT NULL CHECK(close_e4>0),
  source TEXT NOT NULL CHECK(source IN ('eodhd','jquants')), fetched_s INTEGER NOT NULL,
  PRIMARY KEY(symbol, trading_day)
) WITHOUT ROWID;
CREATE TABLE quotes(
  symbol TEXT PRIMARY KEY, trading_day TEXT NOT NULL, asof_s INTEGER NOT NULL,
  price_e4 INTEGER NOT NULL CHECK(price_e4>0), prev_e4 INTEGER CHECK(prev_e4>0),
  fetched_s INTEGER NOT NULL, source TEXT NOT NULL CHECK(source='eodhd')
);
CREATE TABLE ingest_state(
  provider TEXT NOT NULL, dataset TEXT NOT NULL, symbol TEXT NOT NULL,
  last_try_s INTEGER NOT NULL, last_ok_s INTEGER, next_try_s INTEGER, failures INTEGER NOT NULL DEFAULT 0,
  error_code TEXT, PRIMARY KEY(provider,dataset,symbol)
) WITHOUT ROWID;
CREATE TABLE budget(
  provider TEXT NOT NULL, day_utc TEXT NOT NULL, used INTEGER NOT NULL CHECK(used>=0),
  PRIMARY KEY(provider,day_utc)
) WITHOUT ROWID;
CREATE TABLE job_attempts(
  provider TEXT NOT NULL, dataset TEXT NOT NULL, symbol TEXT NOT NULL, slot_s INTEGER NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt BETWEEN 0 AND 2), charged_day TEXT NOT NULL, units INTEGER NOT NULL CHECK(units>0),
  started_s INTEGER NOT NULL, ended_s INTEGER, result TEXT NOT NULL,
  PRIMARY KEY(provider,dataset,symbol,slot_s,attempt),
  FOREIGN KEY(provider,charged_day) REFERENCES budget(provider,day_utc)
) WITHOUT ROWID;
CREATE INDEX attempts_retention ON job_attempts(started_s);
CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);
INSERT INTO meta VALUES('snapshot_seq','0');
INSERT INTO migrations VALUES(1,CAST(strftime('%s','now') AS INTEGER));
PRAGMA user_version=1;
COMMIT;
