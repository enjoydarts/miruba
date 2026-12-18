import { describe, expect, it, vi } from "vitest";
import {
  displayExpiry, fetchIncidents, fetchRoute, normalizeIncidents, normalizeNearbyIncidents, normalizeRoute,
  type TrafficSettings,
} from "../src/traffic-provider.ts";
import type { TrafficAreaConfig, TrafficRouteConfig } from "../src/traffic-types.ts";

const nowS = 1_797_580_800;
const settings: TrafficSettings = { apiKey: "synthetic-key", maxAgeS: 900, attribution: "TomTom" };
const cacheHeaders = { "Cache-Control": "public, max-age=900", Date: new Date(nowS * 1000).toUTCString() };
const route: TrafficRouteConfig = {
  id: "e1-test", road_number: "E1", name: "東名高速", direction: "下り", from: "東京IC", to: "御殿場IC",
  verified: true, source: "synthetic operator survey",
  verification: { checked_at: "2026-12-18T00:00:00Z", road_number_confirmed: true, direction_confirmed: true },
  origin: [139.6, 35.5], destination: [138.9, 35.3],
  corridor: [[139.6, 35.5], [139.25, 35.4], [138.9, 35.3]], waypoints: [],
};
const area: TrafficAreaConfig = {
  id: "kanto-test", name: "関東テスト", verified: true, source: "synthetic survey",
  verification: { checked_at: "2026-12-18T00:00:00Z" }, bbox: [139, 35, 140, 36],
};

function routeResponse(options: { motorway?: unknown; sections?: boolean; path?: [number, number][] } = {}) {
  const path = options.path ?? route.corridor;
  return { routes: [{
    summary: { lengthInMeters: 100_000, travelDurationInSeconds: 7_200,
      trafficDelayDurationInSeconds: 0, trafficLengthInMeters: 0 },
    legs: [{ path: { type: "LineString", coordinates: path } }],
    sections: options.sections === false ? { traffic: [] } :
      { motorway: options.motorway ?? [{ startPathIndex: 0, endPathIndex: path.length - 1 }], traffic: [] },
  }] };
}

function incident(id: string, iconCategory: string, roadNumbers: unknown, extra: Record<string, unknown> = {}) {
  return { type: "Feature", properties: {
    id, iconCategory, roadNumbers, timeValidity: "present", lengthInMeters: 1234,
    delayInSeconds: 0, from: "東京IC", to: "御殿場IC", lastReportTime: "2026-12-18T01:00:00Z",
    ...extra,
  } };
}

