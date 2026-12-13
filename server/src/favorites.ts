import builtIns from "../../config/symbols.json" with { type: "json" };
import { finishAttempt, readProviderState, reserveAttempt, upsertProviderState } from "./database.ts";
import type { BoardCache, D1Database } from "./database.ts";
import type { Env } from "./env.ts";
import { searchJapaneseTicker } from "./jq-favorites.ts";
import type { Job } from "./market.ts";
import { searchFavoriteTickers, validateFavoriteTicker } from "./upstream.ts";
import type { UpstreamError } from "./upstream.ts";

export interface FavoriteTicker {
  ticker: string;
  name: string;
  exchange: string;
  market: "JP" | "US" | "FX";
  timezone: string;
  decimals: number;
}

export type FavoriteItem = Pick<FavoriteTicker, "ticker" | "name">;

const replayTickers: FavoriteTicker[] = [
  { ticker: "AAPL.US", name: "Apple Inc.", exchange: "US", market: "US", timezone: "America/New_York", decimals: 2 },
  { ticker: "MSFT.US", name: "Microsoft Corporation", exchange: "US", market: "US", timezone: "America/New_York", decimals: 2 },
  { ticker: "7203.TSE", name: "Toyota Motor Corporation", exchange: "TSE", market: "JP", timezone: "Asia/Tokyo", decimals: 2 },
];

function builtInTickers(): FavoriteTicker[] {
  return builtIns.map((symbol) => ({
    ticker: symbol.eodhd,
    name: symbol.title,
    exchange: symbol.eodhd.split(".").at(-1) ?? "",
    market: symbol.market as FavoriteTicker["market"],
    timezone: symbol.market === "JP" ? "Asia/Tokyo" : symbol.market === "US" ? "America/New_York" : "UTC",
    decimals: symbol.display_decimals,
  }));
}

export function favoriteJobSymbol(ticker: string): string {
  return builtIns.find((symbol) => symbol.eodhd === ticker)?.id ?? `FAV:${ticker}`;
}

