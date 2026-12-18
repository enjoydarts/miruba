import { favoriteQuote, loadBoard, replayNames } from "./board.ts";
import { addFavorite, favoriteDetails, favoriteItems, favoriteJobSymbol, getFavorite, readFavoriteCache, readFavoriteCaches, removeFavorite, searchFavorites } from "./favorites.ts";
import type { D1Database } from "./database.ts";
import type { Env } from "./env.ts";
import { getDetailedWeather, getWeather, getWeatherJmaOverview } from "./weather.ts";
import { getJmaChart, replayJmaChart } from "./jma-weather.ts";
import { getTraffic, getIncidents, getNearbyTraffic, getNearbyTrafficFull, getTrafficProfiles } from "./traffic.ts";

const encoder = new TextEncoder();
const limit = 32768;
const fullTrafficLimit = 4 * 1024 * 1024;

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const body = encoder.encode(JSON.stringify(value));
  if (body.byteLength > limit) return failure(500, "internal");
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store, no-transform",
      ...headers,
    },
  });
}

function fullTrafficJson(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const body = encoder.encode(JSON.stringify(value));
  if (body.byteLength > fullTrafficLimit) return failure(500, "internal");
  return new Response(body, { status, headers: { "Content-Type": "application/json",
    "Cache-Control": "private, no-store, no-transform", "Content-Length": String(body.byteLength), ...headers } });
}

function failure(status: number, code: string, headers?: Record<string, string>) {
  return json({ error: code }, status, headers);
}

