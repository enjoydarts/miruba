import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { commitMarketUpdates, readBoardCache, reserveAttempt, type D1Database, type Job } from "../src/database.ts";
import legacyImport from "./fixtures/legacy-import.sql?raw";

const db = (env as unknown as { DB: D1Database }).DB;

describe("D1 persistence", () => {
  it("reserves duplicate scheduled work once and never exceeds the daily budget", async () => {
    const slotS = Math.floor(Date.now() / 1000);
    const day = `test-${crypto.randomUUID()}`;
    const job: Job = { provider: "eodhd", dataset: "delayed", symbol: "N225", slotS, units: 1 };
    const duplicate = await Promise.all(Array.from({ length: 10 }, () => reserveAttempt(db, job, 0, day, 2, slotS)));
    expect(duplicate.filter(Boolean)).toHaveLength(1);
    const second = await reserveAttempt(db, { ...job, symbol: "GSPC" }, 0, day, 2, slotS);
    expect(second).toBe(true);
    const over = await reserveAttempt(db, { ...job, symbol: "IXIC" }, 0, day, 2, slotS);
    expect(over).toBe(false);
    const used = await db.prepare("SELECT used FROM budget WHERE provider='eodhd' AND day_utc=?")
      .bind(day).first<{ used: number }>();
    expect(used?.used).toBe(2);
  });

  it("publishes a board cache only for the expected generation", async () => {
    const initial = await readBoardCache(db);
    const generation = initial?.generation ?? 0;
    const published = await commitMarketUpdates(db, { expectedGeneration: generation, generatedS: Date.now() / 1000, symbols: [] });
    expect(published.published).toBe(true);
    const stale = await commitMarketUpdates(db, { expectedGeneration: generation, generatedS: Date.now() / 1000 + 1, symbols: [] });
    expect(stale.published).toBe(false);
    expect((await readBoardCache(db))?.generation).toBe(generation + 1);
  });

  it("keeps a newer persisted bar when a late collector publishes", async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const generatedS = nowS + 600;
    const generation = (await readBoardCache(db))?.generation ?? 0;
    const first = await commitMarketUpdates(db, {
      expectedGeneration: generation, generatedS, symbols: ["N225"],
      bars: [{ symbol: "N225", trading_day: "2027-01-14", close_e4: 10_000, source: "eodhd", fetched_s: nowS }],
      quotes: [{ symbol: "N225", trading_day: "2027-01-14", asof_s: nowS, price_e4: 10_500, prev_e4: 10_000, fetched_s: nowS, source: "eodhd" }],
    });
    expect(first.published).toBe(true);
    const late = await commitMarketUpdates(db, {
      expectedGeneration: generation + 1, generatedS: generatedS + 1, symbols: ["N225"],
      bars: [{ symbol: "N225", trading_day: "2027-01-14", close_e4: 9_000, source: "eodhd", fetched_s: nowS - 1 }],
      quotes: [{ symbol: "N225", trading_day: "2027-01-14", asof_s: nowS - 1, price_e4: 9_500, prev_e4: 9_000, fetched_s: nowS + 1, source: "eodhd" }],
    });
    expect(late.published).toBe(true);
    expect(late.cache.bars).toContainEqual(expect.objectContaining({ close_e4: 10_000, fetched_s: nowS }));
    expect(late.cache.quotes).toContainEqual(expect.objectContaining({ price_e4: 10_500, asof_s: nowS }));
  });

  it("counts repeated VIX observations without moving the published observation time", async () => {
    const source = { symbol: "VIX", trading_day: "2026-12-11", asof_s: 1200, price_e4: 199900,
      prev_e4: null, source: "eodhd" as const };
    for (let i = 0; i < 4; i++) {
      const before = await readBoardCache(db);
      await commitMarketUpdates(db, {
        expectedGeneration: before!.generation, generatedS: before!.generatedS + 1, symbols: ["VIX"],
        quotes: [{ ...source, fetched_s: 1210 + i }],
      });
    }
    const cache = (await readBoardCache(db))!.cache;
    expect(cache.vixUnchanged).toBe(3);
    expect(cache.quotes[0]).toMatchObject({ asof_s: 1200, fetched_s: 1210 });
  });

  it("imports legacy bars, revoked devices, daily budget totals and the initial board", async () => {
    await db.prepare("DELETE FROM job_attempts WHERE provider='eodhd' AND charged_day='2026-12-11'").run();
    await db.prepare("DELETE FROM budget WHERE provider='eodhd' AND day_utc='2026-12-11'").run();
    await db.prepare("DELETE FROM devices WHERE device_id='legacy-revoked'").run();
    await db.prepare("DELETE FROM bars WHERE symbol='N225' AND trading_day='2026-12-11'").run();
    for (const statement of legacyImport.replace(/^\s*--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean)) {
      await db.prepare(statement).run();
    }
    expect(await db.prepare("SELECT close_e4 FROM bars WHERE symbol='N225' AND trading_day='2026-12-11'").first())
      .toMatchObject({ close_e4: 522080000 });
    expect(await db.prepare("SELECT revoked_s FROM devices WHERE device_id='legacy-revoked'").first())
      .toMatchObject({ revoked_s: 200 });
    expect(await db.prepare("SELECT used FROM budget WHERE provider='eodhd' AND day_utc='2026-12-11'").first())
      .toMatchObject({ used: 5 });
    expect((await readBoardCache(db))?.cache.bars).toContainEqual(expect.objectContaining({
      symbol: "N225", close_e4: 522080000,
    }));
  });
});