export async function searchFavorites(env: Env, db: D1Database, query: string, nowS: number): Promise<FavoriteItem[]> {
  const normalized = query.trim().replace(/\s+/g, " ").toUpperCase();
  if (normalized.length < 1 || normalized.length > 48) return [];
  const japaneseCode = /^(\d[A-Z0-9]{3})0?(?:\.TSE)?$/.exec(normalized)?.[1];
  const cacheKey = japaneseCode ? `jquants:${japaneseCode}` : normalized;
  const provider = japaneseCode ? "jquants" : "eodhd";
  const token = japaneseCode ? env.JQUANTS_API_KEY : env.EODHD_API_TOKEN;
  const limit = Number((japaneseCode ? env.MARKET_JQ_REQUESTS_DAY : env.MARKET_EOD_UNITS_DAY) ?? 0);

  const builtInsFound = builtInTickers().filter((item) =>
    item.ticker.includes(normalized) || item.name.toUpperCase().includes(normalized));
  if (env.MARKET_MODE !== "live") {
    const synthetic = replayTickers.filter((item) =>
      item.ticker.includes(japaneseCode ?? normalized) || item.name.toUpperCase().includes(normalized));
    return mergeTickers([...builtInsFound, ...synthetic]).slice(0, 10).map(publicItem);
  }
  if (env.MARKET_COLLECTION_PAUSED !== "false" || !token || !Number.isSafeInteger(limit) || limit <= 0) {
    return mergeTickers(builtInsFound).slice(0, 10).map(publicItem);
  }

  const cached = await readSearchCache(db, cacheKey, nowS);
  if (cached?.state === "ready") return mergeTickers([...builtInsFound, ...cached.items]).slice(0, 10).map(publicItem);

  const claimed = await db.prepare(`INSERT INTO favorite_search_cache(query,expires_s,results_json,state)
    VALUES(?,?, '[]','pending') ON CONFLICT(query) DO UPDATE SET expires_s=excluded.expires_s,
      results_json='[]',state='pending' WHERE favorite_search_cache.expires_s<=? RETURNING query`)
    .bind(cacheKey, nowS + 20, nowS).first<{ query: string }>();
  if (!claimed) {
    for (let attempt = 0; attempt < 10; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const pending = await readSearchCache(db, cacheKey, nowS);
      if (pending?.state === "ready") return mergeTickers([...builtInsFound, ...pending.items]).slice(0, 10).map(publicItem);
    }
    return builtInsFound.slice(0, 10).map(publicItem);
  }

  const now = new Date(nowS * 1000);
  const slotS = Math.floor(nowS / 300) * 300;
  const job: Job = { provider, dataset: "search", symbol: `SEARCH:${await searchKey(cacheKey)}`, slotS, units: 1 };
  const day = now.toISOString().slice(0, 10);
  const providerState = await readProviderState(db, provider);
  if (await favoriteProviderPaused(db, provider, providerState, token, nowS)) {
    await db.prepare("UPDATE favorite_search_cache SET expires_s=?,results_json='[]',state='ready' WHERE query=?")
      .bind(nowS + 60, cacheKey).run();
    return builtInsFound.slice(0, 10).map(publicItem);
  }
  const reserved = await reserveAttempt(db, job, 0, day, limit, nowS);
  if (!reserved) {
    await db.prepare("UPDATE favorite_search_cache SET expires_s=?,results_json='[]',state='ready' WHERE query=?")
      .bind(nowS + 60, cacheKey).run();
    return builtInsFound.slice(0, 10).map(publicItem);
  }

  try {
    const results = japaneseCode ? await searchJapaneseTicker(japaneseCode, token)
      : await searchFavoriteTickers(normalized, token);
    const normalizedResults: FavoriteTicker[] = [];
    for (const result of results.slice(0, 10)) {
      const validated = validateFavoriteTicker(result.ticker);
      if (!validated || !result.name.trim()) continue;
      normalizedResults.push({ ...validated, name: result.name.trim().slice(0, 96) });
    }
    const items = mergeTickers([...builtInsFound, ...normalizedResults]).slice(0, 10);
    for (const item of items) await saveTicker(db, item, nowS);
    const cachedItems = items.filter((item) => !builtInsFound.some((builtin) => builtin.ticker === item.ticker));
    await db.prepare("UPDATE favorite_search_cache SET expires_s=?,results_json=?,state='ready' WHERE query=?")
      .bind(nowS + 300, JSON.stringify(cachedItems), cacheKey).run();
    await finishAttempt(db, job, 0, nowS, "ok");
    return items.map(publicItem);
  } catch (cause) {
    const failure = cause as UpstreamError;
    const pauseReason = failure.status === 401 || failure.status === 403 ? "auth" :
      failure.status === 402 ? "budget" : failure.status === 429 ? "rate_limit" : failure.transient ? "rate_limit" : null;
    if (pauseReason) {
      const resumeAt = pauseReason === "budget"
        ? Math.floor((nowS + 86400) / 86400) * 86400
        : nowS + Math.max(60, Math.ceil((failure.retryAfterMs ?? 0) / 1000));
      const credential = pauseReason === "auth" ? await secretHash(token) : null;
      await upsertProviderState(db, { provider, pause_reason: pauseReason, paused_until_s: pauseReason === "auth" ? null : resumeAt,
        credential_hash: credential, updated_s: nowS });
    }
    await db.prepare("UPDATE favorite_search_cache SET expires_s=?,results_json='[]',state='ready' WHERE query=?")
      .bind(nowS + 60, cacheKey).run();
    await finishAttempt(db, job, 0, nowS, "error");
    return builtInsFound.slice(0, 10).map(publicItem);
  }
}

