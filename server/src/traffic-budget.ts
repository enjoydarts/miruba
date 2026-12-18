import type { D1Database } from "./database.ts";

export type TrafficApi = "routing" | "incidents";
export type Reservation = { kind: "reserved"; used: number; rowsRead?: number; rowsWritten?: number; durationMs?: number } |
  { kind: "duplicate" | "limited" | "cooldown" | "qps"; nextS: number | null };

const daySeconds = 86400;
const rollingDays = 31;

function windowStart(nowS: number): number {
  // Include the entire UTC day containing the start of the 31-day interval.
  // This is conservative even when the provider's billing boundary is unknown.
  return Math.floor(nowS / daySeconds) * daySeconds - rollingDays * daySeconds;
}

async function rollingUsage(db: D1Database, api: TrafficApi, nowS: number) {
  return await db.prepare(`SELECT COALESCE(SUM(reserved),0) AS used, MIN(day_s) AS oldest
    FROM traffic_budget_day WHERE api=? AND day_s BETWEEN ? AND ?`)
    .bind(api, windowStart(nowS), Math.floor(nowS / daySeconds) * daySeconds)
    .first<{ used: number; oldest: number | null }>();
}

/** The single conditional INSERT and its trigger are atomic across isolates. */
export async function reserveTrafficRequest(db: D1Database, api: TrafficApi, target: string, nowS: number,
  budget: number, intervalS: number): Promise<Reservation> {
  if (!Number.isSafeInteger(nowS) || !Number.isSafeInteger(budget) || budget <= 0 ||
      !Number.isSafeInteger(intervalS) || intervalS < 900) return { kind: "limited", nextS: null };
  const dayS = Math.floor(nowS / daySeconds) * daySeconds;
  const slotS = Math.floor(nowS / intervalS) * intervalS;
  const month = new Date(nowS * 1000).toISOString().slice(0, 7);
  const result = await db.prepare(`
    INSERT INTO traffic_dispatch(api,target_id,slot_s,reserved_s)
    SELECT ?1,?2,?3,?4
    WHERE NOT EXISTS(SELECT 1 FROM traffic_dispatch WHERE api=?1 AND target_id=?2 AND reserved_s>?4-?5)
      AND NOT EXISTS(SELECT 1 FROM traffic_cooldown WHERE api=?1 AND (disabled=1 OR retry_after_s>?4))
      AND NOT EXISTS(SELECT 1 FROM traffic_global_qps WHERE api=?1 AND second_s>=?4-1)
      AND COALESCE((SELECT SUM(reserved) FROM traffic_budget_day WHERE api=?1 AND day_s BETWEEN ?6 AND ?7),0)<?8
      AND COALESCE((SELECT reserved FROM traffic_budget_monthly WHERE api=?1 AND billing_month=?9),0)<?8
    ON CONFLICT(api,target_id,slot_s) DO NOTHING
    RETURNING 1 AS accepted
  `).bind(api, target, slotS, nowS, intervalS, windowStart(nowS), dayS, budget, month)
    .run();
  const used = await rollingUsage(db, api, nowS);
  if (result.meta.changes) return { kind: "reserved", used: used?.used ?? 1,
    rowsRead: result.meta.rows_read, rowsWritten: result.meta.rows_written, durationMs: result.meta.duration };

  const cooldown = await db.prepare("SELECT retry_after_s,disabled FROM traffic_cooldown WHERE api=?")
    .bind(api).first<{ retry_after_s: number; disabled: number }>();
  if (cooldown && (cooldown.disabled || cooldown.retry_after_s > nowS))
    return { kind: "cooldown", nextS: cooldown.disabled ? null : cooldown.retry_after_s };

  const last = await db.prepare("SELECT reserved_s FROM traffic_dispatch WHERE api=? AND target_id=? ORDER BY reserved_s DESC LIMIT 1")
    .bind(api, target).first<{ reserved_s: number }>();
  if (last && last.reserved_s + intervalS > nowS)
    return { kind: "duplicate", nextS: last.reserved_s + intervalS };
  if ((used?.used ?? 0) >= budget) return { kind: "limited",
    nextS: used?.oldest == null ? null : used.oldest + (rollingDays + 1) * daySeconds };
  const monthly = await db.prepare("SELECT reserved FROM traffic_budget_monthly WHERE api=? AND billing_month=?")
    .bind(api, month).first<{ reserved: number }>();
  if ((monthly?.reserved ?? 0) >= budget) return { kind: "limited", nextS: dayS + daySeconds };
  const lastQps = await db.prepare("SELECT second_s FROM traffic_global_qps WHERE api=? ORDER BY second_s DESC LIMIT 1")
    .bind(api).first<{ second_s: number }>();
  return { kind: "qps", nextS: Math.max(nowS + 1, (lastQps?.second_s ?? nowS) + 2) };
}

