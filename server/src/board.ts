import lunch from "../../fixtures/board/lunch.json" with { type: "json" };
import morning from "../../fixtures/board/morning.json" with { type: "json" };
import partial from "../../fixtures/board/partial.json" with { type: "json" };
import tokyo from "../../fixtures/board/tokyo.json" with { type: "json" };
import us from "../../fixtures/board/us.json" with { type: "json" };
import weekend from "../../fixtures/board/weekend.json" with { type: "json" };
import symbols from "../../config/symbols.json" with { type: "json" };
import { calendar, isTradingDate, localTimeToMs, previousTradingDay, session } from "./calendar.ts";
import { readBoardCache } from "./database.ts";
import type { BoardCache } from "./database.ts";
import type { Env } from "./env.ts";
import type { FavoriteTicker } from "./favorites.ts";
import { changeBP } from "./market.ts";

const scenes = new Map(Object.entries({ lunch, morning, partial, tokyo, us, weekend }));
export const replayNames = new Set(scenes.keys());
type Exchange = "JP" | "US";
type Market = Exchange | "FX";
type Bar = BoardCache["bars"][number];
type State = BoardCache["states"][number];
type Delayed = BoardCache["quotes"][number];

const dayMs = 86400000;
const zones = {
  JP: new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }),
  US: new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }),
};

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const exchangeDate = (market: Exchange, ms: number) => {
  const parts = Object.fromEntries(zones[market].formatToParts(ms).map((part) => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minute: 60 * +parts.hour + +parts.minute };
};

function marketView(market: Exchange, ms: number) {
  const { day, minute } = exchangeDate(market, ms);
  const { state: phase, nextAt } = session(calendar, market, ms);
  const next_event = nextAt === null ? "unknown" : phase === "break" ? "resume" :
    phase === "open" ? market === "JP" && minute < 690 ? "break" : "close" : "open";
  return { day, phase, next_at: nextAt === null ? null : iso(nextAt), next_event };
}

function priorClose(bars: Bar[], market: Market, day: string) {
  if (market === "FX") return bars.findLast((bar) => bar.trading_day < day)?.close_e4 ?? null;
  const previous = previousTradingDay(calendar, market, day);
  return bars.find((bar) => bar.trading_day === previous)?.close_e4 ?? null;
}

function dailyStale(market: Market, bar: Bar, now: number): boolean {
  if (market === "FX") {
    const utc = new Date(now);
    const day = utc.getUTCDay();
    const minutes = utc.getUTCHours() * 60 + utc.getUTCMinutes();
    const cutoff = now - (day >= 2 && day <= 6 && minutes >= 120 ? dayMs : dayMs * 2);
    const due = new Date(cutoff);
    const offset = due.getUTCDay() === 0 ? 2 : due.getUTCDay() === 6 ? 1 : 0;
    return bar.trading_day < utcDay(cutoff - offset * dayMs);
  }
  const { day, minute } = exchangeDate(market, now);
  if (!calendar.years.includes(+day.slice(0, 4))) return false;
  const expected = isTradingDate(calendar, market, day) && minute >= 20 * 60
    ? day : previousTradingDay(calendar, market, day);
  return expected !== null && bar.trading_day < expected;
}

function delayedStale(market: Market, asOf: number, now: number, env: Env): boolean {
  if (market === "FX") {
    const weekday = new Date(now).getUTCDay();
    return env.MARKET_SCHEDULE === "active" && weekday > 0 && weekday < 6 && now - asOf > 75 * 60000;
  }
  if (session(calendar, market, now).state !== "open") return false;
  const age = market === "JP" ? japaneseTradingAge(asOf, now) : now - asOf;
  return age > 45 * 60000;
}

function japaneseTradingAge(asOf: number, now: number): number {
  const observed = exchangeDate("JP", asOf);
  const current = exchangeDate("JP", now);
  if (observed.day !== current.day || current.minute < 12 * 60 + 30 || observed.minute >= 12 * 60 + 30) {
    return now - asOf;
  }
  const breakStart = localTimeToMs(current.day, "11:30", calendar.JP.tz);
  const breakEnd = localTimeToMs(current.day, "12:30", calendar.JP.tz);
  const overlap = Math.max(0, Math.min(now, breakEnd) - Math.max(asOf, breakStart));
  return now - asOf - overlap;
}

function quote(id: string, market: Market, bars: Bar[], raw: Delayed | undefined, states: State[], now: number, env: Env, vixUnchanged: number) {
  const validBars = bars.filter((bar) => bar.fetched_s * 1000 <= now);
  const last = validBars.at(-1);
  const delayed = raw && raw.asof_s <= raw.fetched_s && raw.fetched_s * 1000 <= now ? raw : undefined;
  const daily = last && (!delayed || last.trading_day >= delayed.trading_day) ? last : undefined;
  const selected = daily ?? delayed;
  if (!selected) {
    return {
      id, kind: "missing", quality: "missing", source: "none", day: null,
      as_of: null, fetched_at: null, price_e4: null, prev_e4: null, change_bp: null, series: [],
    };
  }

  const kind = daily ? "daily" : "delayed";
  const day = selected.trading_day;
  const price = daily ? daily.close_e4 : delayed!.price_e4;
  const asOf = daily ? null : delayed!.asof_s * 1000;
  const prev = priorClose(validBars, market, day);
  const bp = prev === null ? null : changeBP(price, prev);
  const failed = states.some((state) =>
    state.provider === selected.source && state.dataset === kind && state.failures >= 2);
  const vixStopped = !daily && id === "VIX" && vixUnchanged >= 3 && session(calendar, "US", now).state === "open";
  const stale = failed || vixStopped || (daily ? dailyStale(market, daily, now) : delayedStale(market, asOf!, now, env));
  const series = validBars.filter((bar) => daily ? bar.trading_day <= day : bar.trading_day < day)
    .slice(-60).map((bar) => ({ d: bar.trading_day, c: bar.close_e4 }));
  return {
    id, kind, quality: stale ? "stale" : "ok", source: selected.source, day,
    as_of: asOf === null ? null : iso(asOf), fetched_at: iso(selected.fetched_s * 1000),
    price_e4: price, prev_e4: bp === null ? null : prev, change_bp: bp, series,
  };
}

export function liveBoard(cache: BoardCache, seq: number, env: Env, now: number) {
  const jp = marketView("JP", now);
  const us = marketView("US", now);
  const activeJP = jp.phase === "open" || jp.phase === "break" || jp.phase === "post";
  const focus = us.phase === "open" ? "GSPC" : activeJP ? "N225" : jp.phase === "pre" ? "SOX" : "GSPC";
  const poll_s = us.phase === "open" || jp.phase === "open" ? 30 : activeJP || jp.phase === "pre" ? 60 : 300;
  const extra_us = env.MARKET_EXTRA_US === "true";
  const histories = new Map<string, Bar[]>();
  const states = new Map<string, State[]>();
  const delayed = new Map(cache.quotes.map((row) => [row.symbol, row]));
  for (const row of cache.bars) {
    const bars = histories.get(row.symbol) ?? [];
    if (!histories.has(row.symbol)) histories.set(row.symbol, bars);
    bars.push(row);
  }
  for (const row of cache.states) {
    const group = states.get(row.symbol) ?? [];
    if (!states.has(row.symbol)) states.set(row.symbol, group);
    group.push(row);
  }
  return {
    version: 1, seq, mode: "live", generated_at: iso(now), calendar: calendar.edition,
    jp, us, focus, extra_us, poll_s,
    quotes: symbols.filter((symbol) => extra_us || symbol.group === "base").map(({ id, market }) =>
      quote(id, market as Market, (histories.get(id) ?? []).sort((a, b) => a.trading_day.localeCompare(b.trading_day)),
        delayed.get(id), states.get(id) ?? [], now, env, cache.vixUnchanged ?? 0)),
  };
}

export function favoriteQuote(cache: BoardCache, favorite: FavoriteTicker, now: number, env: Env, replay = false) {
  const builtIn = symbols.find((symbol) => symbol.eodhd === favorite.ticker);
  if (replay) {
    const seed = [...favorite.ticker].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 10_000, 7);
    const price = (20_000 + seed * 37) * 10_000;
    const day = utcDay(now);
    const series = [0, 1, 2, 3, 4].map((offset) => ({
      d: utcDay(now - (5 - offset) * dayMs), c: price - (5 - offset) * 100_000,
    }));
    const previous = series.at(-1)!.c;
    return {
      id: favorite.ticker, kind: "delayed", quality: "ok", source: "fixture", day,
      as_of: iso(now), fetched_at: iso(now), price_e4: price, prev_e4: previous,
      change_bp: changeBP(price, previous), series,
    };
  }

  const symbol = builtIn?.id ?? `FAV:${favorite.ticker}`;
  const market = favorite.market;
  const result = quote(symbol, market, cache.bars.filter((bar) => bar.symbol === symbol)
    .sort((a, b) => a.trading_day.localeCompare(b.trading_day)),
  cache.quotes.find((row) => row.symbol === symbol), cache.states.filter((state) => state.symbol === symbol),
  now, env, 0);
  return { ...result, id: favorite.ticker };
}

export async function loadBoard(env: Env, now: number) {
  if (!env.MARKET_MODE || env.MARKET_MODE === "replay") {
    return scenes.get(env.MARKET_REPLAY ?? "tokyo") ?? null;
  }
  if (env.MARKET_MODE !== "live") return null;
  const board = await readBoardCache(env.DB);
  return board ? liveBoard(board.cache, board.generation, env, now) : null;
}
