import { parseEODBars, parseJQuantsBars, parsePreservingNumbers, priceE4, symbolCode } from "./market.ts";
import type { Job } from "./market.ts";

export interface UpstreamError extends Error { status?: number; retryAfterMs?: number; transient: boolean }
export interface DelayedQuote { symbol: string; tradingDay: string; asofS: number; priceE4: number; previousE4: number | null }

export interface FavoriteTickerSearchItem {
  ticker: string;
  name: string;
  exchange: string;
  type: string;
  currency: string;
}
export interface FavoriteTickerMetadata {
  ticker: string;
  exchange: string;
  market: "JP" | "US";
  timezone: "Asia/Tokyo" | "America/New_York";
  decimals: number;
}

const favoriteExchanges = {
  US: { market: "US", timezone: "America/New_York", decimals: 2 },
  TSE: { market: "JP", timezone: "Asia/Tokyo", decimals: 2 },
} as const;
const favoriteTypes = new Set(["common stock", "stock", "etf", "fund"]);

export function validateFavoriteTicker(input: string): FavoriteTickerMetadata | null {
  const ticker = input.trim().toUpperCase();
  const match = /^([A-Z0-9][A-Z0-9.-]{0,23})\.([A-Z0-9]{1,8})$/.exec(ticker);
  if (!match) return null;
  const exchange = match[2] as keyof typeof favoriteExchanges;
  const metadata = favoriteExchanges[exchange];
  if (!metadata) return null;
  return { ticker: `${match[1]}.${exchange}`, exchange, ...metadata };
}

export async function searchFavoriteTickers(query: string, token: string, fetcher: typeof fetch = fetch): Promise<FavoriteTickerSearchItem[]> {
  const value = query.trim();
  if (value.length > 48 || !/[\p{L}\p{N}]/u.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return [];
  const exact = validateFavoriteTicker(value);
  const exchange = "US";
  const providerQuery = exact ? exact.ticker.slice(0, -(exact.exchange.length + 1)) : value;
  const url = new URL(`https://eodhd.com/api/search/${encodeURIComponent(providerQuery)}`);
  const params = new URLSearchParams({ api_token: token, fmt: "json", limit: "30" });
  params.set("exchange", exchange);
  url.search = params.toString();
  const response = await request(fetcher, url, {});
  if (!response.ok) throw statusError(response, Date.now());
  const rows: unknown = parsePreservingNumbers(await response.text());
  if (!Array.isArray(rows)) throw error("invalid upstream search data", false);
  const unique = new Map<string, FavoriteTickerSearchItem>();
  for (const item of rows.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.Code !== "string" || typeof row.Exchange !== "string" ||
        typeof row.Name !== "string" || typeof row.Type !== "string" ||
        typeof row.Currency !== "string" || !favoriteTypes.has(row.Type.toLowerCase())) continue;
    const metadata = validateFavoriteTicker(`${row.Code}.${row.Exchange}`);
    if (!metadata || metadata.exchange !== exchange ||
        (exact && metadata.ticker !== exact.ticker) || !row.Name.trim() || row.Name.length > 160 ||
        !/^[A-Z]{3}$/.test(row.Currency)) continue;
    if (unique.has(metadata.ticker)) continue;
    unique.set(metadata.ticker, { ticker: metadata.ticker, name: row.Name.trim(), exchange: metadata.exchange,
      type: row.Type, currency: row.Currency });
  }
  return [...unique.values()].slice(0, 10);
}

export async function fetchFavoriteDaily(ticker: string, slotS: number, token: string, lookbackDays = 120,
  fetcher: typeof fetch = fetch, clock: () => number = Date.now): Promise<{ bars: ReturnType<typeof parseEODBars>; source: "eodhd" }> {
  const metadata = validateFavoriteTicker(ticker);
  if (!metadata) throw error("unknown favorite ticker", false);
  const local = localDate(slotS * 1000, metadata.timezone);
  return fetchDailyForCode(metadata.ticker, local, token, lookbackDays, fetcher, clock);
}

export async function fetchFavoriteDelayed(ticker: string, token: string, fetcher: typeof fetch = fetch,
  clock: () => number = Date.now): Promise<DelayedQuote> {
  const metadata = validateFavoriteTicker(ticker);
  if (!metadata) throw error("unknown favorite ticker", false);
  return fetchDelayedForCode(metadata.ticker, metadata.ticker, metadata.timezone, token, fetcher, clock);
}

export async function fetchDaily(job: Job, token: string, fetcher: typeof fetch = fetch, lookbackDays = 120, clock: () => number = Date.now): Promise<{ bars: ReturnType<typeof parseEODBars>; source: "eodhd" }> {
  const code = symbolCode(job.symbol);
  if (!code) throw error("unknown symbol", false);
  const day = dailyDate(job);
  return fetchDailyForCode(code, day, token, lookbackDays, fetcher, clock);
}

