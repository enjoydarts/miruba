import type { Env } from "./env.ts";
import { jmaAreaForCodes, resolveHeartRailsLocality, resolveJmaArea } from "./weather-location.ts";

const openMeteoUrl = "https://api.open-meteo.com/v1/forecast";
const jmaUrl = "https://www.jma.go.jp/bosai/forecast/data/forecast/";
const weatherTtlSeconds = 600;
const noDataTtlSeconds = 120;
const maxProviderBytes = 64 * 1024;

interface WeatherLocation {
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

/** Called only after the standard device authentication and request quota check. */
export async function getWeather(requestUrl: string, env: Env, deviceId: string, fetcher: typeof fetch = fetch): Promise<WeatherResult> {
  if (env.MARKET_MODE !== "live") return replayWeather();
  if (!env.WEATHER_DEVICE_ID || deviceId !== env.WEATHER_DEVICE_ID) return unavailable();

  const cacheKey = new Request(new URL(`/__internal/weather/v3/${encodeURIComponent(deviceId)}`, requestUrl));
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) return await cached.json() as WeatherResult;
    } catch {
      // A cache miss must not prevent weather data from being served.
    }
  }

  const origin = locationOrigin(env.VISTINK_LOCATION_ORIGIN);
  if (!origin || !env.VISTINK_LOCATION_READ_TOKEN) return unavailable();

  const location = await readLocation(origin, env.VISTINK_LOCATION_READ_TOKEN, fetcher);
  if (!location || Date.now() - Date.parse(location.observedAt) > 24 * 60 * 60 * 1000 ||
      Date.parse(location.observedAt) > Date.now() + 5 * 60 * 1000) {
    return cacheWeather(cache, cacheKey, unavailable(), noDataTtlSeconds);
  }

  const inJapan = location.latitude >= 24 && location.latitude <= 46 &&
    location.longitude >= 122 && location.longitude <= 154;
  const [point, locality] = await Promise.all([
    readOpenMeteo(location, fetcher),
    inJapan ? resolveHeartRailsLocality(location.latitude, location.longitude, fetcher) : null,
  ]);
  const heartRailsLabel = locality ? `${locality.prefecture} ${locality.city}` : null;
  const area = inJapan ? await resolveConfiguredArea(locality?.city ?? location.label, env, fetcher, locality?.prefecture) : null;
  const jma = area ? await readJma(area.officeCode, area.forecastAreaCode, fetcher) : null;
  const result: WeatherResult = {
    version: 1,
    status: point && jma ? "ok" : point || jma ? "partial" : "unavailable",
    location: { label: heartRailsLabel ?? area?.locality ?? null, observed_at: isoSeconds(location.observedAt) },
    current: point?.current ?? null,
    hourly: point?.hourly ?? [],
    daily: point?.daily ?? [],
    jma,
  };
  return cacheWeather(cache, cacheKey, result,
    result.status === "unavailable" ? noDataTtlSeconds : weatherTtlSeconds);
}

function unavailable(): WeatherResult {
  return { version: 1, status: "unavailable", location: null, current: null, hourly: [], daily: [], jma: null };
}

function replayWeather(): WeatherResult {
  const now = new Date();
  const hour = new Date(now);
  hour.setMinutes(0, 0, 0);
  const daily = Array.from({ length: 5 }, (_, index) => {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() + index);
    return { date: date.toISOString().slice(0, 10), min_c: 16 + index, max_c: 23 + index,
      weather_code: index === 2 ? 61 : 1, precipitation_pct: index === 2 ? 70 : 10 };
  });
  return {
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
}

function locationOrigin(raw: string | undefined): URL | null {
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

async function readLocation(origin: URL, token: string, fetcher: typeof fetch): Promise<WeatherLocation | null> {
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
  url.searchParams.set("current", "temperature_2m,relative_humidity_2m,weather_code");
  url.searchParams.set("hourly", "temperature_2m,precipitation_probability,weather_code");
  url.searchParams.set("forecast_hours", "8");
  url.searchParams.set("daily", "temperature_2m_min,temperature_2m_max,weather_code,precipitation_probability_max");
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
    };
  } catch {
    return null;
  }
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

async function cacheWeather(cache: Cache | undefined, key: Request, result: WeatherResult, seconds: number) {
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
