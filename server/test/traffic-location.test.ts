import { describe, expect, it, vi } from "vitest";
import { getTrafficLocation, nearbyRoadNumbers, nearbyRoutes, nearbyTrafficArea } from "../src/traffic-location.ts";
import type { TrafficRouteConfig } from "../src/traffic-types.ts";
import type { Env } from "../src/env.ts";

const nowS = Date.parse("2026-12-18T03:00:00Z") / 1000;
const env = {
  VISTINK_LOCATION_ORIGIN: "https://location.example",
  VISTINK_LOCATION_READ_TOKEN: "test-token",
} as Env;

function locationResponse(latitude = 35.68, longitude = 139.76, observedAt = new Date(nowS * 1000).toISOString()) {
  return new Response(JSON.stringify({ latitude, longitude, label: "sample", observedAt }), {
    headers: { "Content-Type": "application/json" },
  });
}

function route(id: string, longitude: number, verified = true): TrafficRouteConfig {
  return { id, road_number: "E1", name: "東名高速", direction: "下り", from: "東京", to: "厚木", verified,
    source: "operator checked", verification: { checked_at: "2026-12-18T00:00:00Z",
      road_number_confirmed: true, direction_confirmed: true },
    corridor: [[longitude - 0.1, 35.68], [longitude + 0.1, 35.68]],
    origin: [longitude - 0.1, 35.68], destination: [longitude + 0.1, 35.68], waypoints: [] };
}

describe("Vistink traffic location", () => {
  it("reads the latest saved Japan location with bearer auth and rejects out-of-bounds readings", async () => {
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
      return locationResponse();
    });
    const result = await getTrafficLocation(env, nowS, fetchImpl as typeof fetch);
    expect(result?.latitude).toBe(35.68);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe("https://location.example/v1/location");

    const saved = await getTrafficLocation(env, nowS, vi.fn(async () =>
      locationResponse(35.68, 139.76, new Date((nowS - 1801) * 1000).toISOString())) as typeof fetch);
    expect(saved).not.toBeNull();
    const older = await getTrafficLocation(env, nowS, vi.fn(async () =>
      locationResponse(35.68, 139.76, new Date((nowS - 7 * 86400) * 1000).toISOString())) as typeof fetch);
    expect(older).not.toBeNull();
    const outside = await getTrafficLocation(env, nowS, vi.fn(async () => locationResponse(48, 2)) as typeof fetch);
    expect(outside).toBeNull();
  });

  it("allows at most five minutes of clock skew and honors the configured maximum age", async () => {
    const slightFuture = await getTrafficLocation(env, nowS, vi.fn(async () =>
      locationResponse(35.68, 139.76, new Date((nowS + 300) * 1000).toISOString())) as typeof fetch);
    expect(slightFuture).not.toBeNull();
    const tooFarFuture = await getTrafficLocation(env, nowS, vi.fn(async () =>
      locationResponse(35.68, 139.76, new Date((nowS + 301) * 1000).toISOString())) as typeof fetch);
    expect(tooFarFuture).toBeNull();
    const shortMaxAge = await getTrafficLocation({ ...env, TRAFFIC_LOCATION_MAX_AGE_S: "60" } as Env, nowS,
      vi.fn(async () => locationResponse(35.68, 139.76, new Date((nowS - 61) * 1000).toISOString())) as typeof fetch);
    expect(shortMaxAge).toBeNull();
  });

  it("creates a coarse, bounded incidents area with a non-coordinate stable id", () => {
    const area = nearbyTrafficArea({ latitude: 35.68, longitude: 139.76, observedAt: "2026-12-18T03:00:00Z" });
    expect(area).toMatchObject({ id: "nearby", verified: true, source: "Vistink" });
    expect(area?.bbox?.[0]).toBeLessThan(139.76);
    expect(area?.bbox?.[2]).toBeGreaterThan(139.76);
    expect(area?.bbox?.[1]).toBeLessThan(35.68);
    expect(area?.bbox?.[3]).toBeGreaterThan(35.68);
    expect(nearbyTrafficArea({ latitude: 35.68, longitude: 139.76, observedAt: "2026-12-18T03:00:00Z" }, 101)).toBeNull();
    expect(nearbyTrafficArea({ latitude: 48, longitude: 2, observedAt: "2026-12-18T03:00:00Z" })).toBeNull();
  });

  it("ranks only verified routes by corridor distance with deterministic ties and a six-route cap", () => {
    const routes = [route("far", 141), route("near-b", 139.76), route("near-a", 139.76), route("unverified", 139.76, false),
      ...Array.from({ length: 7 }, (_, i) => route(`extra-${i}`, 139.76))];
    const result = nearbyRoutes({ latitude: 35.68, longitude: 139.76 }, routes, 50);
    expect(result).toHaveLength(6);
    expect(result.map(item => item.id)).toEqual(["extra-0", "extra-1", "extra-2", "extra-3", "extra-4", "extra-5"]);
    expect(nearbyRoutes({ latitude: 35.68, longitude: 139.76 }, [route("far", 141)], 50)).toEqual([]);
  });

  it("exports the MLIT numbered expressway allowlist", () => {
    expect(nearbyRoadNumbers).toContain("E1A");
    expect(nearbyRoadNumbers).toContain("E98");
    expect(nearbyRoadNumbers).toContain("C3");
    expect(nearbyRoadNumbers).not.toContain("E22");
    expect(nearbyRoadNumbers).not.toContain("E33");
    expect(nearbyRoadNumbers).not.toContain("E79");
    expect(nearbyRoadNumbers).toContain("C1");
  });
});