function mockResponse(body: unknown, headers: Record<string, string> = cacheHeaders, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

describe("traffic provider route normalization", () => {
  it("accepts fully matching motorway geometry and preserves real zero values", () => {
    const result = normalizeRoute(routeResponse(), route, nowS)!;
    expect(result.route_match).toBe("matched");
    expect(result.status).toBe("ok");
    expect(result.duration_s).toBe(7200);
    expect(result.delay_s).toBe(0);
    expect(result.affected_length_m).toBe(0);
  });

  it("marks mismatched geometry and missing motorway evidence without exposing values", () => {
    const reroute = normalizeRoute(routeResponse({ path: [[139.6, 35.5], [139.2, 35.7], [138.9, 35.3]] }), route, nowS)!;
    expect(reroute.status).toBe("route_changed");
    expect(reroute.duration_s).toBeNull();
    const noMotorway = normalizeRoute(routeResponse({ sections: false }), route, nowS)!;
    expect(noMotorway.status).toBe("unavailable");
    expect(noMotorway.duration_s).toBeNull();
  });

  it("returns no route values when provider JSON is malformed", () => {
    expect(normalizeRoute({ routes: [{ summary: { travelDurationInSeconds: -1 } }] }, route, nowS)).toBeNull();
  });

  it("sends versioned routing request with cache bypass and maps failures", async () => {
    const goodFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      mockResponse(routeResponse(), { ...cacheHeaders, "Cache-Control": "public, max-age=900" }));
    const response = await fetchRoute(route, settings, nowS, goodFetch as typeof fetch);
    expect(response.kind).toBe("ok");
    expect(goodFetch).toHaveBeenCalledOnce();
    const [url, init] = goodFetch.mock.calls[0]!;
    expect(String(url)).toContain("maps/orbis/routing/routes/calculate");
    expect((init?.headers as Record<string, string>)["TomTom-Api-Version"]).toBe("3");
    expect((init?.headers as Record<string, string>)["TomTom-Api-Key"]).toBe("synthetic-key");
    expect((init?.headers as Record<string, string>).Attributes).toContain("sections(motorway,traffic)");
    expect(init?.cache).toBe("no-store");
    expect(init?.redirect).toBe("manual");

    const limited = await fetchRoute(route, settings, nowS,
      vi.fn(async () => mockResponse({}, {}, 429,)) as typeof fetch);
    expect(limited).toMatchObject({ kind: "limited", retryAfter: 1800 });
    vi.useFakeTimers();
    try {
      const timeoutFetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }));
      const pending = fetchRoute(route, settings, nowS, timeoutFetch as typeof fetch);
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await pending).kind).toBe("error");
      expect(timeoutFetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed before HTTP when route lacks operator verification", async () => {
    const fetchImpl = vi.fn();
    const result = await fetchRoute({ ...route, verified: false }, settings, nowS, fetchImpl as typeof fetch);
    expect(result.kind).toBe("unavailable");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("traffic incident normalization", () => {
  it("aggregates all roads from the full result before the 20 item display cap", () => {
    const highways = Array.from({ length: 24 }, (_, i) => `E${i + 1}`);
    const events = highways.map((road, i) => incident(`event-${i}`, i === 0 ? "roadClosed" : "jam",
      [road, ...(i === 0 ? ["E2"] : [])], { delayInSeconds: i * 10, lengthInMeters: 100 + i }));
    const data = normalizeNearbyIncidents({ incidents: events }, highways, nowS)!;
    expect(data.items).toHaveLength(20);
    expect(data.truncated).toBe(true);
    expect(data.roads).toHaveLength(20);
    expect(data.roadsTruncated).toBe(true);
    expect(data.roads.find(road => road.road_number === "E2")).toMatchObject({ total: 2, congestion: 1, road_closed: 1 });
    expect(data.restrictionCount).toBe(1);
    expect(data.roads.find(road => road.road_number === "E24")).toMatchObject({ total: 1, max_delay_s: 230, max_affected_m: 123 });
    const e2 = data.roads.find(road => road.road_number === "E2")!;
    const e2Bit = data.displayItems.findIndex((_, index) => e2.item_mask & (1 << index));
    expect(data.displayItems[e2Bit]?.id).toBe("event-0");
    expect(data.displayItems[e2Bit]?.road_number).toBe("E1");
    for (const road of data.roads) expect(road.item_mask).toBeLessThanOrEqual(2 ** data.displayItems.length - 1);
    expect(data.fullItems).toHaveLength(24);
    expect(data.fullRoads).toHaveLength(24);
    expect(data.fullItems[0]?.road_indices).toHaveLength(2);
    expect(data.fullRoads[0]).not.toHaveProperty("item_mask");
  });

  it("returns no inferred road rows for an empty provider result", () => {
    expect(normalizeNearbyIncidents({ incidents: [] }, ["E1"], nowS)).toMatchObject({ roads: [], roadsTruncated: false, restrictionCount: 0 });
  });

  it("deduplicates ids, filters future incidents, marks unknown categories, and matches motorways", () => {
    const data = normalizeIncidents({ incidents: [
      incident("a", "accident", ["E1"]),
      incident("a", "accident", ["E1"]),
      incident("missing-road", "jam", []),
      incident("future", "jam", ["E1"], { startTime: "2027-01-01T00:00:00Z" }),
      incident("unknown", "newCategory", ["E1"]),
    ] }, ["E1"], nowS)!;
    expect(data.counts).toMatchObject({ all: 3, matched: 2, accident: 1, congestion: 0 });
    expect(data.items.map(item => item.id)).toEqual(["a", "unknown"]);
    expect(data.items[1]?.category).toBe("unknown");
    expect(data.items[0]?.delay_s).toBe(0);
  });

  it("represents road closure delay as null rather than zero", () => {
    const data = normalizeIncidents({ incidents: [incident("closed", "roadClosed", ["E1"], { delayInSeconds: 0 })] }, ["E1"], nowS)!;
    expect(data.items[0]).toMatchObject({ category: "road_closed", delay_s: null });
  });

  it("accepts large incident areas, while ignoring unmatched incidents without road numbers", async () => {
    const items = Array.from({ length: 700 }, (_, index) => incident(`event-${index}`, "jam", null,
      { description: "あ".repeat(950) }));
    const body = JSON.stringify({ incidents: items });
    expect(new TextEncoder().encode(body).byteLength).toBeGreaterThan(256 * 1024);
    const response = await fetchIncidents(area, ["E1"], settings, nowS,
      vi.fn(async () => mockResponse({ incidents: [incident("missing", "jam", null)] } ,
        { ...cacheHeaders, "Cache-Control": "public, max-age=60" })) as typeof fetch);
    expect(response).toMatchObject({ kind: "ok", data: { counts: { all: 1, matched: 0 }, items: [] } });

    const largeResponse = await fetchIncidents(area, ["E1"], settings, nowS,
      vi.fn(async () => mockResponse(JSON.parse(body), { ...cacheHeaders, "Cache-Control": "public, max-age=60" })) as typeof fetch);
    expect(largeResponse).toMatchObject({ kind: "ok", data: { counts: { all: 700, matched: 0 } } });
  });

  it("queries incidents with bounded attributes and returns unavailable without verified area", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      mockResponse({ incidents: [incident("i", "jam", ["E1"])] }));
    const response = await fetchIncidents(area, ["E1"], settings, nowS, fetchImpl as typeof fetch);
    expect(response.kind).toBe("ok");
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toContain("apiVersion=2");
    expect(String(url)).toContain("timeValidity=present");
    expect((init?.headers as Record<string, string>).Attributes).toContain("lastReportTime");
    expect(init?.cache).toBe("no-store");
    const disabled = await fetchIncidents({ ...area, verified: false }, ["E1"], settings, nowS, fetchImpl as typeof fetch);
    expect(disabled.kind).toBe("unavailable");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe("traffic display cache permission", () => {
  it("requires explicit cache-control permission and honors no-store/no-cache and age", () => {
    const headers = new Headers({ "Cache-Control": "public, max-age=900", Age: "120" });
    expect(displayExpiry(headers, nowS, 600)).toBe(nowS + 600);
    expect(displayExpiry(new Headers({ "Cache-Control": "public, max-age=900" }), nowS, 600)).toBe(nowS + 600);
    expect(displayExpiry(new Headers(), nowS, 600)).toBeNull();
    expect(displayExpiry(new Headers({ "Cache-Control": "no-store, max-age=900" }), nowS, 600)).toBeNull();
    expect(displayExpiry(new Headers({ "Cache-Control": "no-cache, max-age=900" }), nowS, 600)).toBeNull();
  });

  it("allows the explicitly configured last display lifetime for a direct no-cache response", () => {
    expect(displayExpiry(new Headers({ "Cache-Control": "no-cache, max-age=60" }), nowS, 1800, true))
      .toBe(nowS + 1800);
    expect(displayExpiry(new Headers({ "Cache-Control": "no-cache, no-transform" }), nowS, 1800, true))
      .toBe(nowS + 1800);
    expect(displayExpiry(new Headers({ "Cache-Control": "public, max-age=60" }), nowS, 1800, true))
      .toBe(nowS + 1800);
    expect(displayExpiry(new Headers({ "Cache-Control": "no-store, max-age=60" }), nowS, 1800, true)).toBeNull();
    expect(displayExpiry(new Headers({ "Cache-Control": "max-age=60", Age: "60" }), nowS, 1800, true)).toBeNull();
    expect(displayExpiry(new Headers({ "Cache-Control": "no-cache, max-age=60" }), nowS, 1800)).toBeNull();
  });
});
