import type { TrafficAreaConfig, TrafficProfile, TrafficRouteConfig, TrafficRouteItem,
  TrafficRouteSnapshot, TrafficIncidentSnapshot, TrafficIncidentItem,
  TrafficNearbyRoad, TrafficNearbyFullItem, IncidentCategory } from "./traffic-types.ts";
import scenes from "../../fixtures/traffic/scenes.json" with { type: "json" };

export type TrafficSettings = { apiKey: string; maxAgeS: number; attribution: string; retainLastDisplay?: boolean };
export type ProviderResult<T> =
  | { kind: "ok"; data: T; displayUntilS: number; fetchedS: number }
  | { kind: "error" | "unauthorized" | "limited" | "unavailable"; retryAfter?: number; retentionDenied?: boolean;
      reason?: "timeout" | "http_status" | "retention" | "oversize" | "schema" | "transport" };
export type IncidentData = Pick<TrafficIncidentSnapshot, "items" | "truncated"> & {
  counts: NonNullable<TrafficIncidentSnapshot["counts"]>;
};
export type NearbyIncidentData = IncidentData & { displayItems: TrafficIncidentItem[]; roads: TrafficNearbyRoad[];
  roadsTruncated: boolean; restrictionCount: number; fullItems: TrafficNearbyFullItem[];
  fullRoads: Array<Omit<TrafficNearbyRoad, "item_mask">> };

type Point = [number, number];
type RecordValue = Record<string, unknown>;
const maxBodyBytes = 256 * 1024;
const maxIncidentBodyBytes = 4 * 1024 * 1024;
export const trafficReplayNames = new Set(Object.keys(scenes));
export const isoTraffic = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/\.000Z$/, "Z");

function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : null;
}

function uint(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 &&
    value <= 2_147_483_647 ? Math.round(value) : null;
}

function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? isoTraffic(Math.floor(time / 1000)) : null;
}

function boundedText(value: unknown, capacity: number): string | null {
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const encoder = new TextEncoder();
  let result = "";
  let bytes = 0;
  for (const character of value.trim()) {
    const size = encoder.encode(character).byteLength;
    if (bytes + size > capacity) break;
    result += character;
    bytes += size;
  }
  return result || null;
}

export function routeItem(route: TrafficRouteConfig, status: TrafficRouteItem["status"] = "unavailable",
  routeMatch: TrafficRouteItem["route_match"] = "unknown"): TrafficRouteItem {
  const { id, road_number, name, direction, from, to } = route;
  return { id, road_number, name, direction, from, to, status, route_match: routeMatch,
    duration_s: null, delay_s: null, affected_length_m: null, incident_speed_kmh: null, fetched_at: null };
}

function replayScene(scene: string | undefined) {
  return scenes[(scene && trafficReplayNames.has(scene) ? scene : "mixed") as keyof typeof scenes];
}

export function replayRoutes(profile: TrafficProfile, scene: string | undefined, nowS: number): TrafficRouteSnapshot {
  const fixture = replayScene(scene);
  const routes = profile.routes.map((route, index): TrafficRouteItem => {
    const sample = fixture.routes[index];
    if (!sample || sample.status === "unavailable") return routeItem(route);
    if (sample.status === "route_changed") return routeItem(route, "route_changed", "changed");
    return { ...routeItem(route, "ok", "matched"), duration_s: sample.duration_s,
      delay_s: sample.delay_s, affected_length_m: sample.affected_length_m, fetched_at: isoTraffic(nowS) };
  });
  const successful = routes.filter(route => route.status === "ok").length;
  return { version: 1, source: "tomtom", mode: "replay", profile_id: profile.id,
    status: successful === routes.length && successful > 0 ? "ok" : successful > 0 ? "partial" : "unavailable",
    fetched_at: successful > 0 ? isoTraffic(nowS) : null,
    display_until: successful > 0 ? isoTraffic(nowS + 900) : null,
    next_fetch_at: isoTraffic(nowS + 900), attribution: "SAMPLE / REPLAY", routes };
}