export async function setTrafficCooldown(db: D1Database, api: TrafficApi, untilS: number, disabled = false): Promise<void> {
  await db.prepare(`INSERT INTO traffic_cooldown(api,retry_after_s,disabled) VALUES(?,?,?)
    ON CONFLICT(api) DO UPDATE SET retry_after_s=MAX(retry_after_s,excluded.retry_after_s),
    disabled=MAX(disabled,excluded.disabled)`).bind(api, untilS, Number(disabled)).run();
}

export async function clearTrafficDisabled(db: D1Database, api: TrafficApi): Promise<void> {
  await db.prepare("DELETE FROM traffic_cooldown WHERE api=? AND disabled=1").bind(api).run();
}

export async function pruneTrafficMetadata(db: D1Database, nowS: number): Promise<void> {
  const oldestMonth = new Date((nowS - 93 * daySeconds) * 1000).toISOString().slice(0, 7);
  await db.batch([
    db.prepare(`DELETE FROM traffic_dispatch WHERE (api,target_id,slot_s) IN
      (SELECT api,target_id,slot_s FROM traffic_dispatch WHERE reserved_s<=? ORDER BY reserved_s LIMIT 128)`)
      .bind(nowS - 32 * daySeconds),
    db.prepare("DELETE FROM traffic_budget_day WHERE day_s<?").bind(windowStart(nowS) - daySeconds),
    db.prepare("DELETE FROM traffic_budget_monthly WHERE billing_month<?").bind(oldestMonth),
    db.prepare(`DELETE FROM traffic_global_qps WHERE (api,second_s) IN
      (SELECT api,second_s FROM traffic_global_qps WHERE second_s<? ORDER BY second_s LIMIT 128)`).bind(nowS - 60),
    db.prepare("DELETE FROM traffic_cooldown WHERE disabled=0 AND retry_after_s<=?").bind(nowS),
  ]);
}

export async function trafficBudgetStatus(db: D1Database, nowS: number, routeLimit = 0, incidentLimit = 0) {
  const month = new Date(nowS * 1000).toISOString().slice(0, 7);
  const summary = async (api: TrafficApi, limit: number) => {
    const [rolling, monthly, cooldown] = await Promise.all([
      rollingUsage(db, api, nowS),
      db.prepare("SELECT reserved FROM traffic_budget_monthly WHERE api=? AND billing_month=?")
        .bind(api, month).first<{ reserved: number }>(),
      db.prepare("SELECT disabled,retry_after_s FROM traffic_cooldown WHERE api=?")
        .bind(api).first<{ disabled: number; retry_after_s: number }>(),
    ]);
    const used = rolling?.used ?? 0;
    const percent = limit > 0 ? Math.floor(used * 100 / limit) : 0;
    return { used, monthly: monthly?.reserved ?? 0, limit, percent,
      permanently_paused: !!cooldown?.disabled, retry_after_s: cooldown?.retry_after_s ?? null };
  };
  const [routing, incidents] = await Promise.all([summary("routing", routeLimit), summary("incidents", incidentLimit)]);
  return { window_seconds: rollingDays * daySeconds, billing_month_utc: month, apis: { routing, incidents } };
}
