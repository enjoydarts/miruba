import { env as runtimeEnv } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serve } from "../src/api.ts";
import type { Env } from "../src/env.ts";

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

async function get(path: string, token?: string, overrides: Partial<Env> = {}, source = "192.0.2.50") {
  const headers: Record<string, string> = { "CF-Connecting-IP": source, "Accept-Encoding": "identity" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const ctx = createExecutionContext();
  const response = await serve(new Request("http://miruba.test" + path, { headers }), { DB, ...overrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

afterEach(() => vi.restoreAllMocks());

describe("device HTTP API on local D1", () => {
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
});