function incidentCounts(items: TrafficIncidentItem[], all: number): IncidentData["counts"] {
  return { all, matched: items.length, congestion: items.filter(item => item.category === "congestion").length,
    accident: items.filter(item => item.category === "accident").length,
    road_closed: items.filter(item => item.category === "road_closed").length };
}

export function replayIncidents(profile: TrafficProfile, scene: string | undefined, nowS: number, full = false): TrafficIncidentSnapshot {
  const fixture = replayScene(scene);
  const available = scene !== "unavailable" && !!profile.area;
  const items = available ? sortedIncidents(fixture.incidents.map(item => ({
    ...item, category: item.category as IncidentCategory, last_report_at: isoTraffic(nowS),
  }))) : [];
  return { version: 1, source: "tomtom", mode: "replay", profile_id: profile.id,
    status: available ? "ok" : "unavailable", fetched_at: available ? isoTraffic(nowS) : null,
    display_until: available ? isoTraffic(nowS + 1800) : null, next_fetch_at: isoTraffic(nowS + 1800),
    attribution: "SAMPLE / REPLAY", area_id: profile.area?.id ?? null, area_name: profile.area?.name ?? null,
    counts: available ? incidentCounts(items, items.length) : null, items: full ? items : items.slice(0, 20), truncated: full ? false : items.length > 20 };
}

// HTTP freshness and the operator-authorized last display lifetime are separate limits.
export function displayExpiry(headers: Headers, requestS: number, maxAgeS: number, retainLastDisplay = false): number | null {
  const cacheControl = headers.get("Cache-Control");
  if (!cacheControl || !Number.isSafeInteger(maxAgeS) || maxAgeS <= 0) return null;
  const directives = cacheControl.toLowerCase().split(",").map(part => part.trim());
  const noCache = directives.some(part => /^(?:no-cache)(?:\s*=|$)/.test(part));
  if (directives.some(part => /^(?:no-store)(?:\s*=|$)/.test(part)) || (!retainLastDisplay && noCache)) return null;
  const ages = directives.filter(part => /^max-age\s*=/.test(part));
  if (ages.length > 1 || (ages.length === 1 && !/^max-age\s*=\s*\d+$/.test(ages[0]!)) ||
      (ages.length === 0 && !(retainLastDisplay && noCache))) return null;
  const maxAge = ages.length === 1 ? Number(ages[0]!.split("=")[1]) : null;
  const rawAge = headers.get("Age") ?? "0";
  if (!/^\d+$/.test(rawAge) || !Number.isSafeInteger(Number(rawAge)) ||
      (maxAge !== null && (!Number.isSafeInteger(maxAge) || maxAge <= 0))) return null;
  const responseDate = headers.get("Date");
  const dateAge = responseDate === null ? 0 : requestS - Math.floor(Date.parse(responseDate) / 1000);
  const age = Math.max(Number(rawAge), dateAge, 0);
  if (!Number.isSafeInteger(age) || (maxAge !== null && age >= maxAge)) return null;
  const ttl = retainLastDisplay ? maxAgeS : Math.min(maxAgeS, maxAge! - age);
  return Number.isSafeInteger(ttl) && ttl > 0 ? requestS + ttl : null;
}

export function retrySeconds(value: string | null, nowS: number): number {
  if (value === null) return 1800;
  const seconds = /^\d+$/.test(value.trim()) ? Number(value) : Math.ceil(Date.parse(value) / 1000 - nowS);
  return Number.isSafeInteger(seconds) ? Math.min(31 * 86400, Math.max(1, seconds)) : 1800;
}

