import { env as runtime } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import { serve } from "../src/api.ts";
import { reserveTrafficRequest, setTrafficCooldown, trafficBudgetStatus } from "../src/traffic-budget.ts";
import { getTraffic, getIncidents, getNearbyTraffic, getTrafficProfiles, trafficConfigStatus } from "../src/traffic.ts";
import type { TrafficConfig } from "../src/traffic-config.ts";

const DB = (runtime as unknown as Env).DB;
const nowS = Date.parse("2026-12-31T23:59:59Z") / 1000;
const route = {
  id: "synthetic-e1", road_number: "E1", name: "Sample road", direction: "下り", from: "A", to: "B",
  verified: true, source: "Synthetic fixture", verification: { checked_at: "2026-12-18T00:00:00Z",
    road_number_confirmed: true, direction_confirmed: true },
  origin: [139.6, 35.5] as [number, number], destination: [139.5, 35.4] as [number, number],
  corridor: [[139.6, 35.5], [139.5, 35.4]] as Array<[number, number]>, waypoints: [],
};
const config: TrafficConfig = { default_profile_id: "test", profiles: [{
  id: "test", name: "Synthetic", routes: [route],
  area: { id: "area", name: "Sample area", verified: true, source: "Synthetic",
    verification: { checked_at: "2026-12-18T00:00:00Z" }, bbox: [139, 35, 139.4, 35.4] },
}] };
const live: Env = { DB, MARKET_MODE: "live", TRAFFIC_ENABLED: "true", TRAFFIC_DEVICE_ID: "device",
  TRAFFIC_LOCATION_MODE: "fixed",
  TRAFFIC_LICENSE_CONFIRMED: "true", TRAFFIC_ATTRIBUTION: "Synthetic", TOMTOM_API_KEY: "synthetic",
  TRAFFIC_PROFILE: "test", TRAFFIC_DISPLAY_MAX_AGE_S: "900", TRAFFIC_ROUTING_MONTHLY_LIMIT: "10",
  TRAFFIC_INCIDENT_MONTHLY_LIMIT: "10", TRAFFIC_INCIDENTS_ENABLED: "true" };
const routeBody = { routes: [{
  summary: { lengthInMeters: 14000, travelDurationInSeconds: 800, trafficDelayDurationInSeconds: 0, trafficLengthInMeters: 0 },
  legs: [{ path: { type: "LineString", coordinates: route.corridor } }],
  sections: { motorway: [{ startPathIndex: 0, endPathIndex: 1 }], traffic: [] },
}] };
const httpResponse = (data: unknown, status = 200, headers: Record<string, string> = { "Cache-Control": "max-age=900" }) =>
  new Response(JSON.stringify(data), { status, headers });

beforeEach(async () => {
  await DB.batch(["traffic_dispatch", "traffic_budget_day", "traffic_budget_monthly", "traffic_global_qps", "traffic_cooldown"]
    .map(table => DB.prepare(`DELETE FROM ${table}`)));
});

