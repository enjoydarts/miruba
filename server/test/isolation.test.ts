import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { expect, it } from "vitest";
import { serve } from "../src/api.ts";
import type { Env } from "../src/env.ts";
import { runScheduled } from "../src/scheduler.ts";

const DB = (env as unknown as Env).DB;

it("five polling devices do not change upstream traffic, even during a delayed request", async () => {
  const config = {
    DB, MARKET_MODE: "live", MARKET_SCHEDULE: "daily", MARKET_EOD_UNITS_DAY: "20",
    EODHD_API_TOKEN: "synthetic",
  };
  let tokens: string[] = [];
  for (const count of [0, 5]) {
    const day = count ? "2026-12-09" : "2026-12-08";
    const prior = count ? "2026-12-08" : "2026-12-07";
    const at = Date.parse(day + "T09:30:00Z");
    const fetched = Math.floor(at / 1000) - 3600;
    await DB.batch(["GSPC", "IXIC", "SOX", "VIX", "USDJPY"].map((id) => DB.prepare(
      "INSERT OR IGNORE INTO bars VALUES(?,?,1000000,'eodhd',?)",
    ).bind(id, prior, fetched)));

    tokens = await Promise.all(Array.from({ length: count }, async () => {
      const token = crypto.randomUUID().replaceAll("-", "") + "ABCDEFGHIJK";
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      await DB.prepare("INSERT INTO devices (device_id,label,token_sha256,issued_s) VALUES(?,?,?,?)")
        .bind(crypto.randomUUID(), "simulated device", hash, fetched).run();
      return token;
    }));

    let begin!: () => void;
    let resume!: () => void;
    const inFlight = new Promise<void>((resolve) => { begin = resolve; });
    const wait = new Promise<void>((resolve) => { resume = resolve; });
    let upstreamCount = 0;
    const fetcher = (async () => {
      upstreamCount++;
      begin();
      await wait;
      return Response.json([{ date: day, close: 123.45 }]);
    }) as typeof fetch;
    const collection = runScheduled(config, at, fetcher, () => at);
    await Promise.race([inFlight, collection.then(() => { throw new Error("No fixture collection started"); })]);
    try {
      const requests = tokens.flatMap((token) => Array.from({ length: 5 }, async () => {
        const ctx = createExecutionContext();
        const response = await serve(new Request("http://miruba.test/v1/board", {
          headers: { Authorization: `Bearer ${token}` },
        }), config, ctx);
        await waitOnExecutionContext(ctx);
        return response.status;
      }));
      const responses = await Promise.all(requests);
      expect(responses.filter((status) => status === 200)).toHaveLength(count * 3);
      expect(responses.filter((status) => status === 429)).toHaveLength(count * 2);
      expect(upstreamCount).toBe(1);
    } finally {
      resume();
    }
    await collection;
    expect(upstreamCount).toBe(2);
  }
});
