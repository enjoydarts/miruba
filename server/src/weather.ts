import type { Env } from "./env.ts";
import { jmaAreaForCodes, resolveHeartRailsLocality, resolveJmaArea } from "./weather-location.ts";

const openMeteoUrl = "https://api.open-meteo.com/v1/forecast";
const jmaUrl = "https://www.jma.go.jp/bosai/forecast/data/forecast/";
const weatherTtlSeconds = 600;
const noDataTtlSeconds = 120;
const maxProviderBytes = 64 * 1024;

export interface WeatherLocation {
  latitude: number;
  longitude: number;
  label: string | null;
  observedAt: string;
}

interface WeatherResult {
  version: 1;
  status: "ok" | "partial" | "unavailable";
  location: { label: string | null; observed_at: string } | null;
  current: { temperature_c: number; weather_code: number; humidity_pct: number } | null;
  hourly: { time: string; temperature_c: number; precipitation_pct: number; weather_code: number }[];
  daily: { date: string; min_c: number; max_c: number; weather_code: number; precipitation_pct: number }[];
  jma: { area: string; issued_at: string; forecast: string } | null;
}

interface WeatherMetrics {
  current: { wind_mps_x10: number | null; wind_direction_deg: number | null; gust_mps_x10: number | null;
    feels_like_c: number | null; pressure_hpa: number | null; precipitation_mm_x10: number | null } | null;
  hourly: { time: string; humidity_pct: number | null; wind_mps_x10: number | null }[];
  daily: { date: string; max_wind_mps_x10: number | null }[];
}

interface DetailedWeatherResult extends WeatherResult { metrics: WeatherMetrics }

export function canReadWeather(env: Env, deviceId: string): boolean {
  return !!deviceId && (deviceId === env.WEATHER_DEVICE_ID ||
    (env.WEATHER_DEVICE_IDS ?? "").split(",").some(id => id.trim() === deviceId));
}

// Each authorized device uses the same configured location source and forecast area.
async function weatherCacheScope(env: Env): Promise<string> {
  const configuration = JSON.stringify([env.VISTINK_LOCATION_ORIGIN, env.VISTINK_LOCATION_READ_TOKEN,
    env.JMA_OFFICE_CODE, env.JMA_AREA_CODE]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(configuration));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Called only after the standard device authentication and request quota check. */
export async function getWeather(requestUrl: string, env: Env, deviceId: string, fetcher: typeof fetch = fetch): Promise<WeatherResult> {
  const detailed = await getDetailedWeather(requestUrl, env, deviceId, fetcher);
  const { metrics: _metrics, ...result } = detailed;
  return result;
}

export async function getDetailedWeather(requestUrl: string, env: Env, deviceId: string, fetcher: typeof fetch = fetch): Promise<DetailedWeatherResult> {
  if (env.MARKET_MODE !== "live") return replayDetailedWeather();
  if (!canReadWeather(env, deviceId)) return unavailableDetailed();
  const scope = await weatherCacheScope(env);

  const cacheKey = new Request(new URL(`/__internal/weather/v5/${scope}`, requestUrl));
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) return await cached.json() as DetailedWeatherResult;
    } catch {
      // A cache miss must not prevent weather data from being served.
    }
  }

  const origin = locationOrigin(env.VISTINK_LOCATION_ORIGIN);
  if (!origin || !env.VISTINK_LOCATION_READ_TOKEN) return unavailableDetailed();

  const location = await readLocation(origin, env.VISTINK_LOCATION_READ_TOKEN, fetcher);
  if (!location || Date.now() - Date.parse(location.observedAt) > 24 * 60 * 60 * 1000 ||
      Date.parse(location.observedAt) > Date.now() + 5 * 60 * 1000) {
    return cacheWeather(cache, cacheKey, unavailableDetailed(), noDataTtlSeconds);
  }

  const inJapan = location.latitude >= 24 && location.latitude <= 46 &&
    location.longitude >= 122 && location.longitude <= 154;
  const [point, locality] = await Promise.all([
    readOpenMeteo(location, fetcher),
    inJapan ? resolveHeartRailsLocality(location.latitude, location.longitude, fetcher) : null,
  ]);
  const heartRailsLabel = locality ? `${locality.prefecture} ${locality.city}` : null;
  const area = inJapan ? await resolveConfiguredArea(locality?.city ?? location.label, env, fetcher, locality?.prefecture) : null;
  await cacheWeatherOffice(cache, requestUrl, scope, area?.officeCode ?? null);
  const jma = area ? await readJma(area.officeCode, area.forecastAreaCode, fetcher) : null;
  const result: DetailedWeatherResult = {
    version: 1,
    status: point && jma ? "ok" : point || jma ? "partial" : "unavailable",
    location: { label: heartRailsLabel ?? area?.locality ?? null, observed_at: isoSeconds(location.observedAt) },
    current: point?.current ?? null,
    hourly: point?.hourly ?? [],
    daily: point?.daily ?? [],
    jma,
    metrics: point?.metrics ?? emptyMetrics(),
  };
  return cacheWeather(cache, cacheKey, result,
    result.status === "unavailable" ? noDataTtlSeconds : weatherTtlSeconds);
}

