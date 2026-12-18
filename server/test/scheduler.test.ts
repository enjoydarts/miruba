import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { runScheduled } from "../src/scheduler.ts";
import { readBoardCache } from "../src/database.ts";
import type { D1Database } from "../src/database.ts";
import { liveBoard } from "../src/board.ts";
const testDB = (env as unknown as { DB: D1Database }).DB;

describe("scheduled market sync", () => {
  beforeEach(async () => {
    await testDB.batch([
      testDB.prepare("DELETE FROM job_attempts"),
      testDB.prepare("DELETE FROM budget"),
      testDB.prepare("DELETE FROM ingest_state"),
      testDB.prepare("DELETE FROM provider_state"),
      testDB.prepare("DELETE FROM bars"),
      testDB.prepare("DELETE FROM quotes"),
      testDB.prepare("UPDATE board_state SET generated_s=0 WHERE singleton=1"),
    ]);
  });
  it("does not call upstream in replay mode", async () => {
    const upstream = vi.fn(async () => { throw new Error("unexpected upstream access"); });
    const result = await runScheduled({ DB: testDB, MARKET_MODE: "replay" }, Date.parse("2026-06-07T12:00:00Z"), upstream as typeof fetch, () => Date.parse("2026-06-07T12:00:00Z"));
    expect(result).toEqual({ jobs: 0, sent: 0, succeeded: 0 });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("refreshes N225 with the 11:30 observation during the lunch break", async () => {
    const db = testDB;
    const at1130 = Date.parse("2026-06-02T02:30:00Z");
    const at1150 = Date.parse("2026-06-02T02:50:00Z");
    const observations = [
      { timestamp: Math.floor(Date.parse("2026-06-02T02:15:00Z") / 1000), close: "58081.1914" },
      { timestamp: Math.floor(Date.parse("2026-06-02T02:30:00Z") / 1000), close: "58300.68" },
    ];
    for (const symbol of ["N225", "TOPX", "GSPC", "IXIC", "SOX", "VIX", "USDJPY"]) {
      await db.prepare(`INSERT INTO bars(symbol,trading_day,close_e4,source,fetched_s) VALUES(?,'2026-06-01',579000000,'eodhd',?)`)
        .bind(symbol, Math.floor(at1130 / 1000) - 100).run();
    }
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).includes("/real-time/N225.INDX")) return Response.json([]);
      const observation = observations.shift();
      if (!observation) throw new Error("unexpected extra quote request");
      return Response.json({ code: "N225.INDX", ...observation, previousClose: "57900" });
    });
    const options = { DB: db, MARKET_MODE: "live", MARKET_SCHEDULE: "active", MARKET_EOD_UNITS_DAY: "20", EODHD_API_TOKEN: "fixture" };

    await runScheduled(options, at1130, fetcher as typeof fetch, () => at1130);
    const first = await readBoardCache(db);
    expect(first?.cache.quotes.find(quote => quote.symbol === "N225")?.price_e4).toBe(580_811_914);

    await runScheduled(options, at1150, fetcher as typeof fetch, () => at1150);
    const refreshed = await readBoardCache(db);
    expect(fetcher.mock.calls.filter(([input]) => String(input).includes("/real-time/N225.INDX"))).toHaveLength(2);
    expect(refreshed?.cache.quotes.find(quote => quote.symbol === "N225")).toMatchObject({
      asof_s: Math.floor(Date.parse("2026-06-02T02:30:00Z") / 1000),
      price_e4: 583_006_800,
    });
    const board = liveBoard(refreshed!.cache, refreshed!.generation, options, Date.parse("2026-06-02T02:55:00Z"));
    expect(board.jp.phase).toBe("break");
    expect(board.quotes.find(quote => quote.id === "N225")).toMatchObject({ kind: "delayed", quality: "ok", price_e4: 583_006_800 });
  });

  it("reserves each same-minute request once under ten concurrent Cron deliveries", async () => {
    const db = testDB;
    const at = Date.parse("2026-06-02T09:30:00Z");
    for (const symbol of ["GSPC", "IXIC", "SOX", "VIX", "USDJPY"]) {
      await db.prepare(`INSERT INTO bars(symbol,trading_day,close_e4,source,fetched_s) VALUES(?,'2026-06-01',1000000,'eodhd',?) ON CONFLICT(symbol,trading_day) DO UPDATE SET fetched_s=excluded.fetched_s`).bind(symbol, Math.floor(at / 1000) - 100).run();
    }
    const fetcher = vi.fn(async () => new Response('[{"date":"2026-06-02","close":123.45}]', { status: 200 }));
    const options = { DB: db, MARKET_MODE: "live", MARKET_SCHEDULE: "daily", MARKET_EOD_UNITS_DAY: "20", EODHD_API_TOKEN: "fixture" };
    await Promise.all(Array.from({ length: 10 }, () => runScheduled(options, at, fetcher as typeof fetch, () => at)));
    expect(fetcher).toHaveBeenCalledTimes(2);
    const attempts = await db.prepare(`SELECT COUNT(*) AS n FROM job_attempts WHERE slot_s=? AND dataset='daily'`).bind(Math.floor(at / 1000)).first<{ n: number }>();
    expect(attempts?.n).toBe(2);
  });

  it("charges each send on its actual UTC day and stamps rows at receipt", async () => {
    const db = testDB;
    const scheduled = Date.parse("2026-06-04T09:30:00Z");
    for (const symbol of ["GSPC", "IXIC", "SOX", "VIX", "USDJPY"]) {
      await db.prepare(`INSERT INTO bars(symbol,trading_day,close_e4,source,fetched_s) VALUES(?,'2026-06-03',1000000,'eodhd',?) ON CONFLICT(symbol,trading_day) DO UPDATE SET fetched_s=excluded.fetched_s`).bind(symbol, Math.floor(scheduled / 1000) - 100).run();
    }
    const times = [
      scheduled, Date.parse("2026-06-04T23:59:57Z"), Date.parse("2026-06-04T23:59:59Z"),
      Date.parse("2026-06-05T00:00:02Z"), Date.parse("2026-06-05T00:00:03Z"),
      Date.parse("2026-06-05T00:00:04Z"), Date.parse("2026-06-05T00:00:05Z"),
      Date.parse("2026-06-05T00:00:08Z"), Date.parse("2026-06-05T00:00:09Z"),
      Date.parse("2026-06-05T00:00:10Z"),
    ];
    let index = 0;
    const clock = () => times[Math.min(index++, times.length - 1)]!;
    const fetcher = vi.fn(async () => new Response('[{"date":"2026-06-04","close":123.45}]', { status: 200 }));
    await runScheduled({ DB: db, MARKET_MODE: "live", MARKET_SCHEDULE: "daily", MARKET_EOD_UNITS_DAY: "20", EODHD_API_TOKEN: "fixture" }, scheduled, fetcher as typeof fetch, clock);
    const attempts = await db.prepare(`SELECT symbol,charged_day,started_s,ended_s FROM job_attempts WHERE slot_s=? AND dataset='daily' ORDER BY symbol`).bind(Math.floor(scheduled / 1000)).all<{ symbol: string; charged_day: string; started_s: number; ended_s: number }>();
    expect(attempts.results).toEqual([
      { symbol: "N225", charged_day: "2026-06-04", started_s: Math.floor(times[2]! / 1000), ended_s: Math.floor(times[4]! / 1000) },
      { symbol: "TOPX", charged_day: "2026-06-05", started_s: Math.floor(times[6]! / 1000), ended_s: Math.floor(times[8]! / 1000) },
    ]);
    const receipt = await db.prepare(`SELECT fetched_s FROM bars WHERE symbol='N225' AND trading_day='2026-06-04'`).first<{ fetched_s: number }>();
    expect(receipt?.fetched_s).toBe(Math.floor(times[3]! / 1000));
  });

  it("persists a 429 pause and resumes the original slot after Retry-After", async () => {
    const db = testDB;
    const at = Date.parse("2026-06-03T09:30:00Z");
    let n225Calls = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("N225.INDX") && n225Calls++ === 0) return new Response("", { status: 429, headers: { "Retry-After": "120" } });
      return new Response('[{"date":"2026-06-03","close":123.45}]', { status: 200 });
    });
    const options = { DB: db, MARKET_MODE: "live", MARKET_SCHEDULE: "daily", MARKET_EOD_UNITS_DAY: "20", EODHD_API_TOKEN: "fixture" };
    await runScheduled(options, at, fetcher as typeof fetch, () => at);
    const at60 = at + 60_000;
    await runScheduled(options, at60, fetcher as typeof fetch, () => at60);
    expect(n225Calls).toBe(1);
    const at120 = at + 120_000;
    await runScheduled(options, at120, fetcher as typeof fetch, () => at120);
    expect(n225Calls).toBe(2);
    const attempts = await db.prepare(`SELECT slot_s,attempt,result FROM job_attempts WHERE symbol='N225' AND dataset='daily' AND slot_s=? ORDER BY attempt`).bind(Math.floor(at / 1000)).all<{ slot_s: number; attempt: number; result: string }>();
    expect(attempts.results).toEqual([
      { slot_s: Math.floor(at / 1000), attempt: 0, result: "error" },
      { slot_s: Math.floor(at / 1000), attempt: 1, result: "ok" },
    ]);
  });

  it("retries a failed J-Quants page with a new page attempt and stable slot", async () => {
    const db = testDB;
    const at = Date.parse("2026-06-05T09:30:00Z");
    let pageOneCalls = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/indices/bars/daily/topix")) {
        if (!url.includes("pagination_key")) return new Response('{"data":[{"Date":"2026-06-05","C":123.45}],"pagination_key":"next-page"}', { status: 200 });
        if (pageOneCalls++ === 0) return new Response("", { status: 503 });
        return new Response('{"data":[{"Date":"2026-06-04","C":120.00}],"pagination_key":""}', { status: 200 });
      }
      return new Response("[]", { status: 200 });
    });
    const options = { DB: db, MARKET_MODE: "live", MARKET_SCHEDULE: "daily", MARKET_JQ_REQUESTS_DAY: "20", JQUANTS_API_KEY: "jq-fixture" };
    await runScheduled(options, at, fetcher as typeof fetch, () => at);
    const retryAt = at + 60_000;
    await runScheduled(options, retryAt, fetcher as typeof fetch, () => retryAt);
    const pages = await db.prepare(`SELECT slot_s,page_no,attempt,result FROM job_attempts WHERE provider='jquants' AND symbol='TOPX' AND slot_s=? ORDER BY page_no,attempt`).bind(Math.floor(at / 1000)).all<{ slot_s: number; page_no: number; attempt: number; result: string }>();
    expect(pages.results).toEqual([
      { slot_s: Math.floor(at / 1000), page_no: 0, attempt: 0, result: "error" },
      { slot_s: Math.floor(at / 1000), page_no: 0, attempt: 1, result: "ok" },
      { slot_s: Math.floor(at / 1000), page_no: 1, attempt: 0, result: "error" },
      { slot_s: Math.floor(at / 1000), page_no: 1, attempt: 1, result: "ok" },
    ]);
  });
});
