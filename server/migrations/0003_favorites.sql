CREATE TABLE favorite_tickers (
  ticker TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  exchange TEXT NOT NULL,
  market TEXT NOT NULL CHECK(market IN ('JP','US','FX')),
  timezone TEXT NOT NULL,
  decimals INTEGER NOT NULL CHECK(decimals BETWEEN 0 AND 6),
  updated_s INTEGER NOT NULL
);

CREATE TABLE device_favorites (
  device_id TEXT NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  ticker TEXT NOT NULL REFERENCES favorite_tickers(ticker) ON DELETE CASCADE,
  created_s INTEGER NOT NULL,
  PRIMARY KEY(device_id,ticker)
) WITHOUT ROWID;
CREATE INDEX device_favorites_ticker ON device_favorites(ticker);

CREATE TABLE favorite_search_cache (
  query TEXT PRIMARY KEY,
  expires_s INTEGER NOT NULL,
  results_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('pending','ready'))
);