/** Returns the JMA forecast-area overview for the already authenticated live weather device. */
export async function getWeatherJmaOverview(requestUrl: string, env: Env, deviceId: string, fetcher: typeof fetch = fetch) {
  if (env.MARKET_MODE !== "live") return replayJmaOverview();
  if (!canReadWeather(env, deviceId)) return null;
  const scope = await weatherCacheScope(env);
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const key = new Request(new URL(`/__internal/weather/jma-overview/v2/${scope}`, requestUrl));
  if (cache) {
    try {
      const cached = await cache.match(key);
      if (cached) return await cached.json() as ReturnType<typeof replayJmaOverview>;
    } catch { /* Treat cache failures as misses. */ }
  }
  const cachedOffice = await readWeatherOffice(cache, requestUrl, scope);
  if (cachedOffice) {
    const overview = await getJmaOverview(cachedOffice, fetcher);
    const result = overview ? { version: 1 as const, overview: {
      area: overview.area, issued_at: overview.issuedAt, text: overview.text,
    } } : null;
    return cacheJmaOverview(cache, key, result, result ? weatherTtlSeconds : noDataTtlSeconds);
  }
  const origin = locationOrigin(env.VISTINK_LOCATION_ORIGIN);
  if (!origin || !env.VISTINK_LOCATION_READ_TOKEN) return null;
  const location = await readLocation(origin, env.VISTINK_LOCATION_READ_TOKEN, fetcher);
  if (!location || Date.now() - Date.parse(location.observedAt) > 24 * 60 * 60 * 1000 ||
      Date.parse(location.observedAt) > Date.now() + 5 * 60 * 1000) return cacheJmaOverview(cache, key, null, noDataTtlSeconds);
  const inJapan = location.latitude >= 24 && location.latitude <= 46 &&
    location.longitude >= 122 && location.longitude <= 154;
  if (!inJapan) return cacheJmaOverview(cache, key, null, noDataTtlSeconds);
  const locality = await resolveHeartRailsLocality(location.latitude, location.longitude, fetcher);
  const area = await resolveConfiguredArea(locality?.city ?? location.label, env, fetcher, locality?.prefecture);
  if (!area) return cacheJmaOverview(cache, key, null, noDataTtlSeconds);
  const overview = await getJmaOverview(area.officeCode, fetcher);
  const result = overview ? { version: 1 as const, overview: {
    area: overview.area, issued_at: overview.issuedAt, text: overview.text,
  } } : null;
  await cacheWeatherOffice(cache, requestUrl, scope, area.officeCode);
  return cacheJmaOverview(cache, key, result, result ? weatherTtlSeconds : noDataTtlSeconds);
}

async function cacheWeatherOffice(cache: Cache | undefined, requestUrl: string, scope: string, office: string | null) {
  if (cache) try {
    const key = new Request(new URL(`/__internal/weather/office/v2/${scope}`, requestUrl));
    await cache.put(key, new Response(JSON.stringify({ office }), {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${weatherTtlSeconds}` },
    }));
  } catch { /* Cache is an optimization. */ }
}

async function readWeatherOffice(cache: Cache | undefined, requestUrl: string, scope: string): Promise<string | null> {
  if (!cache) return null;
  try {
    const key = new Request(new URL(`/__internal/weather/office/v2/${scope}`, requestUrl));
    const response = await cache.match(key);
    const value = await response?.json() as unknown;
    return isRecord(value) && typeof value.office === "string" && /^\d{6}$/.test(value.office) ? value.office : null;
  } catch { return null; }
}

async function cacheJmaOverview(cache: Cache | undefined, key: Request, value: unknown, seconds: number) {
  if (cache) try {
    await cache.put(key, new Response(JSON.stringify(value), {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${seconds}` },
    }));
  } catch { /* Cache is an optimization. */ }
  return value;
}