describe("traffic atomic budget", () => {
  it("allows one call among concurrent attempts for the last allowance and keeps API budgets independent", async () => {
    const reserved = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      reserveTrafficRequest(DB, "routing", `route-${i}`, nowS, 1, 900)));
    expect(reserved.filter(item => item.kind === "reserved")).toHaveLength(1);
    const accepted = reserved.find(item => item.kind === "reserved")!;
    console.log({ event: "local_traffic_reservation_metrics", rows_read: accepted.rowsRead,
      rows_written: accepted.rowsWritten, duration_ms: accepted.durationMs });
    expect((await reserveTrafficRequest(DB, "incidents", "area", nowS, 1, 1800)).kind).toBe("reserved");
    const status = await trafficBudgetStatus(DB, nowS, 1, 1);
    expect(status.apis.routing).toMatchObject({ used: 1, monthly: 1, percent: 100 });
    expect(status.apis.incidents.used).toBe(1);
  });

  it("prevents boundary retries and does not restore allowance at UTC month change", async () => {
    expect((await reserveTrafficRequest(DB, "routing", "a", nowS, 2, 900)).kind).toBe("reserved");
    expect(await reserveTrafficRequest(DB, "routing", "a", nowS + 2, 2, 900))
      .toMatchObject({ kind: "duplicate", nextS: nowS + 900 });
    expect((await reserveTrafficRequest(DB, "routing", "b", nowS + 2, 2, 900)).kind).toBe("reserved");
    expect((await reserveTrafficRequest(DB, "routing", "c", nowS + 4, 2, 900)).kind).toBe("limited");
    const status = await trafficBudgetStatus(DB, nowS + 4, 2);
    expect(status.apis.routing).toMatchObject({ used: 2, monthly: 1 });
  });

  it("serializes global provider QPS and honors cooldown across targets", async () => {
    expect((await reserveTrafficRequest(DB, "routing", "a", nowS, 10, 900)).kind).toBe("reserved");
    expect((await reserveTrafficRequest(DB, "routing", "b", nowS + 1, 10, 900)).kind).toBe("qps");
    await setTrafficCooldown(DB, "routing", nowS + 120);
    expect(await reserveTrafficRequest(DB, "routing", "b", nowS + 2, 10, 900))
      .toMatchObject({ kind: "cooldown", nextS: nowS + 120 });
    await setTrafficCooldown(DB, "routing", nowS, true);
    await setTrafficCooldown(DB, "routing", nowS + 130);
    expect(await reserveTrafficRequest(DB, "routing", "b", nowS + 500, 10, 900))
      .toMatchObject({ kind: "cooldown", nextS: null });
  });

  it("uses indexed range or primary-key queries for budget reservations", async () => {
    const plan = await DB.prepare("EXPLAIN QUERY PLAN SELECT SUM(reserved) FROM traffic_budget_day WHERE api=? AND day_s BETWEEN ? AND ?")
      .bind("routing", nowS - 31 * 86400, nowS).all<{ detail: string }>();
    expect(plan.results.map(row => row.detail).join(" ")).toMatch(/SEARCH .*traffic_budget_day/);
    const target = await DB.prepare("EXPLAIN QUERY PLAN SELECT reserved_s FROM traffic_dispatch WHERE api=? AND target_id=? ORDER BY reserved_s DESC LIMIT 1")
      .bind("routing", "synthetic").all<{ detail: string }>();
    expect(target.results.map(row => row.detail).join(" ")).toMatch(/SEARCH .*traffic_dispatch/);
  });
});

