import type { Env } from "./env.ts";
import { loadTrafficConfig, selectTrafficProfile, type TrafficConfig } from "./traffic-config.ts";
import { reserveTrafficRequest, setTrafficCooldown, pruneTrafficMetadata, type TrafficApi,
  type Reservation } from "./traffic-budget.ts";
import { fetchRoute, fetchIncidents, fetchNearbyIncidents, isoTraffic, replayRoutes, replayIncidents, routeItem,
  summarizeNearbyRoads, summarizeAllRoads, trafficReplayNames, type TrafficSettings, type ProviderResult } from "./traffic-provider.ts";
import type { TrafficProfile, TrafficRouteItem, TrafficRouteSnapshot, TrafficIncidentSnapshot,
  TrafficNearbySnapshot, TrafficNearbyFullSnapshot, TrafficProfilesSnapshot } from "./traffic-types.ts";
import type { NearbyIncidentData } from "./traffic-provider.ts";
import { getTrafficLocation, nearbyRoutes, nearbyTrafficArea, nearbyRoadNumbers } from "./traffic-location.ts";

type TrafficEnv = Omit<Env, "DB">;
type ErrorBody = { error: string };
export interface TrafficResult<T = unknown> { status: number; body: T | ErrorBody; retryAfter?: number }
export interface TrafficDependencies {
  config?: TrafficConfig;
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  clock?: () => number;
}

interface Policy {
  enabled: boolean;
  valid: boolean;
  reason?: string;
  profile: string;
  routeInterval: number;
  incidentInterval: number;
  routeLimit: number;
  incidentLimit: number;
  incidentsEnabled: boolean;
  maxAge: number;
  retainLastDisplay: boolean;
  locationMode: string;
  radiusKm: number;
  locationMaxAgeS: number;
  routesReady: boolean;
  incidentsReady: boolean;
}

function integer(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const number = /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : NaN;
}

function locationMode(env: TrafficEnv): string {
  return env.TRAFFIC_LOCATION_MODE ?? "nearby";
}

function profileFrom(config: TrafficConfig, env: TrafficEnv, profileId?: string): TrafficProfile | undefined {
  if (locationMode(env) === "nearby" && (profileId === undefined || profileId === "nearby")) {
    const base = config.profiles.find(profile => profile.id === (env.TRAFFIC_PROFILE ?? config.default_profile_id));
    if (!base) return undefined;
    return { id: "nearby", name: "現在地周辺", routes: env.MARKET_MODE === "live" ? [] : base.routes,
      area: { id: "nearby", name: "現在地周辺", verified: false, bbox: null, source: null, verification: null } };
  }
  try { return selectTrafficProfile(env, profileId, config); }
  catch { return undefined; }
}

function configFor(deps: TrafficDependencies): TrafficConfig {
  return deps.config ? loadTrafficConfig({ version: 1, ...deps.config }) : loadTrafficConfig();
}