function replayJmaOverview() {
  const now = isoSeconds(new Date().toISOString());
  return { version: 1 as const, overview: {
    area: "東京都", issued_at: now,
    text: "これはMirubaのリプレイ用サンプルです。\n\n気象庁の実際の予報ではありません。",
  } };
}

async function getJmaOverview(officeCode: string, fetcher: typeof fetch) {
  try {
    const url = new URL(`https://www.jma.go.jp/bosai/forecast/data/overview_forecast/${officeCode}.json`);
    const value = await fetchJson(url, fetcher, 48 * 1024);
    if (!isRecord(value) || typeof value.reportDatetime !== "string" ||
        !Number.isFinite(Date.parse(value.reportDatetime)) || typeof value.targetArea !== "string" ||
        typeof value.text !== "string" || !wellFormed(value.text) || value.text.length > 8192 ||
        new TextEncoder().encode(value.text).byteLength > 8192 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value.text)) return null;
    return { area: value.targetArea.slice(0, 100), issuedAt: isoSeconds(value.reportDatetime),
      text: value.text.replace(/\r\n?/gu, "\n") };
  } catch { return null; }
}

function unavailableDetailed(): DetailedWeatherResult {
  return { version: 1, status: "unavailable", location: null, current: null, hourly: [], daily: [], jma: null,
    metrics: emptyMetrics() };
}

function emptyMetrics(): WeatherMetrics {
  return { current: null, hourly: [], daily: [] };
}

function replayDetailedWeather(): DetailedWeatherResult {
  const now = new Date();
  const hour = new Date(now);
  hour.setMinutes(0, 0, 0);
  const daily = Array.from({ length: 5 }, (_, index) => {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() + index);
    return { date: date.toISOString().slice(0, 10), min_c: 16 + index, max_c: 23 + index,
      weather_code: index === 2 ? 61 : 1, precipitation_pct: index === 2 ? 70 : 10 };
  });
  const weather: WeatherResult = {
    version: 1,
    status: "ok",
    location: { label: "東京都 千代田区", observed_at: isoSeconds(now.toISOString()) },
    current: { temperature_c: 21, weather_code: 2, humidity_pct: 58 },
    hourly: Array.from({ length: 8 }, (_, index) => ({
      time: new Date(hour.getTime() + index * 3600000).toISOString().slice(0, 16),
      temperature_c: 21 + Math.round(index / 2), precipitation_pct: index > 4 ? 35 : 10, weather_code: 2,
    })),
    daily,
    jma: { area: "東京都 千代田区", issued_at: isoSeconds(now.toISOString()), forecast: "晴れ時々くもり" },
  };
  return { ...weather, metrics: {
    current: { wind_mps_x10: 24, wind_direction_deg: 90, gust_mps_x10: 38, feels_like_c: 22,
      pressure_hpa: 1013, precipitation_mm_x10: 0 },
    hourly: weather.hourly.map((item, index) => ({ time: item.time, humidity_pct: 58 + index % 4,
      wind_mps_x10: 20 + index * 2 })),
    daily: weather.daily.map((item, index) => ({ date: item.date, max_wind_mps_x10: 32 + index * 3 })),
  } };
}

export function locationOrigin(raw: string | undefined): URL | null {
  if (!raw || raw.length > 256) return null;
  try {
    const origin = new URL(raw);
    if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" ||
        origin.search || origin.hash) return null;
    return origin;
  } catch {
    return null;
  }
}

export async function readLocation(origin: URL, token: string, fetcher: typeof fetch = fetch): Promise<WeatherLocation | null> {
  try {
    const response = await fetcher(new URL("/v1/location", origin), {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6000), redirect: "manual",
    });
    const value = await readJson(response, 8192);
    if (!response.ok || !isRecord(value) || !finite(value.latitude, -90, 90) || !finite(value.longitude, -180, 180) ||
        !(typeof value.label === "string" || value.label === null) ||
        typeof value.observedAt !== "string" || !Number.isFinite(Date.parse(value.observedAt))) return null;
    return {
      latitude: value.latitude,
      longitude: value.longitude,
      label: typeof value.label === "string" && value.label.length <= 256 ? value.label : null,
      observedAt: new Date(value.observedAt).toISOString(),
    };
  } catch {
    return null;
  }
}

