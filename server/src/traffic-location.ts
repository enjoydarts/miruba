import type { Env } from "./env.ts";
import type { TrafficAreaConfig, TrafficRouteConfig } from "./traffic-types.ts";
import { locationOrigin, readLocation, type WeatherLocation } from "./weather.ts";

const defaultLocationMaxAgeS = 0;
const japan = { minLon: 122, maxLon: 154, minLat: 24, maxLat: 46 };
const officialNumberIds = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 16, 17, 18, 19, 20, 21,
  23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 35, 38, 39, 41, 42,
  44, 45, 46, 48, 49, 50, 51, 52, 54, 55, 56, 58, 59, 60, 61, 62, 63,
  64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78,
  80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98,
];

/** MLIT numbering list and Shuto's independently designated C1 circular expressway. */
export const nearbyRoadNumbers: readonly string[] = Object.freeze([
  ...officialNumberIds.map(id => `E${id}`),
  "E1A", "E2A", "E3A", "E4A", "E5A", "C1", "C2", "C3", "C4", "CA",
]);

export async function getTrafficLocation(env: Env, nowS: number, fetchImpl: typeof fetch = fetch): Promise<WeatherLocation | null> {
  const origin = locationOrigin(env.VISTINK_LOCATION_ORIGIN);
  const token = env.VISTINK_LOCATION_READ_TOKEN;
  if (!origin || !token || !Number.isSafeInteger(nowS)) return null;
  const uncached: typeof fetch = (input, init) => fetchImpl(input, { ...init, cache: "no-store" });
  const location = await readLocation(origin, token, uncached);
  if (!location) {
    console.info({ event: "traffic_location_unavailable", reason: "read_failed" });
    return null;
  }
  const observedS = Date.parse(location.observedAt) / 1000;
  const configuredAge = env.TRAFFIC_LOCATION_MAX_AGE_S === undefined ? defaultLocationMaxAgeS : Number(env.TRAFFIC_LOCATION_MAX_AGE_S);
  const maxAge = Number.isSafeInteger(configuredAge) && configuredAge >= 0 && configuredAge <= 86400 ? configuredAge : defaultLocationMaxAgeS;
  if (maxAge > 0 && nowS - observedS > maxAge) {
    console.info({ event: "traffic_location_unavailable", reason: "stale" });
    return null;
  }
  if (observedS - nowS > 300 || !inJapan(location.latitude, location.longitude)) {
    console.info({ event: "traffic_location_unavailable", reason: "invalid_location" });
    return null;
  }
  return location;
}

/** Construct a coarse, ephemeral TomTom incidents bbox; the id never contains coordinates. */
export function nearbyTrafficArea(location: Pick<WeatherLocation, "latitude" | "longitude" | "observedAt">,
  radiusKm = 30): TrafficAreaConfig | null {
  if (!inJapan(location.latitude, location.longitude) || !Number.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > 100) return null;
  const latitude = roundTo(location.latitude, 0.05);
  const longitude = roundTo(location.longitude, 0.05);
  const halfLat = radiusKm / 111.195;
  const halfLon = radiusKm / (111.195 * Math.cos(latitude * Math.PI / 180));
  const bbox: [number, number, number, number] = [
    Math.max(japan.minLon, longitude - halfLon), Math.max(japan.minLat, latitude - halfLat),
    Math.min(japan.maxLon, longitude + halfLon), Math.min(japan.maxLat, latitude + halfLat),
  ];
  if (bbox[0] >= bbox[2] || bbox[1] >= bbox[3] || boxAreaKm2(bbox) > 10_000) return null;
  const checkedAt = new Date(Date.parse(location.observedAt)).toISOString().replace(/\.000Z$/, "Z");
  return { id: "nearby", name: "Vistink近隣", bbox, verified: true, source: "Vistink",
    verification: { checked_at: checkedAt } };
}

/** Return verified configured corridors within range, nearest first, with stable tie breaking. */
export function nearbyRoutes(location: Pick<WeatherLocation, "latitude" | "longitude">,
  routes: readonly TrafficRouteConfig[], radiusKm = 50): TrafficRouteConfig[] {
  if (!inJapan(location.latitude, location.longitude) || !Number.isFinite(radiusKm) || radiusKm <= 0) return [];
  const ranked: Array<{ route: TrafficRouteConfig; distanceKm: number }> = [];
  for (const route of routes) {
    if (!route.verified || route.corridor.length < 2) continue;
    const distanceKm = Math.min(...route.corridor.slice(1).map((point, index) =>
      segmentDistanceKm([location.longitude, location.latitude], route.corridor[index]!, point)));
    if (distanceKm <= radiusKm) ranked.push({ route, distanceKm });
  }
  return ranked.sort((a, b) => a.distanceKm - b.distanceKm || a.route.id.localeCompare(b.route.id))
    .slice(0, 6).map(item => item.route);
}

function inJapan(latitude: number, longitude: number): boolean {
  return Number.isFinite(latitude) && Number.isFinite(longitude) && latitude >= japan.minLat && latitude <= japan.maxLat &&
    longitude >= japan.minLon && longitude <= japan.maxLon;
}

function roundTo(value: number, step: number): number { return Math.round(value / step) * step; }

function segmentDistanceKm(point: [number, number], a: [number, number], b: [number, number]): number {
  const cos = Math.cos(point[1] * Math.PI / 180);
  const x = (value: [number, number]) => (value[0] - point[0]) * 111.195 * cos;
  const y = (value: [number, number]) => (value[1] - point[1]) * 111.195;
  const ax = x(a), ay = y(a), dx = x(b) - ax, dy = y(b) - ay;
  const divisor = dx * dx + dy * dy;
  const t = divisor ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / divisor)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

function boxAreaKm2([west, south, east, north]: [number, number, number, number]): number {
  const height = (north - south) * 111.195;
  const width = (east - west) * 111.195 * Math.cos(((north + south) / 2) * Math.PI / 180);
  return height * width;
}
