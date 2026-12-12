import type { D1Database } from "./database.ts";

export interface Env {
  DB: D1Database;
  MARKET_MODE?: string;
  MARKET_REPLAY?: string;
  MARKET_SCHEDULE?: string;
  MARKET_EXTRA_US?: string;
  MARKET_COLLECTION_PAUSED?: string;
  MARKET_EOD_UNITS_DAY?: string;
  MARKET_JQ_REQUESTS_DAY?: string;
  EODHD_API_TOKEN?: string;
  JQUANTS_API_KEY?: string;
}
