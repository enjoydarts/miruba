import { env as runtimeEnv } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serve } from "../src/api.ts";
import type { Env } from "../src/env.ts";
import { runScheduled } from "../src/scheduler.ts";

const DB = (runtimeEnv as unknown as Env).DB;

async function device() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const id = crypto.randomUUID();
  await DB.prepare("INSERT INTO devices(device_id,label,token_sha256,issued_s) VALUES(?,?,?,?)")
    .bind(id, "synthetic", hash, 0).run();
  return { id, token };
}

async function get(path: string, token?: string, overrides: Partial<Env> = {},
  source = "192.0.2.50", method = "GET") {
  const headers: Record<string, string> = { "CF-Connecting-IP": source, "Accept-Encoding": "identity" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const ctx = createExecutionContext();
  const response = await serve(new Request("http://miruba.test" + path, { headers, method }), { DB, ...overrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

afterEach(() => vi.restoreAllMocks());

describe("device HTTP API on local D1", () => {
  it("searches, saves, reads and removes a replay favorite for one device", async () => {
    let now = Date.parse("2026-12-11T01:15:00Z");
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const upstream = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected provider call"));
    const first = await device();
    const second = await device();
    const list = "/v1/favorites";
    const detail = list + "/AAPL.US";
    const call = (path: string, token?: string, method = "GET") => {
      now += 1000;
      return get(path, token, {}, "192.0.2.51", method);
    };
    expect((await call("/v1/tickers?q=AAPL")).status).toBe(401);
    expect((await call("/v1/tickers?q=AAPL&q=MSFT", first.token)).status).toBe(400);
    const search = await call("/v1/tickers?q=AAPL.US", first.token);
    expect(search.status).toBe(200);
    const found = await search.json() as { items: { ticker: string; name: string }[] };
    const apple = found.items.find((item) => item.ticker === "AAPL.US");
    expect(apple?.name).toBeTruthy();
    expect(await (await call(list, first.token)).json()).toEqual({ items: [] });
    expect(await (await call(detail, first.token, "PUT")).json()).toEqual({ items: [apple] });
    expect(await (await call(detail, first.token, "PUT")).json()).toEqual({ items: [apple] });
    expect(await (await call(list, second.token)).json()).toEqual({ items: [] });
    expect((await call(detail, second.token)).status).toBe(404);
    const result = await call(detail, first.token);
    expect(result.status).toBe(200);
    const favorite = await result.json() as {
      ticker: string; quote: { id: string; price_e4: number; series: { d: string; c: number }[] };
    };
    expect(favorite).toMatchObject({ ticker: "AAPL.US", quote: { id: "AAPL.US", source: "fixture" } });
    expect(favorite.quote.price_e4).toBeGreaterThan(0);
    expect(favorite.quote.series.length).toBeGreaterThan(0);
    const summary = await (await call("/v1/favorites/summary", first.token)).json() as {
      items: { ticker: string; price_e4: number | null; change_bp: number | null; kind: string;
        quality: string; day: string | null; as_of: string | null }[];
    };
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({ ticker: "AAPL.US", kind: "delayed", quality: "ok" });
    expect(summary.items[0].price_e4).toBeGreaterThan(0);
    expect(summary.items[0].change_bp).not.toBeNull();
    expect(await (await call(detail, first.token, "DELETE")).json()).toEqual({ items: [] });
    expect((await call(detail, first.token)).status).toBe(404);
    expect((await call("/v1/board", first.token)).status).toBe(200);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("allows 32 favorites, keeps adds idempotent at capacity, and rejects the 33rd", async () => {
    let now = Date.parse("2026-12-11T01:15:00Z");
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { token } = await device();
    const tickers = Array.from({ length: 33 }, (_, index) => `CAP${String(index).padStart(2, "0")}.US`);
    for (const [index, ticker] of tickers.entries()) {
      await DB.prepare(`INSERT INTO favorite_tickers(ticker,name,exchange,market,timezone,decimals,updated_s)
        VALUES(?,?,'US','US','America/New_York',2,?)`)
        .bind(ticker, `Capacity fixture ${index}`, now / 1000).run();
    }

    const save = (ticker: string) => {
      now += 61000;
      return get(`/v1/favorites/${ticker}`, token, {}, "192.0.2.54", "PUT");
    };
    let list: { items: { ticker: string }[] } = { items: [] };
    for (const ticker of tickers.slice(0, 32)) {
      const response = await save(ticker);
      expect(response.status).toBe(200);
      list = await response.json() as typeof list;
    }
    expect(list.items).toHaveLength(32);
    expect((await save(tickers[0])).status).toBe(200);
    const full = await save(tickers[32]);
    expect(full.status).toBe(409);
    expect(await (await get("/v1/favorites", token, {}, "192.0.2.54")).json()).toMatchObject({
      items: expect.arrayContaining(tickers.slice(0, 32).map((ticker) => expect.objectContaining({ ticker }))),
    });
  });

  it("shares provider work across devices and serves live favorite prices from D1", async () => {
    const at = Date.parse("2026-12-11T14:59:00Z");
    let now = at;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const requested: string[] = [];
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input));
      const path = url.pathname;
      requested.push(path);
      if (path.startsWith("/api/search/")) {
        expect(path).toBe("/api/search/AAPL");
        expect(url.searchParams.get("exchange")).toBe("US");
        return Response.json([
          { Code: "AAPL", Exchange: "US", Name: "Apple Inc.", Type: "Common Stock", Currency: "USD" },
          { Code: "AAPL", Exchange: "LSE", Name: "Apple Inc.", Type: "Common Stock", Currency: "GBP" },
          { Code: "AAP", Exchange: "US", Name: "Advance Auto Parts", Type: "Common Stock", Currency: "USD" },
        ]);
      }
      if (path === "/api/eod/AAPL.US") {
        return Response.json([
          { date: "2026-12-09", close: 96 },
          { date: "2026-12-10", close: 100 },
        ]);
      }
      if (path === "/api/real-time/AAPL.US") {
        return Response.json({
          code: "AAPL.US", timestamp: Math.floor(at / 1000) - 900, close: 105, previousClose: 100,
        });
      }
      return Response.json([]);
    });
    const live = {
      MARKET_MODE: "live", MARKET_SCHEDULE: "active", MARKET_COLLECTION_PAUSED: "false",
      MARKET_EOD_UNITS_DAY: "1000", EODHD_API_TOKEN: "fixture-eod",
    };
    const first = await device();
    const second = await device();
    const tickerPath = "/v1/favorites/AAPL.US";
    const call = (path: string, token: string, method = "GET") => {
      now += 1000;
      return get(path, token, live, "192.0.2.52", method);
    };
    expect(await (await call("/v1/tickers?q=AAPL.US", first.token)).json())
      .toEqual({ items: [{ ticker: "AAPL.US", name: "Apple Inc." }] });
    expect((await call("/v1/tickers?q=aapl.us", second.token)).status).toBe(200);
    expect(requested.filter((path) => path.startsWith("/api/search/"))).toHaveLength(1);
    const searchCharge = await DB.prepare(`SELECT sum(units) AS units FROM job_attempts
      WHERE provider='eodhd' AND dataset='search'`).first<number>("units");
    expect(searchCharge).toBe(1);
    expect((await call(tickerPath, first.token, "PUT")).status).toBe(200);
    expect((await call(tickerPath, second.token, "PUT")).status).toBe(200);
    expect(await (await call(tickerPath, first.token)).json())
      .toMatchObject({ quote: { kind: "missing" } });
    expect(requested).toHaveLength(1);

    now = at + 60000;
    await Promise.all(Array.from({ length: 2 }, () => runScheduled({ DB, ...live }, now, fetch, () => now)));
    expect(requested.filter((path) => path === "/api/eod/AAPL.US")).toHaveLength(1);
    expect(requested.filter((path) => path === "/api/real-time/AAPL.US")).toHaveLength(1);
    const beforeRead = upstream.mock.calls.length;
    for (const { token } of [first, second]) {
      expect(await (await call(tickerPath, token)).json()).toMatchObject({
        ticker: "AAPL.US",
        quote: { id: "AAPL.US", kind: "delayed", source: "eodhd", price_e4: 1050000,
          prev_e4: 1000000, change_bp: 500, series: [{ d: "2026-12-09", c: 960000 }, { d: "2026-12-10", c: 1000000 }] },
      });
      expect(await (await call("/v1/favorites/summary", token)).json()).toMatchObject({
        items: [{ ticker: "AAPL.US", price_e4: 1050000, change_bp: 500, kind: "delayed", quality: "ok",
          day: "2026-12-11", as_of: "2026-12-11T14:44:00Z" }],
      });
    }
    expect(upstream).toHaveBeenCalledTimes(beforeRead);

    expect((await call(tickerPath, first.token, "DELETE")).status).toBe(200);
    await DB.prepare("UPDATE devices SET revoked_s=? WHERE device_id=?")
      .bind(Math.floor(now / 1000), second.id).run();
    now += 15 * 60000;
    await runScheduled({ DB, ...live }, now, fetch, () => now);
    expect(requested.filter((path) => path === "/api/real-time/AAPL.US")).toHaveLength(1);
  });

  it("looks up Tokyo security codes and caches daily closes through J-Quants", async () => {
    const at = Date.parse("2026-12-11T01:20:00Z");
    let now = at;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let listings = 0;
    let daily = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
      const url = new URL(String(input));
      expect(url.hostname).toBe("api.jquants.com");
      expect(new Headers(options?.headers).get("x-api-key")).toBe("fixture-jq");
      if (url.pathname === "/v2/equities/master") {
        listings++;
        expect(["7203", "72030"]).toContain(url.searchParams.get("code"));
        return Response.json({ data: [{ Code: "72030", CoName: "トヨタ自動車", CoNameEn: "Toyota Motor Corporation", Mkt: "0111" }] });
      }
      if (url.pathname === "/v2/equities/bars/daily") {
        daily++;
        expect(["7203", "72030"]).toContain(url.searchParams.get("code"));
        return Response.json({ data: [
          { Date: "2026-12-09", Code: "72030", C: 3000 },
          { Date: "2026-12-10", Code: "72030", C: 3150 },
          { Date: "2026-12-11", Code: "72030", C: 4000 },
        ] });
      }
      return Response.json({ data: [] });
    });
    const live = {
      MARKET_MODE: "live", MARKET_SCHEDULE: "active", MARKET_COLLECTION_PAUSED: "false",
      MARKET_JQ_REQUESTS_DAY: "100", JQUANTS_API_KEY: "fixture-jq",
    };
    const { token } = await device();
    const call = (path: string, method = "GET") => {
      now += 1000;
      return get(path, token, live, "192.0.2.53", method);
    };
    expect(await (await call("/v1/tickers?q=7203")).json())
      .toMatchObject({ items: [{ ticker: "7203.TSE" }] });
    expect(await (await call("/v1/tickers?q=72030")).json())
      .toMatchObject({ items: [{ ticker: "7203.TSE" }] });
    expect(listings).toBe(1);
    const tickerPath = "/v1/favorites/7203.TSE";
    expect((await call(tickerPath, "PUT")).status).toBe(200);
    now = at + 60000;
    await runScheduled({ DB, ...live }, now, fetch, () => now);
    expect(daily).toBe(1);
    expect(await (await call(tickerPath)).json()).toMatchObject({
      ticker: "7203.TSE",
      quote: { kind: "daily", source: "jquants", day: "2026-12-10",
        price_e4: 31500000, prev_e4: 30000000, change_bp: 500 },
    });
  });

  it("uses durable rolling limits, rejects revoked tokens and keeps health minimal", async () => {
    const now = Date.parse("2026-12-11T01:15:00Z");
    const time = vi.spyOn(Date, "now").mockReturnValue(now);
    const { id, token } = await device();
    expect(await (await get("/healthz")).json()).toEqual({ status: "ok" });
    expect(await (await get("/readyz")).json()).toEqual({ status: "ok" });
    expect((await get("/v1/board")).status).toBe(401);
    const responses = await Promise.all(Array.from({ length: 10 }, () => get("/v1/board", token)));
    expect(responses.filter((response) => response.status === 200)).toHaveLength(3);
    expect(responses.filter((response) => response.status === 429)).toHaveLength(7);
    const response = responses.find((item) => item.status === 200)!;
    expect(response.headers.get("Cache-Control")).toBe("private, no-store, no-transform");
    expect((await response.json() as { mode: string }).mode).toBe("replay");
    for (const second of [1, 2, 3]) {
      time.mockReturnValue(now + second * 1000);
      for (let i = 0; i < 3; i++) expect((await get("/v1/board", token)).status).toBe(200);
    }
    time.mockReturnValue(now + 5000);
    expect((await get("/v1/board", token)).status).toBe(429);
    time.mockReturnValue(now + 60000);
    expect((await get("/v1/board", token)).status).toBe(200);
    await DB.prepare("UPDATE devices SET revoked_s=1 WHERE device_id=?").bind(id).run();
    expect((await get("/v1/board", token)).status).toBe(401);
  });

  it("serves the largest live display from one cached generation without ingest", async () => {
    const now = Date.parse("2026-12-11T01:15:00Z");
    const nowS = Math.floor(now / 1000);
    vi.spyOn(Date, "now").mockReturnValue(now);
    const upstream = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Upstream is offline"));
    const ids = ["N225", "TOPX", "GSPC", "IXIC", "SOX", "VIX", "USDJPY", "DJI", "NDX", "NYFANG"];
    const bars = ids.flatMap((symbol) => Array.from({ length: 60 }, (_, index) => ({
      symbol, trading_day: new Date(now - (60 - index) * 86400000).toISOString().slice(0, 10),
      close_e4: 999999998000 + index, fetched_s: nowS - 3600, source: "eodhd",
    })));
    const quotes = [{ symbol: "N225", trading_day: "2026-12-11", asof_s: nowS - 3600,
      price_e4: 523640000, prev_e4: null, fetched_s: nowS - 1800, source: "eodhd" }];
    await DB.prepare("UPDATE board_state SET generation=7, generated_s=?, payload_json=? WHERE singleton=1")
      .bind(nowS - 1800, JSON.stringify({ bars, quotes, states: [] })).run();
    const live = { MARKET_MODE: "live", MARKET_EXTRA_US: "true", MARKET_SCHEDULE: "active" };
    const readAttempts = () => DB.prepare("SELECT count(*) AS n FROM job_attempts").first<number>("n");
    const before = await readAttempts();
    const devices = await Promise.all(Array.from({ length: 5 }, () => device()));
    for (const { token } of devices) {
      const response = await get("/v1/board", token, live);
      expect(response.status).toBe(200);
      const bytes = await response.arrayBuffer();
      expect(bytes.byteLength).toBeLessThanOrEqual(32768);
      const board = JSON.parse(new TextDecoder().decode(bytes));
      expect(board).toMatchObject({ mode: "live", seq: 7, focus: "N225", poll_s: 30 });
      expect(board.quotes).toHaveLength(10);
      for (const quote of board.quotes) expect(quote.series).toHaveLength(60);
      expect(board.quotes[0]).toMatchObject({ kind: "delayed", quality: "stale", as_of: "2026-12-11T00:15:00Z" });
    }
    expect(await readAttempts()).toBe(before);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("does not count the Japanese lunch break toward delayed quote staleness", async () => {
    const now = Date.parse("2026-12-11T03:41:00Z"); // 12:41 JST
    vi.spyOn(Date, "now").mockReturnValue(now);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected provider call"));
    const nowS = Math.floor(now / 1000);
    const ids = ["N225", "TOPX", "GSPC", "IXIC", "SOX", "VIX", "USDJPY"];
    const bars = ids.map((symbol) => ({ symbol, trading_day: "2026-12-10", close_e4: 580000000,
      fetched_s: nowS - 86400, source: "eodhd" }));
    const live = { MARKET_MODE: "live", MARKET_EXTRA_US: "false", MARKET_SCHEDULE: "active" };

    for (const [observedAt, expected] of [
      ["2026-12-11T02:30:00Z", "ok"], // 11:30 observation, 11 minutes of trading time old
      ["2026-12-11T02:15:00Z", "ok"], // 11:15 observation, 26 minutes of trading time old
      ["2026-12-11T01:45:00Z", "stale"], // 10:45 observation, 56 minutes of trading time old
    ] as const) {
      const asofS = Math.floor(Date.parse(observedAt) / 1000);
      const quotes = [{ symbol: "N225", trading_day: "2026-12-11", asof_s: asofS,
        price_e4: 580811914, prev_e4: 580000000, fetched_s: asofS + 900, source: "eodhd" }];
      await DB.prepare("UPDATE board_state SET generation=8, generated_s=?, payload_json=? WHERE singleton=1")
        .bind(asofS + 900, JSON.stringify({ bars, quotes, states: [] })).run();
      const { token } = await device();
      const response = await get("/v1/board", token, live);
      expect(response.status).toBe(200);
      const board = await response.json() as { quotes: { id: string; quality: string }[] };
      expect(board.quotes.find((quote) => quote.id === "N225")?.quality).toBe(expected);
    }
  });
});