async function boundedJson(response: Response, maximum = maxBodyBytes): Promise<unknown> {
  const declaredLength = response.headers.get("Content-Length");
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maximum))
    throw new RangeError("Response too large");
  if (!response.body) throw new Error("Empty response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > maximum) throw new RangeError("Response too large");
      chunks.push(next.value);
    }
    const combined = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.length;
    }
    const text = new TextDecoder().decode(combined);
    if (text.includes("\uFFFD")) throw new Error("Invalid response encoding");
    return JSON.parse(text);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function fetchProvider<T>(url: string, init: RequestInit, settings: TrafficSettings, nowS: number,
  parse: (value: unknown, fetchedS: number) => T | null, fetchImpl: typeof fetch,
  bodyMaximum = maxBodyBytes): Promise<ProviderResult<T>> {
  const controller = new AbortController();
  const started = performance.now();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<ProviderResult<T>>(resolve => {
    deadline = setTimeout(() => { controller.abort(); resolve({ kind: "error", reason: "timeout" }); }, 8000);
  });
  const work = async (): Promise<ProviderResult<T>> => {
    try {
      // The configured Workers compatibility date does not enable redirect:error.
      // A manual redirect is returned as a non-success status and never followed.
      const response = await fetchImpl(url, { ...init, signal: controller.signal, cache: "no-store", redirect: "manual" });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status === 401 || response.status === 403) return { kind: "unauthorized" };
        if (response.status === 429) return { kind: "limited", retryAfter: retrySeconds(response.headers.get("Retry-After"), nowS) };
        return { kind: response.status === 404 ? "unavailable" : "error", reason: "http_status" };
      }
      const displayUntilS = displayExpiry(response.headers, nowS, settings.maxAgeS, settings.retainLastDisplay);
      if (displayUntilS === null) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: "unavailable", retentionDenied: true, reason: "retention" };
      }
      const body = await boundedJson(response, bodyMaximum);
      const fetchedS = nowS + Math.floor((performance.now() - started) / 1000);
      if (fetchedS >= displayUntilS || controller.signal.aborted) return { kind: "unavailable" };
      const data = parse(body, fetchedS);
      return data === null ? { kind: "error", reason: "schema" } : { kind: "ok", data, fetchedS, displayUntilS };
    } catch (cause) {
      return { kind: "error", reason: controller.signal.aborted ? "timeout" :
        cause instanceof RangeError ? "oversize" : cause instanceof SyntaxError ? "schema" : "transport" };
    }
  };
  try { return await Promise.race([work(), expired]); }
  finally { if (deadline !== undefined) clearTimeout(deadline); }
}

function validPoint(value: unknown): value is Point {
  return Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]) &&
    value[0] >= 122 && value[0] <= 154 && value[1] >= 20 && value[1] <= 46;
}

function distance(a: Point, b: Point): number {
  return Math.hypot((a[0] - b[0]) * 111_195 * Math.cos((a[1] + b[1]) * Math.PI / 360), (a[1] - b[1]) * 111_195);
}

// Compare the directed provider geometry against an independently verified corridor.
// Require the complete line to match both ways and require motorway coverage independently.
function followsLine(path: Point[], reference: Point[]): boolean {
  const toleranceM = 25;
  const lengths = [0];
  for (let i = 1; i < reference.length; ++i) lengths.push(lengths[i - 1]! + distance(reference[i - 1]!, reference[i]!));
  if (distance(path[0]!, reference[0]!) > toleranceM ||
      distance(path.at(-1)!, reference.at(-1)!) > toleranceM || lengths.at(-1)! <= toleranceM) return false;
  let along = 0, segment = 1;
  for (const point of path) {
    let matched = false;
    const scale = 111_195 * Math.cos(point[1] * Math.PI / 180);
    for (let j = Math.max(1, segment - 1); j < reference.length; ++j) {
      const a = reference[j - 1]!, b = reference[j]!;
      const ax = (a[0] - point[0]) * scale, ay = (a[1] - point[1]) * 111_195;
      const dx = (b[0] - a[0]) * scale, dy = (b[1] - a[1]) * 111_195;
      const divisor = dx * dx + dy * dy;
      const t = divisor > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / divisor)) : 0;
      const squared = (ax + t * dx) ** 2 + (ay + t * dy) ** 2;
      const progress = lengths[j - 1]! + t * (lengths[j]! - lengths[j - 1]!);
      if (squared <= toleranceM ** 2 && progress + toleranceM >= along) {
        along = Math.max(along, progress);
        segment = Math.max(segment, j);
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }
  return true;
}