async function readSearchCache(db: D1Database, query: string, nowS: number) {
  const cached = await db.prepare("SELECT expires_s,results_json,state FROM favorite_search_cache WHERE query=?")
    .bind(query).first<{ expires_s: number; results_json: string; state: "pending" | "ready" }>();
  if (!cached || cached.expires_s <= nowS) return null;
  try {
    return { state: cached.state, items: JSON.parse(cached.results_json) as FavoriteTicker[] };
  } catch {
    return null;
  }
}

async function searchKey(query: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(query)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function favoriteProviderPaused(db: D1Database, provider: Job["provider"], state: Awaited<ReturnType<typeof readProviderState>>,
  token: string, nowS: number): Promise<boolean> {
  if (!state?.pause_reason) return false;
  if (state.pause_reason === "auth") {
    const credential = await secretHash(token);
    if (state.credential_hash === credential) return true;
    await upsertProviderState(db, { provider, pause_reason: null, paused_until_s: null, credential_hash: null, updated_s: nowS });
    return false;
  }
  return state.paused_until_s !== null && state.paused_until_s > nowS;
}

async function secretHash(secret: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function mergeTickers(items: FavoriteTicker[]): FavoriteTicker[] {
  const byTicker = new Map<string, FavoriteTicker>();
  for (const item of items) if (!byTicker.has(item.ticker)) byTicker.set(item.ticker, item);
  return [...byTicker.values()];
}

function publicItem(item: FavoriteTicker): FavoriteItem {
  return { ticker: item.ticker, name: item.name };
}

export async function favoriteItems(db: D1Database, deviceId: string): Promise<FavoriteItem[]> {
  const rows = await db.prepare(`SELECT t.ticker,t.name FROM device_favorites f
    JOIN favorite_tickers t ON t.ticker=f.ticker WHERE f.device_id=? ORDER BY f.created_s,t.ticker`)
    .bind(deviceId).all<FavoriteItem>();
  return rows.results;
}

export async function favoriteDetails(db: D1Database, deviceId: string): Promise<FavoriteTicker[]> {
  const rows = await db.prepare(`SELECT t.ticker,t.name,t.exchange,t.market,t.timezone,t.decimals
    FROM device_favorites f JOIN favorite_tickers t ON t.ticker=f.ticker
    WHERE f.device_id=? ORDER BY f.created_s,t.ticker`).bind(deviceId).all<FavoriteTicker>();
  return rows.results;
}

export async function addFavorite(db: D1Database, deviceId: string, ticker: string, nowS: number, replay: boolean): Promise<"added" | "exists" | "full" | "unknown"> {
  const builtIn = builtInTickers().find((item) => item.ticker === ticker);
  const synthetic = replay ? replayTickers.find((item) => item.ticker === ticker) : undefined;
  const candidate = builtIn ?? synthetic;
  if (candidate) {
    await saveTicker(db, candidate, nowS);
  } else {
    const catalog = await db.prepare("SELECT 1 FROM favorite_tickers WHERE ticker=?").bind(ticker).first();
    if (!catalog) return "unknown";
  }

  const exists = await db.prepare("SELECT 1 FROM device_favorites WHERE device_id=? AND ticker=?")
    .bind(deviceId, ticker).first();
  if (exists) return "exists";
  const inserted = await db.prepare(`INSERT INTO device_favorites(device_id,ticker,created_s)
    SELECT ?,?,? WHERE (SELECT count(*) FROM device_favorites WHERE device_id=?)<32
    ON CONFLICT(device_id,ticker) DO NOTHING RETURNING 1 AS added`)
    .bind(deviceId, ticker, nowS, deviceId).first<{ added: number }>();
  return inserted ? "added" : "full";
}

async function saveTicker(db: D1Database, ticker: FavoriteTicker, nowS: number): Promise<void> {
  await db.prepare(`INSERT INTO favorite_tickers(ticker,name,exchange,market,timezone,decimals,updated_s)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(ticker) DO UPDATE SET name=excluded.name,updated_s=excluded.updated_s`)
    .bind(ticker.ticker, ticker.name, ticker.exchange, ticker.market, ticker.timezone, ticker.decimals, nowS).run();
}

export async function removeFavorite(db: D1Database, deviceId: string, ticker: string): Promise<void> {
  await db.prepare("DELETE FROM device_favorites WHERE device_id=? AND ticker=?").bind(deviceId, ticker).run();
}

export async function getFavorite(db: D1Database, deviceId: string, ticker: string): Promise<FavoriteTicker | null> {
  return db.prepare(`SELECT t.ticker,t.name,t.exchange,t.market,t.timezone,t.decimals FROM device_favorites f
    JOIN favorite_tickers t ON t.ticker=f.ticker WHERE f.device_id=? AND f.ticker=?`)
    .bind(deviceId, ticker).first<FavoriteTicker>();
}

export async function favoriteCatalog(db: D1Database): Promise<FavoriteTicker[]> {
  const rows = await db.prepare(`SELECT DISTINCT t.ticker,t.name,t.exchange,t.market,t.timezone,t.decimals
    FROM favorite_tickers t JOIN device_favorites f ON f.ticker=t.ticker
    JOIN devices d ON d.device_id=f.device_id WHERE d.revoked_s IS NULL ORDER BY t.ticker`)
    .all<FavoriteTicker>();
  return rows.results;
}

export async function readFavoriteCache(db: D1Database, symbol: string): Promise<BoardCache> {
  const [bars, quotes, states] = await Promise.all([
    db.prepare(`SELECT symbol,trading_day,close_e4,source,fetched_s FROM bars WHERE symbol=?
      ORDER BY trading_day DESC LIMIT 61`).bind(symbol).all<BoardCache["bars"][number]>(),
    db.prepare(`SELECT symbol,trading_day,asof_s,price_e4,prev_e4,fetched_s,source FROM quotes WHERE symbol=?`)
      .bind(symbol).all<BoardCache["quotes"][number]>(),
    db.prepare(`SELECT provider,dataset,symbol,last_try_s,last_ok_s,next_try_s,failures,error_code FROM ingest_state
      WHERE symbol=?`).bind(symbol).all<BoardCache["states"][number]>(),
  ]);
  return { bars: bars.results.reverse(), quotes: quotes.results, states: states.results };
}

/** Read cached market data for a device's favorites with a fixed number of D1 reads. */
export async function readFavoriteCaches(db: D1Database, favorites: FavoriteItem[]): Promise<Map<string, BoardCache>> {
  const symbols = [...new Set(favorites.map((item) => favoriteJobSymbol(item.ticker)))];
  if (symbols.length === 0) return new Map();
  const placeholders = symbols.map(() => "?").join(",");
  const [bars, quotes, states] = await Promise.all([
    db.prepare(`SELECT symbol,trading_day,close_e4,source,fetched_s FROM (
      SELECT symbol,trading_day,close_e4,source,fetched_s,
        ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY trading_day DESC) AS rn
      FROM bars WHERE symbol IN (${placeholders})
    ) WHERE rn<=61 ORDER BY symbol,trading_day`)
      .bind(...symbols).all<BoardCache["bars"][number]>(),
    db.prepare(`SELECT symbol,trading_day,asof_s,price_e4,prev_e4,fetched_s,source FROM quotes
      WHERE symbol IN (${placeholders}) ORDER BY symbol`)
      .bind(...symbols).all<BoardCache["quotes"][number]>(),
    db.prepare(`SELECT provider,dataset,symbol,last_try_s,last_ok_s,next_try_s,failures,error_code FROM ingest_state
      WHERE symbol IN (${placeholders}) ORDER BY symbol`)
      .bind(...symbols).all<BoardCache["states"][number]>(),
  ]);
  const caches = new Map<string, BoardCache>();
  for (const symbol of symbols) caches.set(symbol, { bars: [], quotes: [], states: [] });
  for (const row of bars.results) caches.get(row.symbol)?.bars.push(row);
  for (const row of quotes.results) caches.get(row.symbol)?.quotes.push(row);
  for (const row of states.results) caches.get(row.symbol)?.states.push(row);
  return caches;
}
