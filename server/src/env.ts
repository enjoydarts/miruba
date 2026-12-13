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
  WEATHER_DEVICE_ID?: string;
  VISTINK_LOCATION_ORIGIN?: string;
  VISTINK_LOCATION_READ_TOKEN?: string;
  JMA_OFFICE_CODE?: string;
  JMA_AREA_CODE?: string;
}