function motorwayCovered(value: unknown, pointCount: number): boolean {
  if (!Array.isArray(value) || !value.length) return false;
  const spans = value.map(record);
  if (spans.some(span => !span || !Number.isSafeInteger(span.startPathIndex) || !Number.isSafeInteger(span.endPathIndex) ||
      Number(span.startPathIndex) < 0 || Number(span.endPathIndex) >= pointCount ||
      Number(span.endPathIndex) <= Number(span.startPathIndex))) return false;
  spans.sort((a, b) => Number(a!.startPathIndex) - Number(b!.startPathIndex));
  let end = 0;
  for (const span of spans) {
    if (Number(span!.startPathIndex) > end) return false;
    end = Math.max(end, Number(span!.endPathIndex));
  }
  return end === pointCount - 1;
}

export function normalizeRoute(value: unknown, route: TrafficRouteConfig, nowS: number): TrafficRouteItem | null {
  const routes = record(value)?.routes;
  if (!Array.isArray(routes)) return null;
  if (routes.length === 0) return routeItem(route);
  const selected = record(routes[0]);
  const summary = record(selected?.summary);
  if (!selected || !summary || !Array.isArray(selected.legs)) return null;

  const path: Point[] = [];
  for (const legValue of selected.legs) {
    const leg = record(legValue);
    const geometry = record(leg?.path);
    if (geometry?.type !== "LineString" || !Array.isArray(geometry.coordinates) ||
        !geometry.coordinates.every(validPoint)) return routeItem(route);
    for (const point of geometry.coordinates) {
      if (path.length > 4096) return routeItem(route);
      if (!path.length || distance(path.at(-1)!, point) > 0.01) path.push(point);
    }
  }
  if (path.length < 2 || route.corridor.length < 2 || !route.verified) return routeItem(route);
  const sections = record(selected.sections);
  if (!sections || !Array.isArray(sections.motorway)) return routeItem(route);
  if (!motorwayCovered(sections.motorway, path.length) ||
      !followsLine(path, route.corridor) || !followsLine(route.corridor, path))
    return routeItem(route, "route_changed", "changed");

  const duration = uint(summary.travelDurationInSeconds);
  const length = uint(summary.lengthInMeters);
  const delay = uint(summary.trafficDelayDurationInSeconds);
  const affected = uint(summary.trafficLengthInMeters);
  if (duration === null || length === null || !duration || !length || delay === null ||
      affected === null || delay > duration || affected > length) return null;
  const traffic = Array.isArray(sections.traffic) ? sections.traffic.map(record) : [];
  // A single incident's effective speed is meaningful; no aggregation across obstacles.
  const speed = traffic.length === 1 ? uint(traffic[0]?.effectiveSpeedInKilometersPerHour) : null;
  return { ...routeItem(route, "ok", "matched"), duration_s: duration, delay_s: delay,
    affected_length_m: affected, incident_speed_kmh: speed, fetched_at: isoTraffic(nowS) };
}

export async function fetchRoute(route: TrafficRouteConfig, settings: TrafficSettings, nowS: number,
  fetchImpl: typeof fetch = fetch): Promise<ProviderResult<TrafficRouteItem>> {
  if (!route.verified || !route.origin || !route.destination || route.corridor.length < 2)
    return { kind: "unavailable" };
  const locations = { origin: { type: "Point", coordinates: route.origin },
    destination: { type: "Point", coordinates: route.destination },
    ...(route.waypoints.length ? { waypoints: { type: "MultiPoint", coordinates: route.waypoints } } : {}) };
  return fetchProvider("https://api.tomtom.com/maps/orbis/routing/routes/calculate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "TomTom-Api-Version": "3", "TomTom-Api-Key": settings.apiKey,
      "Attributes": "routes(summary,legs(path),sections(motorway,traffic))", "Accept": "application/json" },
    body: JSON.stringify({ routePlanningLocations: locations, travelMode: "car", routeType: "fast",
      path: { type: "LineString", coordinates: route.corridor },
      traffic: "live", departureDateTime: "now" }),
  }, settings, nowS, (body, fetchedS) => normalizeRoute(body, route, fetchedS), fetchImpl);
}