async function digest(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

function hex(value: Uint8Array) {
  return Array.from(value, (part) => part.toString(16).padStart(2, "0")).join("");
}

async function unauthorized(request: Request, db: D1Database, now: number) {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const key = "ip:" + hex(await digest(ip.slice(0, 128)));
  const result = await db.prepare(
    `INSERT INTO request_limits (bucket_key, requested_ms, event_id)
     SELECT ?1, ?2, ?3 WHERE
       (SELECT count(*) FROM request_limits WHERE bucket_key=?1 AND requested_ms>?2-60000) < 30`,
  ).bind(key, now, crypto.randomUUID()).run();
  return result.meta.changes
    ? failure(401, "unauthorized")
    : failure(429, "rate_limited", { "Retry-After": "60" });
}

async function reserveDevice(db: D1Database, token: string, now: number, firmware: string | null) {
  const hash = await digest(token);
  const key = "device:" + hex(hash);
  const args = [key, now, crypto.randomUUID(), hash] as const;
  const reserve = db.prepare(
    `INSERT INTO request_limits (bucket_key, requested_ms, event_id)
     SELECT ?1, ?2, ?3
      WHERE EXISTS (SELECT 1 FROM devices WHERE token_sha256=?4 AND revoked_s IS NULL)
        AND (SELECT count(*) FROM request_limits WHERE bucket_key=?1 AND requested_ms>?2-60000) < 12
        AND (SELECT count(*) FROM request_limits WHERE bucket_key=?1 AND requested_ms>?2-1000) < 3`,
  ).bind(...args);
  const nowS = Math.floor(now / 1000);
  const touch = db.prepare(
    `UPDATE devices SET last_seen_s=?1, fw_version=?2
      WHERE token_sha256=?3 AND revoked_s IS NULL
        AND (last_seen_s IS NULL OR last_seen_s<=?1-300)
        AND EXISTS (SELECT 1 FROM request_limits WHERE bucket_key=?4 AND requested_ms=?5 AND event_id=?6)`,
  ).bind(nowS, firmware, hash, key, now, args[2]);
  const [entered] = await db.batch([reserve, touch]);
  if (entered.meta.changes) {
    const device = await db.prepare("SELECT device_id FROM devices WHERE token_sha256=? AND revoked_s IS NULL")
      .bind(hash).first<{ device_id: string }>();
    return device ? { status: "accepted" as const, deviceId: device.device_id } : { status: "unauthorized" as const };
  }
  const active = await db.prepare(
    "SELECT 1 FROM devices WHERE token_sha256=? AND revoked_s IS NULL",
  ).bind(hash).first();
  return active ? { status: "limited" as const } : { status: "unauthorized" as const };
}

function cleanRateHistory(db: D1Database, now: number, ctx: ExecutionContext) {
  // Expired rows do not affect reservations. Bound maintenance on the HTTP path.
  if (Math.random() < 0.02) {
    ctx.waitUntil(db.prepare("DELETE FROM request_limits WHERE requested_ms<=?")
      .bind(now - 60000).run().catch(() => undefined));
  }
}

export async function serve(request: Request, env: Env, ctx: ExecutionContext) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (["/healthz", "/readyz", "/v1/board"].includes(path) && request.method !== "GET") {
    return failure(405, "method_not_allowed", { Allow: "GET" });
  }
  const searchRoute = path === "/v1/tickers";
  const listRoute = path === "/v1/favorites";
  const summaryRoute = path === "/v1/favorites/summary";
  const weatherRoute = path === "/v1/weather";
  const weatherDetailedRoute = path === "/v1/weather/detailed";
  const weatherJmaRoute = path === "/v1/weather/jma";
  const weatherChartRoute = path === "/v1/weather/jma/chart";
  const trafficRoute = path === "/v1/traffic";
  const trafficIncidentsRoute = path === "/v1/traffic/incidents";
  const trafficNearbyRoute = path === "/v1/traffic/nearby";
  const trafficNearbyFullRoute = path === "/v1/traffic/nearby/full";
  const trafficProfilesRoute = path === "/v1/traffic/profiles";
  const trafficDataRoute = trafficRoute || trafficIncidentsRoute;
  const favoriteMatch = /^\/v1\/favorites\/([^/]+)$/.exec(path);
  if (path !== "/healthz" && path !== "/readyz" && path !== "/v1/board" &&
      !searchRoute && !listRoute && !summaryRoute && !weatherRoute && !weatherDetailedRoute && !weatherJmaRoute && !weatherChartRoute &&
      !trafficDataRoute && !trafficNearbyRoute && !trafficNearbyFullRoute && !trafficProfilesRoute && !favoriteMatch) {
    return failure(404, "not_found");
  }
  const allowedMethod = path === "/v1/board" || searchRoute || listRoute || summaryRoute || weatherRoute || weatherDetailedRoute || weatherJmaRoute || weatherChartRoute ||
    trafficDataRoute || trafficNearbyRoute || trafficNearbyFullRoute || trafficProfilesRoute ? "GET" : null;
  if (allowedMethod && request.method !== allowedMethod && !(favoriteMatch && !summaryRoute && ["PUT", "DELETE"].includes(request.method))) {
    return failure(405, "method_not_allowed", { Allow: allowedMethod });
  }
  if (favoriteMatch && !summaryRoute && !["GET", "PUT", "DELETE"].includes(request.method)) {
    return failure(405, "method_not_allowed", { Allow: "GET, PUT, DELETE" });
  }
  const queryKeys = [...url.searchParams.keys()];
  const trafficProfile = trafficDataRoute ? url.searchParams.get("profile") : null;
  const invalidTrafficQuery = trafficDataRoute && url.href.includes("?") &&
    (queryKeys.length !== 1 || queryKeys[0] !== "profile" || !trafficProfile || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(trafficProfile));
  const allowsEmptyBody = !!favoriteMatch && ["PUT", "DELETE"].includes(request.method);
  if ((request.body !== null && !allowsEmptyBody) ||
      request.headers.has("Transfer-Encoding") ||
      (request.headers.get("Content-Length") !== null && request.headers.get("Content-Length") !== "0") ||
      (["/healthz", "/readyz", "/v1/board"].includes(path) && request.url.includes("?")) ||
      (!searchRoute && !trafficDataRoute && queryKeys.length > 0) || invalidTrafficQuery ||
      ((trafficProfilesRoute || trafficNearbyRoute || trafficNearbyFullRoute) && url.href.includes("?")) ||
      (searchRoute && (queryKeys.length !== 1 || queryKeys[0] !== "q" || !url.searchParams.get("q")))) {
    return failure(400, "bad_request");
  }
  if (request.body !== null && allowsEmptyBody) {
    const reader = request.body.getReader();
    const chunk = await reader.read();
    if (!chunk.done) return failure(400, "bad_request");
  }
  if (path === "/healthz") return json({ status: "ok" });

  const now = Date.now();
  if (path === "/readyz") {
    try {
      const schema = await env.DB.prepare("SELECT singleton FROM board_state WHERE singleton=1").first();
      if (!schema || !replayNames.has(env.MARKET_REPLAY ?? "tokyo") ||
          !await loadBoard(env, now)) return failure(503, "not_ready");
      return json({ status: "ok" });
    } catch {
      return failure(503, "not_ready");
    }
  }

  const authorization = request.headers.get("Authorization");
  const firmware = request.headers.get("X-Tab5-Firmware");
  if (authorization?.includes(",") || (firmware !== null && !/^[a-zA-Z0-9._+\-]{1,40}$/.test(firmware))) {
    return failure(400, "bad_request");
  }
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
  let deviceId: string | null = null;
  try {
    cleanRateHistory(env.DB, now, ctx);
    if (!match) return await unauthorized(request, env.DB, now);
    const reservation = await reserveDevice(env.DB, match[1], now, firmware);
    if (reservation.status === "unauthorized") return await unauthorized(request, env.DB, now);
    if (reservation.status === "limited") return failure(429, "rate_limited", { "Retry-After": "60" });
    deviceId = reservation.deviceId;
  } catch {
    return failure(500, "internal");
  }
  try {
    const nowS = Math.floor(now / 1000);
    if (!deviceId) return failure(500, "internal");

    if (trafficDataRoute || trafficNearbyRoute || trafficNearbyFullRoute || trafficProfilesRoute) {
      const result = trafficRoute ? await getTraffic(env, deviceId, nowS, trafficProfile ?? undefined) :
        trafficIncidentsRoute ? await getIncidents(env, deviceId, nowS, trafficProfile ?? undefined) :
        trafficNearbyFullRoute ? await getNearbyTrafficFull(env, deviceId, nowS) :
        trafficNearbyRoute ? await getNearbyTraffic(env, deviceId, nowS) : await getTrafficProfiles(env, deviceId);
      const send = trafficNearbyFullRoute ? fullTrafficJson : json;
      return send(result.body, result.status,
        result.retryAfter === undefined ? {} : { "Retry-After": String(result.retryAfter) });
    }

    if (searchRoute) {
      const query = url.searchParams.get("q")!;
      if (query.trim().length > 48) return failure(400, "bad_query");
      return json({ items: await searchFavorites(env, env.DB, query, nowS) });
    }
    if (listRoute) return json({ items: await favoriteItems(env.DB, deviceId) });
    if (summaryRoute) {
      const items = await favoriteDetails(env.DB, deviceId);
      const caches = env.MARKET_MODE === "live" ? await readFavoriteCaches(env.DB, items) : new Map();
      return json({ items: items.map((item) => {
        const cache = caches.get(favoriteJobSymbol(item.ticker));
        const result = favoriteQuote(cache ?? { bars: [], quotes: [], states: [] }, item, now, env,
          env.MARKET_MODE !== "live");
        return { ticker: item.ticker, name: item.name, price_e4: result.price_e4,
          change_bp: result.change_bp, kind: result.kind, quality: result.quality,
          day: result.day, as_of: result.as_of };
      }) });
    }
    if (weatherRoute) return json(await getWeather(request.url, env, deviceId));
    if (weatherDetailedRoute) return json(await getDetailedWeather(request.url, env, deviceId));
    if (weatherJmaRoute) {
      const result = await getWeatherJmaOverview(request.url, env, deviceId);
      return json(result ?? { version: 1, overview: null });
    }
    if (weatherChartRoute) {
      if (env.MARKET_MODE === "live" && (!env.WEATHER_DEVICE_ID || deviceId !== env.WEATHER_DEVICE_ID)) {
        return failure(503, "weather_unavailable");
      }
      const chart = env.MARKET_MODE === "live" ? await getJmaChart(request.url) : replayJmaChart();
      if (!chart) return failure(503, "weather_unavailable");
      return new Response(chart.bytes, { headers: {
        "Content-Type": "image/png", "Content-Length": String(chart.bytes.byteLength),
        "Cache-Control": "private, no-store, no-transform", "X-JMA-Observed-At": chart.observedAt,
      } });
    }
    if (favoriteMatch) {
      let ticker: string;
      try { ticker = decodeURIComponent(favoriteMatch[1]).toUpperCase(); }
      catch { return failure(400, "bad_ticker"); }
      if (!/^[A-Z0-9][A-Z0-9._-]{0,31}\.[A-Z0-9]{2,8}$/.test(ticker)) return failure(400, "bad_ticker");
      if (request.method === "PUT") {
        const added = await addFavorite(env.DB, deviceId, ticker, nowS, env.MARKET_MODE !== "live");
        if (added === "unknown") return failure(404, "unknown_ticker");
        if (added === "full") return failure(409, "favorites_full");
        return json({ items: await favoriteItems(env.DB, deviceId) });
      }
      if (request.method === "DELETE") {
        await removeFavorite(env.DB, deviceId, ticker);
        return json({ items: await favoriteItems(env.DB, deviceId) });
      }
      const favorite = await getFavorite(env.DB, deviceId, ticker);
      if (!favorite) return failure(404, "unknown_ticker");
      const cache = env.MARKET_MODE === "live" ? await readFavoriteCache(env.DB, favoriteJobSymbol(ticker)) : null;
      const quote = favoriteQuote(cache ?? { bars: [], quotes: [], states: [] }, favorite, now, env, env.MARKET_MODE !== "live");
      return json({ ticker, name: favorite.name, quote });
    }
    const board = await loadBoard(env, now);
    return board ? json(board) : failure(503, "not_ready");
  } catch {
    return failure(503, "not_ready");
  }
}