function evaluatePolicy(env: TrafficEnv, config: TrafficConfig): Policy {
  const live = env.MARKET_MODE === "live";
  const enabled = !live || env.TRAFFIC_ENABLED === "true";
  const policy: Policy = {
    enabled, valid: true, profile: locationMode(env) === "nearby" ? "nearby" : env.TRAFFIC_PROFILE ?? config.default_profile_id,
    routeInterval: integer(env.TRAFFIC_ROUTE_INTERVAL_S, 900, 900, 86400),
    incidentInterval: integer(env.TRAFFIC_INCIDENT_INTERVAL_S, 1800, 900, 86400),
    routeLimit: integer(env.TRAFFIC_ROUTING_MONTHLY_LIMIT, 0, 0, 18000),
    incidentLimit: integer(env.TRAFFIC_INCIDENT_MONTHLY_LIMIT, 0, 0, 2200),
    incidentsEnabled: !live || env.TRAFFIC_INCIDENTS_ENABLED === "true",
    maxAge: integer(env.TRAFFIC_DISPLAY_MAX_AGE_S || undefined, 0, 1, 86400),
    retainLastDisplay: live && env.TRAFFIC_KEEP_LAST_DISPLAY === "true",
    locationMode: locationMode(env), radiusKm: integer(env.TRAFFIC_NEARBY_RADIUS_KM, 30, 1, 40),
    locationMaxAgeS: integer(env.TRAFFIC_LOCATION_MAX_AGE_S, 0, 0, 86400),
    routesReady: !live, incidentsReady: !live,
  };
  const invalid = (reason: string): Policy => ({ ...policy, valid: false, reason });
  const selected = profileFrom(config, env);
  if (!selected) return invalid("Unknown default traffic profile");
  if (!["nearby", "fixed"].includes(policy.locationMode) || !Number.isFinite(policy.radiusKm) ||
      !Number.isFinite(policy.locationMaxAgeS) || (policy.locationMode === "nearby" && config.profiles.length > 7))
    return invalid("Invalid nearby traffic settings");
  if (!live) return trafficReplayNames.has(env.TRAFFIC_REPLAY ?? "mixed") ?
    policy : invalid("Unknown synthetic traffic scene");
  for (const value of [env.TRAFFIC_ENABLED, env.TRAFFIC_LICENSE_CONFIRMED, env.TRAFFIC_INCIDENTS_ENABLED,
    env.TRAFFIC_INCIDENT_15M_CONFIRMED, env.TRAFFIC_KEEP_LAST_DISPLAY]) {
    if (value !== undefined && value !== "true" && value !== "false") return invalid("Invalid boolean traffic flag");
  }
  if (![policy.routeInterval, policy.incidentInterval, policy.routeLimit, policy.incidentLimit, policy.maxAge].every(Number.isFinite))
    return invalid("Invalid traffic interval, allowance or display lifetime");
  if (policy.incidentInterval < 1800 &&
      (policy.incidentInterval !== 900 || env.TRAFFIC_INCIDENT_15M_CONFIRMED !== "true"))
    return invalid("15-minute incidents require explicit budget confirmation");
  if (!enabled) return policy;
  if (!authorizedTrafficDeviceIds(env).length || !env.TOMTOM_API_KEY || env.TRAFFIC_LICENSE_CONFIRMED !== "true" ||
      !env.TRAFFIC_ATTRIBUTION?.trim() || new TextEncoder().encode(env.TRAFFIC_ATTRIBUTION).length > 256 ||
      /[\u0000-\u001f\u007f]/.test(env.TRAFFIC_ATTRIBUTION) || !policy.maxAge)
    return invalid("Traffic needs an authorized device ID, an API secret, license, approved attribution and positive display lifetime");
  const verifiedProfiles = config.profiles.filter(profile => profile.routes.length && profile.routes.every(route => route.verified));
  const verifiedRouteCount = config.profiles.flatMap(profile => profile.routes).filter(route => route.verified).length;
  if (verifiedRouteCount > 6)
    return invalid("At most six verified directional routes across profiles");
  const nearby = policy.locationMode === "nearby";
  const locationReady = !!env.VISTINK_LOCATION_ORIGIN && !!env.VISTINK_LOCATION_READ_TOKEN;
  policy.routesReady = policy.routeLimit > 0 && (nearby ? locationReady && verifiedRouteCount > 0 :
    selected.routes.some(route => route.verified));
  policy.incidentsReady = policy.incidentsEnabled && policy.incidentLimit > 0 && (nearby ? locationReady :
    !!selected.area?.verified && verifiedProfiles.some(profile => profile.id === selected.id) &&
      verifiedProfiles.filter(profile => profile.area?.verified).length <= 1);
  if (!policy.routesReady && !policy.incidentsReady)
    return invalid("No enabled traffic dataset has verified inputs, positive allowance and required location access");
  return policy;
}

export function trafficConfigStatus(env: TrafficEnv): Policy {
  try { return evaluatePolicy(env, loadTrafficConfig()); }
  catch {
    return { enabled: false, valid: false, reason: "Invalid traffic configuration file", profile: "",
      routeInterval: 900, incidentInterval: 1800, routeLimit: 0, incidentLimit: 0, incidentsEnabled: false, maxAge: 0, retainLastDisplay: false,
      locationMode: "nearby", radiusKm: 30, locationMaxAgeS: 0, routesReady: false, incidentsReady: false };
  }
}

function error(status: number, code: string, retryAfter?: number): TrafficResult<never> {
  return { status, body: { error: code }, ...(retryAfter === undefined ? {} : { retryAfter }) };
}

function denied(env: Env, deviceId: string): boolean {
  const allowed = authorizedTrafficDeviceIds(env);
  return env.MARKET_MODE === "live" && allowed.length > 0 && !allowed.includes(deviceId);
}

