import { env as runtimeEnv } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { serve } from "../src/api.ts";
import type { Env } from "../src/env.ts";

const DB = (runtimeEnv as unknown as Env).DB;

async function device() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const id = crypto.randomUUID();
  await DB.prepare("INSERT INTO devices(device_id,label,token_sha256,issued_s) VALUES(?,?,?,?)")
    .bind(id, "weather-test", digest, 0).run();
  return { id, token };
}

async function get(path: string, token: string, env: Partial<Env>) {
  const ctx = createExecutionContext();
  const response = await serve(new Request(`https://miruba.test${path}`, {
    headers: { Authorization: `Bearer ${token}`, "CF-Connecting-IP": "192.0.2.90", "Accept-Encoding": "identity" },
  }), { DB, ...env }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

function json(value: unknown) {
  return new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
}

describe("weather API", () => {
  it("authenticates, scopes location to the configured device, and serves bounded cached forecasts", async () => {
    const now = Date.parse("2026-12-13T03:00:00Z");
    vi.spyOn(Date, "now").mockReturnValue(now);
    const owner = await device();
    const other = await device();
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
      const request = new Request(input, options);
      expect(request.redirect).toBe("manual");
      const url = new URL(request.url);
      if (url.hostname === "vistink.example") return json({
        latitude: 35.6895, longitude: 139.6917, label: "Chiyoda-ku", observedAt: "2026-12-13T02:58:00.123Z",
      });
      if (url.hostname === "geoapi.heartrails.com") {
        expect(url.searchParams.get("method")).toBe("searchByGeoLocation");
        expect(url.searchParams.get("x")).toBe("139.692");
        expect(url.searchParams.get("y")).toBe("35.690");
        return json({ response: { location: [
          { prefecture: "東京都", city: "中央区", distance: 1400 },
          { prefecture: "東京都", city: "千代田区", town: "内幸町", x: "139.69", y: "35.68", distance: 150 },
        ] } });
      }
      if (url.pathname === "/bosai/common/const/area.json") return json({
        offices: { "130000": { name: "東京予報区", enName: "Tokyo" } },
        class10s: { "130010": { name: "東京地方", enName: "Tokyo area", parent: "130000" } },
        class15s: { "130011": { name: "２３区西部", enName: "Tokyo 23 wards west", parent: "130010" } },
        class20s: { "1310100": { name: "千代田区", enName: "Chiyoda City", parent: "130011" } },
      });
      if (url.hostname === "api.open-meteo.com") {
        expect(url.searchParams.get("latitude")).toBe("35.69");
        expect(url.searchParams.get("longitude")).toBe("139.69");
        expect(url.searchParams.get("timezone")).toBe("auto");
        return json({
          current: { temperature_2m: 20.6, relative_humidity_2m: 55.4, weather_code: 2 },
          hourly: {
            time: Array.from({ length: 8 }, (_, i) => `2026-12-13T${String(12 + i).padStart(2, "0")}:00`),
            temperature_2m: Array(8).fill(21), precipitation_probability: Array(8).fill(30), weather_code: Array(8).fill(2),
          },
          daily: {
            time: ["2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"],
            temperature_2m_min: Array(5).fill(14), temperature_2m_max: Array(5).fill(24),
            weather_code: Array(5).fill(2), precipitation_probability_max: Array(5).fill(40),
          },
        });
      }
      if (url.hostname === "www.jma.go.jp" && url.pathname.endsWith("/130000.json")) return json([{
        reportDatetime: "2026-12-13T11:00:00+09:00",
        timeSeries: [{ areas: [{ area: { name: "東京地方", code: "130010" }, weathers: ["晴れ時々くもり"] }] }],
      }]);
      throw new Error("Unexpected weather upstream request");
    });
    const env: Partial<Env> = {
      MARKET_MODE: "live", WEATHER_DEVICE_ID: owner.id,
      VISTINK_LOCATION_ORIGIN: "https://vistink.example", VISTINK_LOCATION_READ_TOKEN: "test-location-read-token",
    };

    const unauthorized = await serve(new Request("https://miruba.test/v1/weather"), { DB, ...env }, createExecutionContext());
    expect(unauthorized.status).toBe(401);

    const isolated = await get("/v1/weather", other.token, env);
    expect(isolated.status).toBe(200);
    expect(await isolated.json()).toMatchObject({ version: 1, status: "unavailable", location: null, current: null });
    expect(upstream).not.toHaveBeenCalled();

    const response = await get("/v1/weather", owner.token, env);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store, no-transform");
    const weather = await response.json() as {
      hourly: { time: string }[];
      daily: unknown[];
      [key: string]: any;
    };
    expect(weather).toMatchObject({
      version: 1, status: "ok",
      location: { label: "東京都 千代田区", observed_at: "2026-12-13T02:58:00Z" },
      current: { temperature_c: 21, weather_code: 2, humidity_pct: 55 },
      jma: { area: "東京地方", issued_at: "2026-12-13T02:00:00Z", forecast: "晴れ時々くもり" },
    });
    expect(weather.hourly).toHaveLength(8);
    expect(weather.hourly[0].time).toBe("2026-12-13T12:00");
    expect(weather.daily).toHaveLength(5);
    expect(JSON.stringify(weather)).not.toContain("35.6895");
    expect(JSON.stringify(weather)).not.toContain("139.6917");
    expect(JSON.stringify(weather)).not.toContain("Bearer");

    await new Promise((resolve) => setTimeout(resolve, 1100));
    const cached = await get("/v1/weather", owner.token, env);
    expect(cached.status).toBe(200);
    expect(await cached.json()).toEqual(weather);
    expect(upstream).toHaveBeenCalledTimes(5);
  });

  it("returns the replay fixture without requesting Vistink or weather providers", async () => {
    const { token } = await device();
    const upstream = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected upstream request"));
    const response = await get("/v1/weather", token, { MARKET_MODE: "replay" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 1, status: "ok", hourly: expect.any(Array), daily: expect.any(Array) });
    expect(upstream).not.toHaveBeenCalled();
  });
});