async function resolveConfiguredArea(label: string | null, env: Env, fetcher: typeof fetch, prefecture?: string) {
  if (env.JMA_OFFICE_CODE || env.JMA_AREA_CODE) {
    if (!env.JMA_OFFICE_CODE || !env.JMA_AREA_CODE) return null;
    return jmaAreaForCodes(env.JMA_OFFICE_CODE, env.JMA_AREA_CODE, fetcher);
  }
  return resolveJmaArea(label, fetcher, prefecture);
}

async function readOpenMeteo(location: WeatherLocation, fetcher: typeof fetch) {
  const url = new URL(openMeteoUrl);
  url.searchParams.set("latitude", roundedCoordinate(location.latitude));
  url.searchParams.set("longitude", roundedCoordinate(location.longitude));
  url.searchParams.set("timezone", "auto");
  url.searchParams.set("wind_speed_unit", "ms");
  url.searchParams.set("current", "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,apparent_temperature,pressure_msl,precipitation");
  url.searchParams.set("hourly", "temperature_2m,precipitation_probability,weather_code,relative_humidity_2m,wind_speed_10m");
  url.searchParams.set("forecast_hours", "8");
  url.searchParams.set("daily", "temperature_2m_min,temperature_2m_max,weather_code,precipitation_probability_max,wind_speed_10m_max");
  url.searchParams.set("forecast_days", "5");
  try {
    const value = await fetchJson(url, fetcher, maxProviderBytes);
    if (!isRecord(value) || !isRecord(value.current)) return null;
    const current = value.current;
    if (!finite(current.temperature_2m, -100, 100) || !finite(current.relative_humidity_2m, 0, 100) ||
        !integer(current.weather_code, 0, 99)) return null;
    return {
      current: { temperature_c: Math.round(current.temperature_2m),
        humidity_pct: Math.round(current.relative_humidity_2m), weather_code: current.weather_code },
      hourly: parseHourly(value.hourly),
      daily: parseDaily(value.daily),
      metrics: {
        current: metricCurrent(current),
        hourly: parseHourlyMetrics(value.hourly),
        daily: parseDailyMetrics(value.daily),
      } satisfies WeatherMetrics,
    };
  } catch {
    return null;
  }
}

function metricCurrent(value: Record<string, any>): NonNullable<WeatherMetrics["current"]> | null {
  const metrics = {
    wind_mps_x10: windX10(value.wind_speed_10m),
    wind_direction_deg: integer(value.wind_direction_10m, 0, 360) ? value.wind_direction_10m : null,
    gust_mps_x10: windX10(value.wind_gusts_10m),
    feels_like_c: finite(value.apparent_temperature, -100, 100) ? Math.round(value.apparent_temperature) : null,
    pressure_hpa: finite(value.pressure_msl, 0, 1200) ? Math.round(value.pressure_msl) : null,
    precipitation_mm_x10: scaledTenths(value.precipitation, 0, 500),
  };
  return Object.values(metrics).some((item) => item !== null) ? metrics : null;
}

function parseHourlyMetrics(raw: unknown): WeatherMetrics["hourly"] {
  if (!isRecord(raw) || !Array.isArray(raw.time)) return [];
  const rows: WeatherMetrics["hourly"] = [];
  for (let index = 0; index < raw.time.length && rows.length < 8; index++) {
    const time = raw.time[index];
    if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(time)) continue;
    const humidity = raw.relative_humidity_2m?.[index];
    const wind = raw.wind_speed_10m?.[index];
    rows.push({ time, humidity_pct: finite(humidity, 0, 100) ? Math.round(humidity) : null,
      wind_mps_x10: windX10(wind) });
  }
  return rows;
}

function parseDailyMetrics(raw: unknown): WeatherMetrics["daily"] {
  if (!isRecord(raw) || !Array.isArray(raw.time)) return [];
  const rows: WeatherMetrics["daily"] = [];
  for (let index = 0; index < raw.time.length && rows.length < 5; index++) {
    const date = raw.time[index];
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    rows.push({ date, max_wind_mps_x10: windX10(raw.wind_speed_10m_max?.[index]) });
  }
  return rows;
}

function windX10(value: unknown): number | null {
  return finite(value, 0, 200) ? Math.round(value * 10) : null;
}

function scaledTenths(value: unknown, minimum: number, maximum: number): number | null {
  return finite(value, minimum, maximum) ? Math.round(value * 10) : null;
}

