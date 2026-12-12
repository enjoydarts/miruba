-- Miruba's Cloudflare D1 schema. Keep storage/001_init.sql as the legacy
-- SQLite reference; this migration deliberately omits connection PRAGMAs.
CREATE TABLE devices (
  device_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  token_sha256 BLOB NOT NULL UNIQUE CHECK(length(token_sha256) = 32),
  issued_s INTEGER NOT NULL,
  revoked_s INTEGER,
  last_seen_s INTEGER,
  fw_version TEXT
);

CREATE TABLE bars (
  symbol TEXT NOT NULL,
  trading_day TEXT NOT NULL,
  close_e4 INTEGER NOT NULL CHECK(close_e4 > 0),
  source TEXT NOT NULL CHECK(source IN ('eodhd', 'jquants')),
  fetched_s INTEGER NOT NULL,
  PRIMARY KEY(symbol, trading_day)
) WITHOUT ROWID;

CREATE TABLE quotes (
  symbol TEXT PRIMARY KEY,
  trading_day TEXT NOT NULL,
  asof_s INTEGER NOT NULL,
  price_e4 INTEGER NOT NULL CHECK(price_e4 > 0),
  prev_e4 INTEGER CHECK(prev_e4 > 0),
  fetched_s INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source = 'eodhd')
);

CREATE TABLE ingest_state (
  provider TEXT NOT NULL,
  dataset TEXT NOT NULL,
  symbol TEXT NOT NULL,
  last_try_s INTEGER NOT NULL,
  last_ok_s INTEGER,
  next_try_s INTEGER,
  failures INTEGER NOT NULL DEFAULT 0 CHECK(failures >= 0),
  error_code TEXT,
  PRIMARY KEY(provider, dataset, symbol)
) WITHOUT ROWID;

CREATE TABLE provider_state (
  provider TEXT PRIMARY KEY,
  pause_reason TEXT,
  paused_until_s INTEGER,
  credential_hash TEXT,
  updated_s INTEGER NOT NULL
) WITHOUT ROWID;

-- budget.used is maintained for legacy reporting. Reservation eligibility is
-- calculated from immutable job_attempts rows in the same INSERT statement.
CREATE TABLE budget (
  provider TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK(used >= 0),
  PRIMARY KEY(provider, day_utc)
) WITHOUT ROWID;

CREATE TABLE job_attempts (
  provider TEXT NOT NULL,
  dataset TEXT NOT NULL,
  symbol TEXT NOT NULL,
  slot_s INTEGER NOT NULL,
  page_no INTEGER NOT NULL DEFAULT 0 CHECK(page_no >= 0),
  attempt INTEGER NOT NULL CHECK(attempt BETWEEN 0 AND 2),
  charged_day TEXT NOT NULL,
  units INTEGER NOT NULL CHECK(units > 0),
  started_s INTEGER NOT NULL,
  ended_s INTEGER,
  result TEXT NOT NULL,
  PRIMARY KEY(provider, dataset, symbol, slot_s, page_no, attempt),
  FOREIGN KEY(provider, charged_day) REFERENCES budget(provider, day_utc)
) WITHOUT ROWID;
CREATE INDEX job_attempts_provider_day ON job_attempts(provider, charged_day);
CREATE INDEX job_attempts_retention ON job_attempts(started_s);

CREATE TRIGGER job_attempts_charge AFTER INSERT ON job_attempts BEGIN
  INSERT INTO budget(provider, day_utc, used) VALUES(NEW.provider, NEW.charged_day, NEW.units)
  ON CONFLICT(provider, day_utc) DO UPDATE SET used = used + NEW.units;
END;

CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
INSERT INTO meta(k, v) VALUES('snapshot_seq', '0');
INSERT INTO meta(k, v) VALUES('source_revision', '0');

CREATE TRIGGER bars_source_revision_insert AFTER INSERT ON bars BEGIN
  UPDATE meta SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='source_revision';
END;
CREATE TRIGGER bars_source_revision_update AFTER UPDATE ON bars
WHEN OLD.close_e4 <> NEW.close_e4 OR OLD.source <> NEW.source OR OLD.fetched_s <> NEW.fetched_s BEGIN
  UPDATE meta SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='source_revision';
END;
CREATE TRIGGER quotes_source_revision_insert AFTER INSERT ON quotes BEGIN
  UPDATE meta SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='source_revision';
END;
CREATE TRIGGER quotes_source_revision_update AFTER UPDATE ON quotes
WHEN OLD.trading_day <> NEW.trading_day OR OLD.asof_s <> NEW.asof_s OR OLD.price_e4 <> NEW.price_e4 OR
     OLD.prev_e4 IS NOT NEW.prev_e4 OR OLD.fetched_s <> NEW.fetched_s BEGIN
  UPDATE meta SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='source_revision';
END;
CREATE TRIGGER ingest_source_revision_insert AFTER INSERT ON ingest_state BEGIN
  UPDATE meta SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='source_revision';
END;
CREATE TRIGGER ingest_source_revision_update AFTER UPDATE ON ingest_state
WHEN OLD.last_try_s <> NEW.last_try_s OR OLD.last_ok_s IS NOT NEW.last_ok_s OR
     OLD.next_try_s IS NOT NEW.next_try_s OR OLD.failures <> NEW.failures OR OLD.error_code IS NOT NEW.error_code BEGIN
  UPDATE meta SET v=CAST(CAST(v AS INTEGER)+1 AS TEXT) WHERE k='source_revision';
END;

-- API rate limiting is durable across Worker isolates. The key is a one-way
-- digest of the rate-limit identity; counters expire by bounded cleanup.
CREATE TABLE request_limits (
  bucket_key TEXT NOT NULL,
  requested_ms INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  PRIMARY KEY(bucket_key, requested_ms, event_id)
) WITHOUT ROWID;
CREATE INDEX request_limits_window ON request_limits(requested_ms);

-- A single precomputed response state. generation prevents a late collector
-- from replacing a state built from newer source data.
CREATE TABLE board_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  generation INTEGER NOT NULL CHECK(generation >= 0),
  source_revision INTEGER NOT NULL CHECK(source_revision >= 0),
  generated_s INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
INSERT INTO board_state(singleton, generation, source_revision, generated_s, payload_json)
VALUES(1, 0, 0, 0, '{"bars":[],"quotes":[],"states":[]}');