const incidentCategories: Record<string, IncidentCategory> = {
  accident: "accident", jam: "congestion", roadWorks: "roadworks", laneClosed: "lane_closed",
  roadClosed: "road_closed", fog: "other", dangerousConditions: "other", rain: "other", ice: "other",
  wind: "other", flooding: "other", brokenDownVehicle: "other",
};
const categoryOrder: Record<IncidentCategory, number> = {
  road_closed: 0, accident: 1, congestion: 2, lane_closed: 3, roadworks: 4, other: 5, unknown: 6,
};

function normalizeRoadNumber(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.normalize("NFKC").toUpperCase().trim().replace(/\s+/g, "");
  return /^(?:E\d{1,2}[A-Z]?|C\d{1,2}|CA)$/.test(text) ? text : null;
}

function sortedIncidents(items: TrafficIncidentItem[]): TrafficIncidentItem[] {
  return items.sort((a, b) => categoryOrder[a.category] - categoryOrder[b.category] ||
    (b.length_m ?? -1) - (a.length_m ?? -1) || a.id.localeCompare(b.id));
}

const commonRoadNames: Record<string, string> = {
  E2:"山陽自動車道",E2A:"中国自動車道",E3:"九州自動車道",
  E4:"東北自動車道",E5:"道央自動車道",E6:"常磐自動車道",E8:"北陸自動車道",
  E17:"関越自動車道",E20:"中央自動車道",
  C1:"首都高速都心環状線",C2:"首都高速中央環状線",C3:"東京外環自動車道",C4:"首都圏中央連絡自動車道",
};

export function summarizeNearbyRoads(items: readonly TrafficIncidentItem[], displayItems: readonly TrafficIncidentItem[] = items):
  Pick<NearbyIncidentData, "roads" | "roadsTruncated" | "restrictionCount"> {
  const roadEvents = new Map<string, Map<string, TrafficIncidentItem>>();
  for (const item of items) {
    if (!item.road_number) continue;
    if (!roadEvents.has(item.road_number)) roadEvents.set(item.road_number, new Map());
    roadEvents.get(item.road_number)!.set(item.id, item);
  }
  const allRoads = [...roadEvents].map(([road_number, events]) => {
    const rows = [...events.values()];
    return { road_number, name: commonRoadNames[road_number] ?? null, total: rows.length,
      congestion: rows.filter(item => item.category === "congestion").length,
      accident: rows.filter(item => item.category === "accident").length,
      restrictions: rows.filter(item => ["roadworks", "lane_closed", "road_closed"].includes(item.category)).length,
      road_closed: rows.filter(item => item.category === "road_closed").length,
      max_delay_s: rows.reduce<number | null>((max, item) => item.delay_s === null ? max : Math.max(max ?? 0, item.delay_s), null),
      max_affected_m: rows.reduce<number | null>((max, item) => item.length_m === null ? max : Math.max(max ?? 0, item.length_m), null) };
  }).sort((a, b) => b.road_closed - a.road_closed || b.accident - a.accident || b.total - a.total ||
    a.road_number.localeCompare(b.road_number));
  const roads = allRoads.slice(0, 20).map(road => {
    const members = roadEvents.get(road.road_number)!;
    const item_mask = displayItems.reduce((mask, item, index) => members.has(item.id) ? mask | (1 << index) : mask, 0);
    return { ...road, item_mask };
  });
  const restrictionCount = new Map(items.filter(item => ["roadworks", "lane_closed", "road_closed"].includes(item.category))
    .map(item => [item.id, item])).size;
  return { roads, roadsTruncated: allRoads.length > 20, restrictionCount };
}

