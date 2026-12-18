import raw from "../../config/traffic.json" with { type: "json" };
import type { TrafficAreaConfig, TrafficProfile, TrafficRouteConfig } from "./traffic-types.ts";

export interface TrafficConfig {
  default_profile_id: string;
  profiles: TrafficProfile[];
}

const idPattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
const roadPattern = /^(?:E[0-9]{1,2}A?|C[0-9]{1,2}|CA)$/;

function label(value: unknown, max: number): value is string {
  return typeof value === "string" && !!value.trim() && !/[\u0000-\u001f\u007f]/.test(value) &&
    new TextEncoder().encode(value).byteLength <= max;
}

function verifiedAt(value: unknown): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().replace(".000Z", "Z") === value;
}

function point(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) && value[0] >= 122 && value[0] <= 154 &&
    value[1] >= 20 && value[1] <= 46;
}

function validateRoute(route: TrafficRouteConfig, ids: Set<string>): void {
  if (!route || typeof route.id !== "string" || !idPattern.test(route.id) || ids.has(route.id) ||
      typeof route.road_number !== "string" || !roadPattern.test(route.road_number) ||
      !label(route.name, 96) || !label(route.direction, 32) || !label(route.from, 96) || !label(route.to, 96) ||
      typeof route.verified !== "boolean" || !Array.isArray(route.corridor) || route.corridor.length > 512 ||
      route.corridor.some((entry) => !point(entry)) || !Array.isArray(route.waypoints) ||
      route.waypoints.length > 8 || (route.origin !== null && !point(route.origin)) ||
      (route.destination !== null && !point(route.destination)) ||
      route.waypoints.some((entry) => !point(entry))) throw new Error("Invalid traffic route configuration");
  if (route.verified && (!route.origin || !route.destination || route.direction === "方向不明" ||
      !label(route.source, 1024) || route.corridor.length < 2 || route.verification?.road_number_confirmed !== true ||
      route.verification.direction_confirmed !== true || !verifiedAt(route.verification.checked_at))) {
    throw new Error("Verified routes require Japan coordinates and a known direction");
  }
  ids.add(route.id);
}

function validateArea(area: TrafficAreaConfig | null): void {
  if (!area) return;
  if (typeof area.id !== "string" || !idPattern.test(area.id) || !label(area.name, 96) ||
      typeof area.verified !== "boolean") throw new Error("Invalid traffic area configuration");
  if (area.verified && (!label(area.source, 1024) || !verifiedAt(area.verification?.checked_at))) {
    throw new Error("Verified areas require independent source evidence");
  }
  if (area.bbox === null) {
    if (area.verified) throw new Error("Verified area requires a bounding box");
    return;
  }
  if (!Array.isArray(area.bbox) || area.bbox.length !== 4) throw new Error("Invalid traffic bbox");
  const [minLon, minLat, maxLon, maxLat] = area.bbox;
  const radians = Math.PI / 180;
  const areaKm2 = 6371.0088 ** 2 * (maxLon - minLon) * radians *
    (Math.sin(maxLat * radians) - Math.sin(minLat * radians));
  if (![minLon,minLat,maxLon,maxLat].every(Number.isFinite) || minLon < 122 || maxLon > 154 ||
      minLat < 20 || maxLat > 46 || minLon >= maxLon || minLat >= maxLat ||
      !area.verified || areaKm2 > 10000) {
    throw new Error("Invalid or unverified traffic bounding box");
  }
}

export function loadTrafficConfig(value: unknown = raw): TrafficConfig {
  if (!value || typeof value !== "object") throw new Error("Invalid traffic configuration");
  const candidate = value as { version?: unknown; default_profile_id?: unknown; profiles?: unknown };
  if (candidate.version !== 1 || typeof candidate.default_profile_id !== "string" ||
      !Array.isArray(candidate.profiles) || candidate.profiles.length < 1 ||
      candidate.profiles.length > 8) throw new Error("Invalid traffic configuration");
  const profileIds = new Set<string>();
  const routeIds = new Set<string>();
  const profiles = candidate.profiles as TrafficProfile[];
  for (const profile of profiles) {
    if (!profile || typeof profile.id !== "string" || profile.id === "nearby" || !idPattern.test(profile.id) || profileIds.has(profile.id) ||
        !label(profile.name, 96) ||
        !Array.isArray(profile.routes) || profile.routes.length > 6 ||
        (profile.area !== null && typeof profile.area !== "object")) throw new Error("Invalid traffic profile");
    profileIds.add(profile.id);
    profile.routes.forEach((route) => validateRoute(route, routeIds));
    validateArea(profile.area);
  }
  if (!profileIds.has(candidate.default_profile_id)) throw new Error("Unknown default traffic profile");
  return { default_profile_id: candidate.default_profile_id, profiles };
}

export function selectTrafficProfile(env: { TRAFFIC_PROFILE?: string }, profileId?: string,
  trafficConfig = loadTrafficConfig()): TrafficProfile {
  const selectedId = profileId ?? env.TRAFFIC_PROFILE ?? trafficConfig.default_profile_id;
  const profile = trafficConfig.profiles.find((entry) => entry.id === selectedId);
  if (!profile) throw new Error("Unknown traffic profile");
  return profile;
}