function authorizedTrafficDeviceIds(env: Pick<Env, "TRAFFIC_DEVICE_ID" | "TRAFFIC_DEVICE_IDS">): string[] {
  return [...new Set([env.TRAFFIC_DEVICE_ID, ...(env.TRAFFIC_DEVICE_IDS ?? "").split(",")]
    .map(id => id?.trim()).filter((id): id is string => !!id))];
}

function routeEnvelope(profile: TrafficProfile, status: TrafficRouteSnapshot["status"], routes: TrafficRouteItem[],
  nextS: number | null, fetchedS: number | null = null, expiryS: number | null = null,
  attribution: string | null = null): TrafficRouteSnapshot {
  return { version: 1, source: "tomtom", mode: "live", profile_id: profile.id, status,
    fetched_at: fetchedS === null ? null : isoTraffic(fetchedS),
    display_until: expiryS === null ? null : isoTraffic(expiryS),
    next_fetch_at: nextS === null ? null : isoTraffic(nextS), attribution, routes };
}

function incidentEnvelope(profile: TrafficProfile, status: TrafficIncidentSnapshot["status"],
  nextS: number | null): TrafficIncidentSnapshot {
  return { version: 1, source: "tomtom", mode: "live", profile_id: profile.id, status,
    fetched_at: null, display_until: null, next_fetch_at: nextS === null ? null : isoTraffic(nextS),
    attribution: null, area_id: profile.area?.id ?? null, area_name: profile.area?.name ?? null,
    counts: null, items: [], truncated: false };
}

function retryAfter(nowS: number, nextS: number): number {
  return Math.min(86400, Math.max(1, nextS - nowS));
}

function trafficSettings(env: Env, policy: Policy): TrafficSettings {
  return { apiKey: env.TOMTOM_API_KEY!, maxAgeS: policy.maxAge, attribution: env.TRAFFIC_ATTRIBUTION!,
    retainLastDisplay: policy.retainLastDisplay };
}

function alertBudget(api: TrafficApi, used: number, limit: number): void {
  for (const threshold of [70, 85, 95]) {
    if (used * 100 >= limit * threshold && (used - 1) * 100 < limit * threshold)
      console.log({ event: "traffic_budget_threshold", api, used, limit, threshold });
  }
}

async function recordFailure(env: Env, api: TrafficApi, result: ProviderResult<unknown>, nowS: number) {
  if (result.kind !== "ok") console.info({ event: "traffic_provider_result", api, status: result.kind, reason: result.reason ?? null });
  if (result.kind === "unauthorized") await setTrafficCooldown(env.DB, api, nowS, true);
  else if (result.kind === "limited") await setTrafficCooldown(env.DB, api, nowS + (result.retryAfter ?? 1800));
}

function quotaRoute(route: TrafficProfile["routes"][number], reservation: Exclude<Reservation, { kind: "reserved" }>) {
  return routeItem(route, reservation.kind === "cooldown" && reservation.nextS === null ? "disabled" : "quota");
}

export async function getTrafficProfiles(env: Env, deviceId: string): Promise<TrafficResult<TrafficProfilesSnapshot>> {
  if (denied(env, deviceId)) return error(403, "unauthorized");
  const config = loadTrafficConfig();
  const policy = evaluatePolicy(env, config);
  if (!profileFrom(config, env)) return error(503, "not_ready");
  const profiles = env.MARKET_MODE === "live" && policy.enabled && policy.valid ?
    config.profiles.filter(profile => profile.routes.some(route => route.verified)) :
    config.profiles;
  const items = profiles.map(({ id, name }) => ({ id, name }));
  if (policy.locationMode === "nearby") items.unshift({ id: "nearby", name: "現在地周辺" });
  return { status: 200, body: { version: 1, mode: env.MARKET_MODE === "live" ? "live" : "replay",
    default_profile_id: policy.profile, profiles: items } };
}