export function summarizeAllRoads(items: readonly TrafficIncidentItem[]): Array<Omit<TrafficNearbyRoad, "item_mask">> {
  const roadEvents = new Map<string, Map<string, TrafficIncidentItem>>();
  for (const item of items) {
    if (!item.road_number) continue;
    if (!roadEvents.has(item.road_number)) roadEvents.set(item.road_number, new Map());
    roadEvents.get(item.road_number)!.set(item.id, item);
  }
  return [...roadEvents].map(([road_number, events]) => {
    const rows = [...events.values()];
    return { road_number, name: commonRoadNames[road_number] ?? null, total: rows.length,
      congestion: rows.filter(item => item.category === "congestion").length,
      accident: rows.filter(item => item.category === "accident").length,
      restrictions: rows.filter(item => ["roadworks", "lane_closed", "road_closed"].includes(item.category)).length,
      road_closed: rows.filter(item => item.category === "road_closed").length,
      max_delay_s: rows.reduce<number | null>((max, item) => item.delay_s === null ? max : Math.max(max ?? 0, item.delay_s), null),
      max_affected_m: rows.reduce<number | null>((max, item) => item.length_m === null ? max : Math.max(max ?? 0, item.length_m), null) };
  }).sort((a, b) => b.road_closed - a.road_closed || b.accident - a.accident || b.total - a.total ||
    a.road_number.localeCompare(b.road_number));
}

export function normalizeNearbyIncidents(value: unknown, allowedRoads: readonly string[], nowS: number): NearbyIncidentData | null {
  const raw = record(value)?.incidents;
  if (!Array.isArray(raw) || raw.length > 4096) return null;
  const all = new Set<string>();
  const matched = new Map<string, TrafficIncidentItem>();
  const roadItems: TrafficIncidentItem[] = [];
  const roads = new Set(allowedRoads.map(normalizeRoadNumber).filter(Boolean));
  for (const feature of raw) {
    const properties = record(record(feature)?.properties);
    if (!properties) return null;
    const id = boundedText(properties.id, 128);
    if (!id || id !== properties.id) return null;
    if (properties.timeValidity !== "present") continue;
    const start = timestamp(properties.startTime);
    const end = timestamp(properties.endTime);
    if ((start && Date.parse(start) / 1000 > nowS) || (end && Date.parse(end) / 1000 <= nowS)) continue;
    all.add(id);
    if (properties.roadNumbers !== undefined && properties.roadNumbers !== null && !Array.isArray(properties.roadNumbers)) return null;
    const matchedRoads = Array.isArray(properties.roadNumbers) ?
      [...new Set(properties.roadNumbers.map(normalizeRoadNumber).filter((number): number is string => !!number && roads.has(number)))] : [];
    if (!matchedRoads.length) continue;
    const category = typeof properties.iconCategory === "string" ?
      incidentCategories[properties.iconCategory] ?? "unknown" : "unknown";
    const item: TrafficIncidentItem = { id, category, road_number: matchedRoads[0]!, from: boundedText(properties.from, 96),
      to: boundedText(properties.to, 96), direction: null, length_m: uint(properties.lengthInMeters),
      delay_s: category === "road_closed" ? null : uint(properties.delayInSeconds),
      last_report_at: timestamp(properties.lastReportTime) };
    if (!matched.has(id)) matched.set(id, item);
    const canonical = matched.get(id)!;
    roadItems.push(...matchedRoads.map(road => ({ ...canonical, road_number: road })));
  }
  const allMatched = [...matched.values()];
  const sortedUnique = sortedIncidents(allMatched);
  const preliminary = summarizeNearbyRoads(roadItems);
  const roadMembership = new Map<string, Map<string, TrafficIncidentItem>>();
  for (const item of roadItems) {
    if (!item.road_number) continue;
    if (!roadMembership.has(item.road_number)) roadMembership.set(item.road_number, new Map());
    roadMembership.get(item.road_number)!.set(item.id, matched.get(item.id)!);
  }
  const selected = new Map<string, TrafficIncidentItem>();
  // Give every displayed highway one representative before filling the remainder with the global severity order.
  for (const road of preliminary.roads) {
    const representative = sortedIncidents([...(roadMembership.get(road.road_number)?.values() ?? [])])[0];
    if (representative) selected.set(representative.id, representative);
  }
  for (const item of sortedUnique) {
    if (selected.size >= 20) break;
    selected.set(item.id, item);
  }
  const displayItems = sortedIncidents([...selected.values()]);
  const summary = summarizeNearbyRoads(roadItems, displayItems);
  const fullRoads = summarizeAllRoads(roadItems);
  const roadIndices = new Map<string, number[]>();
  for (const [index, road] of fullRoads.entries()) {
    for (const item of roadMembership.get(road.road_number)?.keys() ?? []) {
      const indices = roadIndices.get(item) ?? [];
      indices.push(index);
      roadIndices.set(item, indices);
    }
  }
  const fullItems = sortedUnique.map(item => ({ ...item, road_indices: roadIndices.get(item.id) ?? [] }));
  return { counts: incidentCounts(sortedUnique, all.size), items: sortedUnique.slice(0, 20),
    truncated: sortedUnique.length > 20, displayItems, ...summary, fullItems, fullRoads };
}