async function fetchDailyForCode(code: string, day: string, token: string, lookbackDays: number,
  fetcher: typeof fetch, clock: () => number): Promise<{ bars: ReturnType<typeof parseEODBars>; source: "eodhd" }> {
  const from = addDay(day, -lookbackDays), url = new URL(`https://eodhd.com/api/eod/${encodeURIComponent(code)}`);
  url.search = new URLSearchParams({ from, to: day, period: "d", order: "a", fmt: "json", api_token: token }).toString();
  const response = await request(fetcher, url, {});
  if (!response.ok) throw statusError(response, clock());
  return { bars: parseEODBars(await response.text()), source: "eodhd" };
}

export async function fetchDelayed(job: Job, token: string, fetcher: typeof fetch = fetch, clock: () => number = Date.now): Promise<DelayedQuote> {
  const code = symbolCode(job.symbol);
  if (!code) throw error("unknown symbol", false);
  const timezone = job.symbol === "USDJPY" ? "UTC" : job.symbol === "N225" || job.symbol === "TOPX" ? "Asia/Tokyo" : "America/New_York";
  return fetchDelayedForCode(job.symbol, code, timezone, token, fetcher, clock);
}

async function fetchDelayedForCode(symbol: string, code: string, timezone: string, token: string,
  fetcher: typeof fetch, clock: () => number): Promise<DelayedQuote> {
  const url = new URL(`https://eodhd.com/api/real-time/${encodeURIComponent(code)}`);
  url.search = new URLSearchParams({ api_token: token, fmt: "json" }).toString();
  const response = await request(fetcher, url, {});
  if (!response.ok) throw statusError(response, clock());
  const value: unknown = parsePreservingNumbers(await response.text());
  const receivedMs = clock();
  const rows = Array.isArray(value) ? value : [value];
  const row = rows.find((item: any) => item && item.code === code);
  if (!row || !Number.isSafeInteger(Number(row.timestamp)) || Number(row.timestamp) <= 0 || Number(row.timestamp) * 1000 > receivedMs) throw error("invalid upstream data", false);
  const price = exactPrice(row.close), previous = exactPrice(row.previousClose);
  if (price === null) throw error("invalid upstream data", false);
  const asofS = Number(row.timestamp);
  const tradingDay = localDate(asofS * 1000, timezone);
  return { symbol, tradingDay, asofS, priceE4: price, previousE4: previous };
}

export async function fetchTOPIXPage(from: string, to: string, page: string, key: string, fetcher: typeof fetch = fetch, clock: () => number = Date.now): Promise<{ bars: ReturnType<typeof parseJQuantsBars>["bars"]; next: string }> {
  const params = new URLSearchParams({ from: from.replaceAll("-", ""), to: to.replaceAll("-", "") });
  if (page) params.set("pagination_key", page);
  const parsed = parseJQuantsBars(await fetchJQuantsBody("/indices/bars/daily/topix", params, key, fetcher, clock));
  return { bars: parsed.bars, next: parsed.paginationKey };
}

export async function fetchJQuantsBody(path: "/indices/bars/daily/topix" | "/equities/master" | "/equities/bars/daily",
  params: URLSearchParams, key: string, fetcher: typeof fetch, clock: () => number): Promise<string> {
  const response = await request(fetcher, new URL(`https://api.jquants.com/v2${path}?${params}`), { "x-api-key": key });
  if (!response.ok) throw statusError(response, clock());
  return response.text();
}

async function request(fetcher: typeof fetch, url: URL, headers: HeadersInit): Promise<Response> {
  try {
    return await fetcher(url, { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(10_000) });
  } catch {
    throw error("request failed", true, 0, 0);
  }
}
function statusError(response: Response, nowMs: number): UpstreamError {
  const retryAfter = response.headers.get("retry-after") ?? "";
  let retryAfterMs = 0;
  if (/^\d+$/.test(retryAfter)) retryAfterMs = Math.min(Number(retryAfter), 31_536_000) * 1000;
  else if (retryAfter) { const parsed = Date.parse(retryAfter); if (Number.isFinite(parsed) && parsed > nowMs) retryAfterMs = parsed - nowMs; }
  return error(`upstream returned HTTP ${response.status}`, response.status === 408 || response.status >= 500, response.status, retryAfterMs);
}
function error(message: string, transient: boolean, status?: number, retryAfterMs = 0): UpstreamError {
  return Object.assign(new Error(message), { transient, status, retryAfterMs });
}
function exactPrice(input: unknown): number | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  return priceE4(input);
}

function dailyDate(job: Job): string {
  const timezone = job.symbol === "USDJPY" ? "UTC" : job.symbol === "N225" || job.symbol === "TOPX" ? "Asia/Tokyo" : "America/New_York";
  const local = localDate(job.slotS * 1000, timezone);
  return job.symbol === "USDJPY" ? addDay(local, -1) : local;
}
function localDate(ms: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (key: string) => parts.find(part => part.type === key)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function addDay(day: string, delta: number): string { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); }