export async function getTraffic(env: Env, deviceId: string, nowS: number, profileId?: string,
  deps: TrafficDependencies = {}): Promise<TrafficResult<TrafficRouteSnapshot>> {
  if (denied(env, deviceId)) return error(403, "unauthorized");
  const config = configFor(deps);
  const selectedProfile = profileFrom(config, env, profileId);
  if (!selectedProfile) return error(404, "not_found");
  let profile: TrafficProfile = selectedProfile;
  const policy = evaluatePolicy(env, config);
  if (env.MARKET_MODE !== "live")
    return policy.valid ? { status: 200, body: replayRoutes(profile, env.TRAFFIC_REPLAY, nowS) } : error(503, "not_ready");
  const disabled = () => ({ status: 200, body: routeEnvelope(profile, "disabled",
    profile.routes.map(route => routeItem(route, "disabled")), null) });
  if (!policy.enabled || !policy.valid || !policy.routeLimit) return disabled();
  if (profile.id === "nearby") {
    if (!policy.routesReady) return disabled();
    const location = await getTrafficLocation(env, nowS, deps.fetchImpl);
    if (!location) return { status: 200, body: routeEnvelope(profile, "unavailable", [], nowS + policy.routeInterval) };
    profile = { ...profile, routes: nearbyRoutes(location, config.profiles.flatMap(entry => entry.routes), policy.radiusKm) };
    if (!profile.routes.length) return { status: 200, body: routeEnvelope(profile, "unavailable", [], nowS + policy.routeInterval) };
  } else {
    profile = { ...profile, routes: profile.routes.filter(route => route.verified) };
    if (!profile.routes.length) return disabled();
  }

  const settings = trafficSettings(env, policy);
  const started = performance.now();
  const clock = deps.clock ?? (() => nowS + Math.floor((performance.now() - started) / 1000));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const rows: Array<{ row: TrafficRouteItem; fetched: number | null; expiry: number | null }> = [];
  let next = nowS + 1, sent = 0, allRetryable = true;
  for (const route of profile.routes) {
    if (sent) await sleep(2000);
    const attemptS = clock();
    if (attemptS - nowS >= 24) {
      next = Math.max(next, attemptS + policy.routeInterval);
      rows.push({ row: routeItem(route), fetched: null, expiry: null });
      continue;
    }
    const reservation = await reserveTrafficRequest(env.DB, "routing", route.id, attemptS,
      policy.routeLimit, policy.routeInterval);
    if (reservation.kind !== "reserved") {
      if (reservation.kind === "cooldown" && reservation.nextS === null) return disabled();
      next = Math.max(next, reservation.nextS ?? attemptS + policy.routeInterval);
      allRetryable &&= reservation.kind === "duplicate" || reservation.kind === "qps";
      rows.push({ row: quotaRoute(route, reservation), fetched: null, expiry: null });
      continue;
    }
    ++sent;
    allRetryable = false;
    alertBudget("routing", reservation.used, policy.routeLimit);
    next = Math.max(next, attemptS + policy.routeInterval);
    const result = await fetchRoute(route, settings, attemptS, deps.fetchImpl);
    if (result.kind === "ok") rows.push({ row: result.data, fetched: result.fetchedS, expiry: result.displayUntilS });
    else {
      await recordFailure(env, "routing", result, clock());
      if (result.kind === "unauthorized") return disabled();
      if (result.kind === "limited") next = Math.max(next, clock() + (result.retryAfter ?? 1800));
      rows.push({ row: routeItem(route, result.kind === "limited" ? "quota" :
        result.kind === "unavailable" ? "unavailable" : "error"), fetched: null, expiry: null });
      if (result.kind === "limited" || result.retentionDenied) {
        // If the service does not permit retention, avoid spending the remaining route allowance on this batch.
        if (result.retentionDenied) await setTrafficCooldown(env.DB, "routing", attemptS + policy.routeInterval);
        for (const remaining of profile.routes.slice(rows.length)) rows.push({
          row: routeItem(remaining, result.kind === "limited" ? "quota" : "unavailable"), fetched: null, expiry: null });
        break;
      }
    }
  }

  if (Math.random() < 0.1) await pruneTrafficMetadata(env.DB, clock());
  if (!sent && allRetryable) return error(429, "rate_limited", retryAfter(nowS, next));
  const finishedS = clock();
  for (const entry of rows) {
    if (entry.expiry !== null && entry.expiry <= finishedS) {
      const configured = profile.routes.find(route => route.id === entry.row.id)!;
      entry.row = routeItem(configured);
      entry.expiry = entry.fetched = null;
    }
  }
  const good = rows.filter(entry => entry.row.status === "ok" && entry.expiry !== null && entry.fetched !== null);
  const fetchedS = good.length ? Math.max(...good.map(entry => entry.fetched!)) : null;
  const expiryS = good.length ? Math.min(...good.map(entry => entry.expiry!)) : null;
  const status = good.length === rows.length && good.length ? "ok" : good.length ? "partial" : "unavailable";
  return { status: 200, body: routeEnvelope(profile, status, rows.map(entry => entry.row), next,
    fetchedS, expiryS, good.length ? settings.attribution : null) };
}