describe("traffic service with synthetic providers", () => {
  it("reserves before sending, provides licensed expiry, and denies immediate duplicate fetch", async () => {
    const fake = vi.fn(async () => httpResponse(routeBody));
    const deps = { config, fetchImpl: fake as typeof fetch };
    const result = await getTraffic(live, "device", nowS, "test", deps);
    expect(result.body).toMatchObject({ status: "ok", routes: [{ status: "ok", delay_s: 0, affected_length_m: 0 }],
      display_until: new Date((nowS + 900) * 1000).toISOString().replace(".000Z", "Z") });
    expect(fake).toHaveBeenCalledOnce();
    expect((await getTraffic(live, "device", nowS + 1, "test", deps)).status).toBe(429);
    expect(fake).toHaveBeenCalledOnce();
    const incidentFetch = vi.fn(async () => httpResponse({ incidents: [] }));
    const incident = await getIncidents(live, "device", nowS, "test", { config, fetchImpl: incidentFetch as typeof fetch });
    expect(incident.body).toMatchObject({ status: "ok", counts: { all: 0, matched: 0 }, items: [] });
    expect(Object.keys(incident.body).sort()).toEqual(["area_id", "area_name", "attribution", "counts", "display_until",
      "fetched_at", "items", "mode", "next_fetch_at", "profile_id", "source", "status", "truncated", "version"].sort());
    expect(incidentFetch).toHaveBeenCalledOnce();
  });

  it("consumes failed and cache-prohibited sends, stops a provider after authentication failure", async () => {
    const fake = vi.fn(async () => httpResponse(routeBody, 200, { "Cache-Control": "no-store" }));
    expect((await getTraffic(live, "device", nowS, "test", { config, fetchImpl: fake as typeof fetch })).body)
      .toMatchObject({ status: "unavailable", display_until: null, routes: [{ duration_s: null }] });
    expect((await trafficBudgetStatus(DB, nowS, 10)).apis.routing.used).toBe(1);
    const bad = vi.fn(async () => httpResponse({}, 401));
    const deps = { config, fetchImpl: bad as typeof fetch };
    expect((await getTraffic(live, "device", nowS + 900, "test", deps)).body).toMatchObject({ status: "disabled" });
    expect((await getTraffic(live, "device", nowS + 1800, "test", deps)).body).toMatchObject({ status: "disabled" });
    expect(bad).toHaveBeenCalledOnce();
  });

  it("fails closed for wrong device, unverified config, missing key, and unknown profile", async () => {
    const fake = vi.fn();
    const deps = { config, fetchImpl: fake as typeof fetch };
    expect((await getTraffic(live, "other", nowS, "test", deps)).status).toBe(403);
    expect((await getTraffic(live, "device", nowS, "unknown", deps)).status).toBe(404);
    expect((await getTraffic({ ...live, TOMTOM_API_KEY: undefined }, "device", nowS, "test", deps)).body)
      .toMatchObject({ status: "disabled" });
    const unverified = structuredClone(config);
    unverified.profiles[0].routes = [{ ...route, verified: false, source: null, verification: null,
      corridor: [], origin: null, destination: null }];
    expect((await getTraffic(live, "device", nowS, "test", { config: unverified, fetchImpl: fake as typeof fetch })).body)
      .toMatchObject({ status: "disabled" });
    expect(fake).not.toHaveBeenCalled();
    expect(trafficConfigStatus({ MARKET_MODE: "live", TRAFFIC_ENABLED: "false" }).valid).toBe(true);
  });

  it("authorizes multiple live devices under the same approved traffic policy without a second provider call", async () => {
    const multiDevice: Env = { ...live, TRAFFIC_DEVICE_IDS: " d1001, backup " };

    // Zero incident allowance keeps the authorization check synthetic while the
    // verified route makes the shared live traffic policy valid.
    const noIncidentAllowance: Env = { ...multiDevice, TRAFFIC_INCIDENT_MONTHLY_LIMIT: "0" };
    const provider = vi.fn();
    const d1001 = await getIncidents(noIncidentAllowance, "d1001", nowS, "test", {
      config, fetchImpl: provider as typeof fetch,
    });
    expect(d1001.status).toBe(200);
    expect(d1001.body).toMatchObject({ status: "disabled" });
    expect((await getIncidents(noIncidentAllowance, "other", nowS, "test", {
      config, fetchImpl: provider as typeof fetch,
    })).status).toBe(403);
    expect(provider).not.toHaveBeenCalled();
  });

  it("shares the authorized-area incident interval and monthly allowance across authorized devices", async () => {
    const multiDevice: Env = { ...live, TRAFFIC_DEVICE_IDS: " d1001, backup " };
    const provider = vi.fn(async () => httpResponse({ incidents: [] }));
    const deps = { config, fetchImpl: provider as typeof fetch };
    expect((await getIncidents(multiDevice, "d1001", nowS, "test", deps)).body)
      .toMatchObject({ status: "ok" });
    expect((await getIncidents(multiDevice, "device", nowS, "test", deps)).status).toBe(429);
    expect((await getIncidents(multiDevice, "other", nowS, "test", deps)).status).toBe(403);
    expect(provider).toHaveBeenCalledOnce();
    expect((await trafficBudgetStatus(DB, nowS, 10, 10)).apis.incidents).toMatchObject({ used: 1, monthly: 1 });
  });

  it("replays independent scene fixtures without using a real provider or traffic reservations", async () => {
    const fake = vi.fn();
    const deps = { fetchImpl: fake as typeof fetch };
    const replay = { DB, MARKET_MODE: "replay", TRAFFIC_REPLAY: "clear" };
    const routes = await getTraffic(replay, "device", nowS, undefined, deps);
    expect(routes.body).toMatchObject({ mode: "replay", status: "ok", routes: expect.arrayContaining([expect.objectContaining({ delay_s: 0 })]) });
    const incidents = await getIncidents(replay, "device", nowS, undefined, deps);
    expect(incidents.body).toMatchObject({ counts: { all: 0, matched: 0 }, items: [] });
    expect((await getTrafficProfiles(replay, "device")).body).toMatchObject({ default_profile_id: "nearby" });
    expect(fake).not.toHaveBeenCalled();
    expect((await trafficBudgetStatus(DB, nowS, 10, 10)).apis.routing.used).toBe(0);
  });

  it("keeps the last incident display for the operator-authorized lifetime", async () => {
    const enabled: Env = { ...live, TRAFFIC_KEEP_LAST_DISPLAY: "true", TRAFFIC_DISPLAY_MAX_AGE_S: "1800" };
    const fetcher = vi.fn(async () => httpResponse({ incidents: [] }, 200, { "Cache-Control": "max-age=60" }));
    const result = await getIncidents(enabled, "device", nowS, "test", { config, fetchImpl: fetcher as typeof fetch });
    expect(result.body).toMatchObject({ status: "ok", display_until: new Date((nowS + 1800) * 1000).toISOString().replace(".000Z", "Z") });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("uses the saved Vistink location for a single nearby incident area without requiring verified routes", async () => {
    const nearby: Env = { ...live, TRAFFIC_PROFILE: "kanto", TRAFFIC_LOCATION_MODE: "nearby",
      TRAFFIC_ROUTING_MONTHLY_LIMIT: "0", VISTINK_LOCATION_ORIGIN: "https://vistink.test",
      VISTINK_LOCATION_READ_TOKEN: "synthetic-location-token" };
    let current = nowS;
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname === "vistink.test") return httpResponse({ latitude: 35.621234,
        longitude: 139.681234, label: null, observedAt: new Date((current - 7 * 86400) * 1000).toISOString() });
      expect(url.hostname).toBe("api.tomtom.com");
      expect(url.pathname).toBe("/maps/orbis/traffic/incidents/details");
      const bbox = url.searchParams.get("bbox")!.split(",").map(Number);
      expect((bbox[0]! + bbox[2]!) / 2).toBeCloseTo(139.7, 5);
      expect((bbox[1]! + bbox[3]!) / 2).toBeCloseTo(35.6, 5);
      return httpResponse({ incidents: [{ properties: { id: "sample-nearby", iconCategory: "jam",
        timeValidity: "present", roadNumbers: ["E20"], lengthInMeters: 1000, delayInSeconds: 60 } }] }, 200,
        { "Cache-Control": "max-age=60" });
    });
    const deps = { fetchImpl: fetcher as typeof fetch };
    const result = await getIncidents(nearby, "device", nowS, undefined, deps);
    expect(result.body).toMatchObject({ profile_id: "nearby", status: "ok", area_id: "nearby",
      display_until: new Date((nowS + 60) * 1000).toISOString().replace(".000Z", "Z"),
      counts: { all: 1, matched: 1, congestion: 1 }, items: [{ road_number: "E20" }] });
    // A moved location or profile selection cannot create an extra allowance or slot.
    current += 10;
    expect((await getIncidents(nearby, "device", current, "nearby", deps)).status).toBe(429);
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith("https://api.tomtom.com")).length).toBe(1);
    expect((await DB.prepare("SELECT target_id FROM traffic_dispatch WHERE api='incidents'").all()).results)
      .toEqual([{ target_id: "authorized-area" }]);
  });

  it("serves the query-free nearby dashboard through one location read and one shared incidents request", async () => {
    const nearby: Env = { ...live, TRAFFIC_LOCATION_MODE: "fixed", TRAFFIC_ROUTING_MONTHLY_LIMIT: "0",
      TRAFFIC_KEEP_LAST_DISPLAY: "true",
      VISTINK_LOCATION_ORIGIN: "https://vistink.test", VISTINK_LOCATION_READ_TOKEN: "synthetic" };
    const fetcher = vi.fn(async (input: string | URL | Request) => String(input).startsWith("https://vistink.test") ?
      httpResponse({ latitude: 35.6, longitude: 139.7, label: null, observedAt: new Date(nowS * 1000).toISOString() }) :
      httpResponse({ incidents: [{ properties: { id: "road-event", iconCategory: "jam", timeValidity: "present",
        roadNumbers: ["E20", "E1"], lengthInMeters: 1000, delayInSeconds: 80 } }] }));
    const result = await getNearbyTraffic(nearby, "device", nowS, { config, fetchImpl: fetcher as typeof fetch });
    expect(result.body).toMatchObject({ profile_id: "nearby", status: "ok", roads: [
      { road_number: "E1", total: 1 }, { road_number: "E20", total: 1 }], restriction_count: 0, display_until: null });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((await DB.prepare("SELECT target_id FROM traffic_dispatch WHERE api='incidents'").all()).results)
      .toEqual([{ target_id: "authorized-area" }]);
  });

  it("does not call TomTom for a location past an explicitly configured maximum age", async () => {
    const nearby: Env = { ...live, TRAFFIC_PROFILE: "kanto", TRAFFIC_LOCATION_MODE: "nearby",
      TRAFFIC_ROUTING_MONTHLY_LIMIT: "0", VISTINK_LOCATION_ORIGIN: "https://vistink.test",
      VISTINK_LOCATION_READ_TOKEN: "synthetic-token", TRAFFIC_LOCATION_MAX_AGE_S: "86400" };
    const fetcher = vi.fn(async () => httpResponse({ latitude: 35.6, longitude: 139.7, label: null,
      observedAt: new Date((nowS - 86401) * 1000).toISOString() }));
    const result = await getIncidents(nearby, "device", nowS, undefined, { fetchImpl: fetcher as typeof fetch });
    expect(result.body).toMatchObject({ status: "unavailable", counts: null });
    expect(fetcher).toHaveBeenCalledOnce();
    expect((await trafficBudgetStatus(DB, nowS)).apis.incidents.used).toBe(0);
  });

  it("chooses a verified configured corridor close to Vistink, preserving direction and the shared route ID", async () => {
    const nearby: Env = { ...live, TRAFFIC_LOCATION_MODE: "nearby", VISTINK_LOCATION_ORIGIN: "https://vistink.test",
      VISTINK_LOCATION_READ_TOKEN: "synthetic-token" };
    const fetcher = vi.fn(async (input: string | URL | Request) => String(input).startsWith("https://vistink.test") ?
      httpResponse({ latitude: 35.5, longitude: 139.6, label: null, observedAt: new Date(nowS * 1000).toISOString() }) : httpResponse(routeBody));
    const result = await getTraffic(nearby, "device", nowS, "nearby", { config, fetchImpl: fetcher as typeof fetch });
    expect(result.body).toMatchObject({ profile_id: "nearby", status: "ok", routes: [{ id: route.id, direction: "下り" }] });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((await DB.prepare("SELECT target_id FROM traffic_dispatch WHERE api='routing'").all()).results)
      .toEqual([{ target_id: route.id }]);
  });

  it("shows the verified routes within an explicitly selected profile containing unverified candidates", async () => {
    const mixed = structuredClone(config);
    mixed.profiles[0].routes.push({ ...route, id: "unverified-example", verified: false,
      source: null, verification: null, corridor: [], origin: null, destination: null });
    const fetcher = vi.fn(async () => httpResponse(routeBody));
    const result = await getTraffic(live, "device", nowS, "test", { config: mixed, fetchImpl: fetcher as typeof fetch });
    expect(result.body).toMatchObject({ status: "ok", routes: [{ id: route.id }] });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("traffic device HTTP contract", () => {
  it("validates route methods and profile query, requires device authorization, and returns no-store synthetic data", async () => {
    const upstream = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected traffic provider"));
    const token = "A".repeat(42) + "Q";
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    const id = crypto.randomUUID();
    await DB.prepare("INSERT INTO devices(device_id,label,token_sha256,issued_s) VALUES(?,?,?,?)")
      .bind(id, "synthetic traffic", hash, 0).run();
    let now = nowS * 1000;
    const time = vi.spyOn(Date, "now").mockImplementation(() => now);
    async function call(path: string, auth = true, method = "GET") {
      now += 1100;
      const ctx = createExecutionContext();
      const response = await serve(new Request("http://miruba.test" + path, { method,
        headers: auth ? { Authorization: "Bearer " + token } : {} }), { DB, MARKET_MODE: "replay" }, ctx);
      await waitOnExecutionContext(ctx);
      return response;
    }
    try {
      expect((await call("/v1/traffic", false)).status).toBe(401);
      expect((await call("/v1/traffic?url=https://example.com")).status).toBe(400);
      expect((await call("/v1/traffic?profile=kanto&profile=kanto")).status).toBe(400);
      expect((await call("/v1/traffic?profile=unknown")).status).toBe(404);
      expect((await call("/v1/traffic", true, "POST")).status).toBe(405);
      const response = await call("/v1/traffic?profile=kanto");
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store, no-transform");
      expect(await response.json()).toMatchObject({ version: 1, mode: "replay", profile_id: "kanto" });
      expect((await call("/v1/traffic/nearby", false)).status).toBe(401);
      expect((await call("/v1/traffic/nearby/full", false)).status).toBe(401);
      expect((await call("/v1/traffic/nearby?profile=kanto")).status).toBe(400);
      expect((await call("/v1/traffic/nearby/full?profile=kanto")).status).toBe(400);
      const nearby = await call("/v1/traffic/nearby");
      expect(nearby.status).toBe(200);
      expect(await nearby.json()).toMatchObject({ profile_id: "nearby", roads: expect.arrayContaining([
        expect.objectContaining({ road_number: "E6", road_closed: 1 })]), roads_truncated: false,
        restriction_count: 3 });
      const full = await call("/v1/traffic/nearby/full");
      expect(full.status).toBe(200);
      expect(full.headers.get("Content-Length")).toBe(String(new TextEncoder().encode(await full.clone().text()).length));
      expect(full.headers.get("Cache-Control")).toBe("private, no-store, no-transform");
      const fullBody = await full.json() as { items: Array<{ road_indices: number[] }>; roads: Array<Record<string, unknown>>;
        truncated: boolean; roads_truncated: boolean };
      expect(fullBody).toMatchObject({ truncated: false, roads_truncated: false });
      expect(fullBody.items.every(item => item.road_indices.length > 0)).toBe(true);
      expect(fullBody.roads.every(road => !("item_mask" in road))).toBe(true);
      await DB.prepare("UPDATE devices SET revoked_s=? WHERE device_id=?").bind(nowS, id).run();
      expect((await call("/v1/traffic/incidents")).status).toBe(401);
      expect(upstream).not.toHaveBeenCalled();
    } finally { upstream.mockRestore(); time.mockRestore(); }
  });
});
