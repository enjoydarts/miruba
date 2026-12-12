import { loadBoard, replayNames } from "./board.ts";
import type { D1Database } from "./database.ts";
import type { Env } from "./env.ts";

const encoder = new TextEncoder();
const limit = 32768;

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
  if (entered.meta.changes) return "accepted";
  const active = await db.prepare(
    "SELECT 1 FROM devices WHERE token_sha256=? AND revoked_s IS NULL",
  ).bind(hash).first();
  return active ? "limited" : "unauthorized";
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
  if (path !== "/healthz" && path !== "/readyz" && path !== "/v1/board") {
    return failure(404, "not_found");
  }
  if (request.method !== "GET") {
    return failure(405, "method_not_allowed", { Allow: "GET" });
  }
  if (request.url.includes("?") || request.body !== null ||
      request.headers.has("Transfer-Encoding") ||
      (request.headers.get("Content-Length") !== null && request.headers.get("Content-Length") !== "0")) {
    return failure(400, "bad_request");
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
  try {
    cleanRateHistory(env.DB, now, ctx);
    if (!match) return await unauthorized(request, env.DB, now);
    const reservation = await reserveDevice(env.DB, match[1], now, firmware);
    if (reservation === "unauthorized") return await unauthorized(request, env.DB, now);
    if (reservation === "limited") return failure(429, "rate_limited", { "Retry-After": "60" });
  } catch {
    return failure(500, "internal");
  }
  try {
    const board = await loadBoard(env, now);
    return board ? json(board) : failure(503, "not_ready");
  } catch {
    return failure(503, "not_ready");
  }
}