async function getIncidentsInternal(env: Env, deviceId: string, nowS: number, profileId: string | undefined,
  deps: TrafficDependencies, nearbyDashboard: boolean, fullNearby = false): Promise<TrafficResult<TrafficIncidentSnapshot | TrafficNearbySnapshot | TrafficNearbyFullSnapshot>> {
  if (denied(env, deviceId)) return error(403, "unauthorized");
  const config = configFor(deps);
  const selectedProfile = nearbyDashboard ? profileFrom(config, { ...env, TRAFFIC_LOCATION_MODE: "nearby" }, "nearby") : profileFrom(config, env, profileId);
  if (!selectedProfile) return error(404, "not_found");
  let profile: TrafficProfile = selectedProfile;
  const policy = evaluatePolicy(nearbyDashboard ? { ...env, TRAFFIC_LOCATION_MODE: "nearby" } : env, config);
  if (env.MARKET_MODE !== "live") {
    if (!policy.valid) return error(503, "not_ready");
    const replay = replayIncidents(profile, env.TRAFFIC_REPLAY, nowS, fullNearby);
    const summary = summarizeNearbyRoads(replay.items);
    if (fullNearby) {
      const roads = summarizeAllRoads(replay.items);
      const indexes = new Map<string, number[]>();
      roads.forEach((road, index) => replay.items.forEach(item => { if (item.road_number === road.road_number) {
        const found = indexes.get(item.id) ?? []; found.push(index); indexes.set(item.id, found);
      } }));
      const fullItems = replay.items.filter(item => (indexes.get(item.id)?.length ?? 0) > 0)
        .map(item => ({ ...item, road_indices: indexes.get(item.id)! }));
      const fullCounts = replay.counts === null ? null : { ...replay.counts, matched: fullItems.length,
        congestion: fullItems.filter(item => item.category === "congestion").length,
        accident: fullItems.filter(item => item.category === "accident").length,
        road_closed: fullItems.filter(item => item.category === "road_closed").length };
      const body: TrafficNearbyFullSnapshot = { ...replay,
        counts: fullCounts, items: fullItems,
        roads, roads_truncated: false, restriction_count: replay.counts === null ? null : new Set(fullItems
          .filter(item => ["roadworks", "lane_closed", "road_closed"].includes(item.category)).map(item => item.id)).size };
      if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 4 * 1024 * 1024)
        return { status: 200, body: { ...replay, status: "unavailable", fetched_at: null, counts: null,
          items: [], truncated: false, roads: [], roads_truncated: false, restriction_count: null } as TrafficNearbyFullSnapshot };
      return { status: 200, body };
    }
    return { status: 200, body: nearbyDashboard ? { ...replay, roads: summary.roads,
      roads_truncated: summary.roadsTruncated, restriction_count: replay.counts === null ? null : summary.restrictionCount } : replay };
  }
  const dashboardEnvelope = (base: TrafficIncidentSnapshot): TrafficIncidentSnapshot | TrafficNearbySnapshot => nearbyDashboard ?
    { ...base, roads: [], roads_truncated: false, restriction_count: null } : base;
  const disabled = () => ({ status: 200, body: dashboardEnvelope(incidentEnvelope(profile, "disabled", null)) });
  if (!policy.enabled || !policy.valid || !policy.incidentsEnabled || !policy.incidentLimit) return disabled();
  let allowedRoads: readonly string[] = profile.routes.map(route => route.road_number);
  if (profile.id === "nearby") {
    if (!policy.incidentsReady) return disabled();
    const location = await getTrafficLocation(env, nowS, deps.fetchImpl);
    const area = location ? nearbyTrafficArea(location, policy.radiusKm) : null;
    if (!area) return { status: 200, body: dashboardEnvelope(incidentEnvelope(profile, "unavailable", nowS + policy.incidentInterval)) };
    profile = { ...profile, area };
    allowedRoads = nearbyRoadNumbers;
  } else if (!profile.area?.verified || !profile.routes.length || !profile.routes.every(route => route.verified)) return disabled();
  if (!profile.area?.verified) return disabled();

  const reservation = await reserveTrafficRequest(env.DB, "incidents", "authorized-area", nowS,
    policy.incidentLimit, policy.incidentInterval);
  if (reservation.kind !== "reserved") {
    if (reservation.kind === "cooldown" && reservation.nextS === null) return disabled();
    if (reservation.kind === "duplicate" || reservation.kind === "qps")
      return error(429, "rate_limited", retryAfter(nowS, reservation.nextS ?? nowS + policy.incidentInterval));
      return { status: 200, body: dashboardEnvelope(incidentEnvelope(profile, "unavailable", reservation.nextS ?? nowS + policy.incidentInterval)) };
  }
  alertBudget("incidents", reservation.used, policy.incidentLimit);
  const settings = trafficSettings(env, policy);
  const result = nearbyDashboard ? await fetchNearbyIncidents(profile.area, allowedRoads, settings, nowS, deps.fetchImpl) :
    await fetchIncidents(profile.area, allowedRoads, settings, nowS, deps.fetchImpl);
  if (Math.random() < 0.1) await pruneTrafficMetadata(env.DB, nowS);
  const next = nowS + policy.incidentInterval;
  if (result.kind !== "ok") {
    await recordFailure(env, "incidents", result, nowS);
    if (result.kind === "unauthorized") return disabled();
    return { status: 200, body: dashboardEnvelope(incidentEnvelope(profile, "unavailable",
      Math.max(next, nowS + (result.retryAfter ?? 0)))) };
  }
  console.info({ event: "traffic_provider_result", api: "incidents", status: "ok" });
  const nearbyData = result.data as NearbyIncidentData;
  const roads = nearbyDashboard ? nearbyData.roads : [];
  const roadsTruncated = nearbyDashboard ? nearbyData.roadsTruncated : false;
  const restrictionCount = nearbyDashboard ? nearbyData.restrictionCount : 0;
  const legacyData = { counts: result.data.counts, items: nearbyDashboard ?
    (fullNearby ? nearbyData.fullItems : nearbyData.displayItems) : result.data.items,
    truncated: fullNearby ? false : result.data.truncated };
  const body: TrafficIncidentSnapshot = { ...incidentEnvelope(profile, "ok", next), ...legacyData,
    fetched_at: isoTraffic(result.fetchedS), display_until: nearbyDashboard && policy.retainLastDisplay ? null :
      isoTraffic(result.displayUntilS), attribution: settings.attribution };
  if (fullNearby) {
    const fullBody: TrafficNearbyFullSnapshot = { ...body, ...legacyData, items: nearbyData.fullItems,
      roads: nearbyData.fullRoads, roads_truncated: false, restriction_count: restrictionCount };
    if (new TextEncoder().encode(JSON.stringify(fullBody)).byteLength > 4 * 1024 * 1024)
      return { status: 200, body: { ...incidentEnvelope(profile, "unavailable", next), items: [], truncated: false,
        roads: [], roads_truncated: false, restriction_count: null } };
    return { status: 200, body: fullBody };
  }
  return { status: 200, body: nearbyDashboard ? { ...body, roads, roads_truncated: roadsTruncated,
    restriction_count: restrictionCount } : body };
}

export function getIncidents(env: Env, deviceId: string, nowS: number, profileId?: string,
  deps: TrafficDependencies = {}): Promise<TrafficResult<TrafficIncidentSnapshot>> {
  return getIncidentsInternal(env, deviceId, nowS, profileId, deps, false) as Promise<TrafficResult<TrafficIncidentSnapshot>>;
}

export function getNearbyTraffic(env: Env, deviceId: string, nowS: number,
  deps: TrafficDependencies = {}): Promise<TrafficResult<TrafficNearbySnapshot>> {
  return getIncidentsInternal(env, deviceId, nowS, undefined, deps, true) as Promise<TrafficResult<TrafficNearbySnapshot>>;
}

export function getNearbyTrafficFull(env: Env, deviceId: string, nowS: number,
  deps: TrafficDependencies = {}): Promise<TrafficResult<TrafficNearbyFullSnapshot>> {
  return getIncidentsInternal(env, deviceId, nowS, undefined, deps, true, true) as Promise<TrafficResult<TrafficNearbyFullSnapshot>>;
}