export function normalizeIncidents(value: unknown, allowedRoads: readonly string[], nowS: number): IncidentData | null {
  const normalized = normalizeNearbyIncidents(value, allowedRoads, nowS);
  if (!normalized) return null;
  const { roads: _roads, roadsTruncated: _roadsTruncated, restrictionCount: _restrictionCount,
    displayItems: _displayItems, ...legacy } = normalized;
  return legacy;
}

export async function fetchIncidents(area: TrafficAreaConfig, allowedRoads: readonly string[], settings: TrafficSettings,
  nowS: number, fetchImpl: typeof fetch = fetch): Promise<ProviderResult<IncidentData>> {
  if (!area.verified || !area.bbox || !allowedRoads.length) return { kind: "unavailable" };
  const url = new URL("https://api.tomtom.com/maps/orbis/traffic/incidents/details");
  url.searchParams.set("apiVersion", "2");
  url.searchParams.set("bbox", area.bbox.join(","));
  url.searchParams.set("timeValidity", "present");
  return fetchProvider(url.href, {
    method: "GET", headers: { "TomTom-Api-Key": settings.apiKey, "Accept": "application/json",
      "Accept-Language": "ja-JP",
      "Attributes": "incidents(properties(id,iconCategory,startTime,endTime,from,to,lengthInMeters,delayInSeconds,roadNumbers,timeValidity,lastReportTime))" },
  }, settings, nowS, body => normalizeIncidents(body, allowedRoads, nowS), fetchImpl, maxIncidentBodyBytes);
}

export async function fetchNearbyIncidents(area: TrafficAreaConfig, allowedRoads: readonly string[], settings: TrafficSettings,
  nowS: number, fetchImpl: typeof fetch = fetch): Promise<ProviderResult<NearbyIncidentData>> {
  if (!area.verified || !area.bbox || !allowedRoads.length) return { kind: "unavailable" };
  const url = new URL("https://api.tomtom.com/maps/orbis/traffic/incidents/details");
  url.searchParams.set("apiVersion", "2"); url.searchParams.set("bbox", area.bbox.join(","));
  url.searchParams.set("timeValidity", "present");
  return fetchProvider(url.href, { method: "GET", headers: { "TomTom-Api-Key": settings.apiKey,
    "Accept": "application/json", "Accept-Language": "ja-JP",
    "Attributes": "incidents(properties(id,iconCategory,startTime,endTime,from,to,lengthInMeters,delayInSeconds,roadNumbers,timeValidity,lastReportTime))" },
  }, settings, nowS, body => normalizeNearbyIncidents(body, allowedRoads, nowS), fetchImpl, maxIncidentBodyBytes);
}