function parseHourly(raw: unknown) {
  if (!isRecord(raw) || !Array.isArray(raw.time) || !Array.isArray(raw.temperature_2m) ||
      !Array.isArray(raw.precipitation_probability) || !Array.isArray(raw.weather_code)) return [];
  const rows = [];
  for (let index = 0; index < raw.time.length && rows.length < 8; index++) {
    const time = raw.time[index];
    const temperature = raw.temperature_2m[index];
    const probability = raw.precipitation_probability[index];
    const code = raw.weather_code[index];
    if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(time) ||
        !finite(temperature, -100, 100) || !finite(probability, 0, 100) || !integer(code, 0, 99)) continue;
    rows.push({ time, temperature_c: Math.round(temperature),
      precipitation_pct: Math.round(probability), weather_code: code });
  }
  return rows;
}

function parseDaily(raw: unknown) {
  if (!isRecord(raw) || !Array.isArray(raw.time) || !Array.isArray(raw.temperature_2m_min) ||
      !Array.isArray(raw.temperature_2m_max) || !Array.isArray(raw.weather_code) ||
      !Array.isArray(raw.precipitation_probability_max)) return [];
  const rows = [];
  for (let index = 0; index < raw.time.length && rows.length < 5; index++) {
    const date = raw.time[index];
    const minimum = raw.temperature_2m_min[index];
    const maximum = raw.temperature_2m_max[index];
    const code = raw.weather_code[index];
    const probability = raw.precipitation_probability_max[index];
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !finite(minimum, -100, 100) || !finite(maximum, -100, 100) || !integer(code, 0, 99) ||
        !finite(probability, 0, 100)) continue;
    rows.push({ date, min_c: Math.round(minimum), max_c: Math.round(maximum),
      weather_code: code, precipitation_pct: Math.round(probability) });
  }
  return rows;
}

async function readJma(officeCode: string, forecastAreaCode: string, fetcher: typeof fetch) {
  try {
    const value = await fetchJson(new URL(`${officeCode}.json`, jmaUrl), fetcher, maxProviderBytes);
    if (!Array.isArray(value)) return null;
    const report = value.find((entry) => isRecord(entry) && typeof entry.reportDatetime === "string" &&
      Array.isArray(entry.timeSeries));
    if (!isRecord(report) || typeof report.reportDatetime !== "string" ||
        !Number.isFinite(Date.parse(report.reportDatetime))) return null;
    for (const series of report.timeSeries) {
      if (!isRecord(series) || !Array.isArray(series.areas)) continue;
      const area = series.areas.find((candidate) => isRecord(candidate) && isRecord(candidate.area) &&
        candidate.area.code === forecastAreaCode);
      if (!isRecord(area) || !isRecord(area.area)) continue;
      const forecast = Array.isArray(area.weathers) && typeof area.weathers[0] === "string" ? area.weathers[0]
        : Array.isArray(area.weatherCodes) && typeof area.weatherCodes[0] === "string" ? area.weatherCodes[0]
        : null;
      if (!forecast || typeof area.area.name !== "string") continue;
      return { area: area.area.name.slice(0, 100), issued_at: isoSeconds(report.reportDatetime),
        forecast: forecast.replace(/\s+/gu, " ").trim().slice(0, 512) };
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchJson(url: URL, fetcher: typeof fetch, maximum: number): Promise<unknown> {
  const response = await fetcher(url, { headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(6000), redirect: "manual" });
  return readJson(response, maximum);
}

async function readJson(response: Response, maximum: number): Promise<unknown> {
  if (!response.ok) return null;
  const length = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(length) && length > maximum) return null;
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximum) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const text = new TextDecoder().decode(concat(chunks, total));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function concat(chunks: Uint8Array[], length: number): Uint8Array {
  const value = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    value.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return value;
}

async function cacheWeather(cache: Cache | undefined, key: Request, result: DetailedWeatherResult, seconds: number) {
  if (cache) {
    try {
      await cache.put(key, new Response(JSON.stringify(result), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${seconds}` },
      }));
    } catch {
      // The cache is an optimization. The validated response remains usable.
    }
  }
  return result;
}

function roundedCoordinate(value: number): string {
  return (Math.round(value * 100) / 100).toFixed(2);
}

function isoSeconds(value: string): string {
  return new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function finite(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function integer(value: unknown, minimum: number, maximum: number): value is number {
  return Number.isSafeInteger(value) && finite(value, minimum, maximum);
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function wellFormed(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}
