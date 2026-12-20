import { createHash, randomBytes, randomUUID } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { replayNames } from "../src/board.ts";
import { runScheduled, planScheduledJobs } from "../src/scheduler.ts";
import type { Env } from "../src/env.ts";
import { resolve } from "node:path";

import type { D1Database } from "../src/database.ts";
import { LIVE_LOCAL_ID, REPLAY_ID, withLocalD1 } from "./local-d1.ts";
import type { Mode } from "./local-d1.ts";
import { trafficConfigStatus } from "../src/traffic.ts";
import { clearTrafficDisabled, trafficBudgetStatus } from "../src/traffic-budget.ts";

type Args = { positional: string[]; options: Map<string, string | true> };

function parse(argv: string[]): Args {
  const positional: string[] = [], options = new Map<string, string | true>();
  const accepted = new Set(["help", "mode", "label", "id", "dry-run", "due", "output", "api"]);
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i]!;
    if (!value.startsWith("--")) { positional.push(value); continue; }
    const [key, inline] = value.slice(2).split("=", 2);
    if (!accepted.has(key)) fail("Unsupported admin option; use --help for local commands");
    if (inline !== undefined) options.set(key!, inline);
    else if (argv[i + 1] && !argv[i + 1]!.startsWith("--")) options.set(key!, argv[++i]!);
    else options.set(key!, true);
  }
  return { positional, options };
}
function fail(message: string): never { throw new Error(message); }
function modeFrom(args: Args): Mode {
  const mode = args.options.get("mode") ?? "replay";
  if (mode !== "replay" && mode !== "live") fail("--mode must be replay or live");
  return mode;
}

function localConfig(mode: Mode) {
  const config = {
    MARKET_REPLAY: process.env.MARKET_REPLAY ?? "tokyo",
    MARKET_SCHEDULE: process.env.MARKET_SCHEDULE ?? "daily",
    MARKET_EXTRA_US: process.env.MARKET_EXTRA_US ?? "false",
    MARKET_COLLECTION_PAUSED: process.env.MARKET_COLLECTION_PAUSED ?? "true",
    MARKET_EOD_UNITS_DAY: process.env.MARKET_EOD_UNITS_DAY ?? "0",
    MARKET_JQ_REQUESTS_DAY: process.env.MARKET_JQ_REQUESTS_DAY ?? "0",
    EODHD_API_TOKEN: process.env.EODHD_API_TOKEN,
    JQUANTS_API_KEY: process.env.JQUANTS_API_KEY,
  };
  if (mode === "replay" && !replayNames.has(config.MARKET_REPLAY)) fail("MARKET_REPLAY must name a known fixture");
  if (!["daily", "active"].includes(config.MARKET_SCHEDULE)) fail("MARKET_SCHEDULE must be daily or active");
  for (const name of ["MARKET_EXTRA_US", "MARKET_COLLECTION_PAUSED"] as const) {
    if (!["true", "false"].includes(config[name])) fail(`${name} must be true or false`);
  }
  for (const name of ["MARKET_EOD_UNITS_DAY", "MARKET_JQ_REQUESTS_DAY"] as const) {
    if (!/^\d+$/.test(config[name]) || !Number.isSafeInteger(Number(config[name]))) fail(`${name} must be a non-negative integer`);
  }
  if (mode === "live" && config.MARKET_COLLECTION_PAUSED === "false") {
    if (!config.EODHD_API_TOKEN || Number(config.MARKET_EOD_UNITS_DAY) === 0) {
      fail("Active live collection requires EODHD_API_TOKEN and a positive MARKET_EOD_UNITS_DAY");
    }
    if (Number(config.MARKET_JQ_REQUESTS_DAY) > 0 && !config.JQUANTS_API_KEY) fail("A positive MARKET_JQ_REQUESTS_DAY requires JQUANTS_API_KEY");
  }
  return config;
}

function localTrafficConfig(mode: Mode): Omit<Env, "DB"> {
  return {
    MARKET_MODE: mode,
    TRAFFIC_ENABLED: mode === "live" ? process.env.TRAFFIC_ENABLED ?? "false" : "false",
    TRAFFIC_DEVICE_ID: process.env.TRAFFIC_DEVICE_ID,
    TRAFFIC_DEVICE_IDS: process.env.TRAFFIC_DEVICE_IDS,
    TRAFFIC_LICENSE_CONFIRMED: process.env.TRAFFIC_LICENSE_CONFIRMED ?? "false",
    TOMTOM_API_KEY: process.env.TOMTOM_API_KEY,
    TRAFFIC_ATTRIBUTION: process.env.TRAFFIC_ATTRIBUTION,
    TRAFFIC_PROFILE: process.env.TRAFFIC_PROFILE ?? "kanto",
    TRAFFIC_ROUTE_INTERVAL_S: process.env.TRAFFIC_ROUTE_INTERVAL_S ?? "900",
    TRAFFIC_INCIDENTS_ENABLED: process.env.TRAFFIC_INCIDENTS_ENABLED ?? "false",
    TRAFFIC_INCIDENT_INTERVAL_S: process.env.TRAFFIC_INCIDENT_INTERVAL_S ?? "1800",
    TRAFFIC_INCIDENT_15M_CONFIRMED: process.env.TRAFFIC_INCIDENT_15M_CONFIRMED ?? "false",
    TRAFFIC_ROUTING_MONTHLY_LIMIT: process.env.TRAFFIC_ROUTING_MONTHLY_LIMIT ?? "0",
    TRAFFIC_INCIDENT_MONTHLY_LIMIT: process.env.TRAFFIC_INCIDENT_MONTHLY_LIMIT ?? "0",
    TRAFFIC_DISPLAY_MAX_AGE_S: process.env.TRAFFIC_DISPLAY_MAX_AGE_S,
    TRAFFIC_KEEP_LAST_DISPLAY: process.env.TRAFFIC_KEEP_LAST_DISPLAY ?? "false",
    TRAFFIC_REPLAY: process.env.TRAFFIC_REPLAY ?? "mixed",
    TRAFFIC_LOCATION_MODE: process.env.TRAFFIC_LOCATION_MODE ?? "nearby",
    TRAFFIC_NEARBY_RADIUS_KM: process.env.TRAFFIC_NEARBY_RADIUS_KM ?? "30",
    TRAFFIC_LOCATION_MAX_AGE_S: process.env.TRAFFIC_LOCATION_MAX_AGE_S ?? "0",
    VISTINK_LOCATION_ORIGIN: process.env.VISTINK_LOCATION_ORIGIN,
    VISTINK_LOCATION_READ_TOKEN: process.env.VISTINK_LOCATION_READ_TOKEN,
  };
}
function usage(): never {
  console.log(`Miruba local admin (never targets remote resources)

Usage:
  npm run admin -- check-config [--mode replay|live]
  npm run admin -- devices add --label LABEL [--mode replay|live]
  npm run admin -- devices prepare --label LABEL --output PATH
  npm run admin -- devices list [--mode replay|live]
  npm run admin -- devices revoke --id DEVICE_ID [--mode replay|live]
  npm run admin -- sync --dry-run [--mode replay|live]
  npm run admin -- sync --due --mode live
  npm run admin -- status [--mode replay|live]
  npm run admin -- traffic resume --api routing|incidents --mode live

Live mode here means the local live simulation only. Remote D1 is never selected by this tool.`);
  process.exit(0);
}

async function requireSchema(db: D1Database, mode: Mode): Promise<void> {
  const result = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='devices'").first<{ name: string }>();
  const id = mode === "replay" ? REPLAY_ID : LIVE_LOCAL_ID;
  if (!result) fail(`Local D1 is not migrated. From server/, run: cf d1 migrations apply ${id} --local --mode ${mode} --dir migrations`);
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  if (args.options.has("help") || args.positional.length === 0) usage();
  const [command, subcommand] = args.positional;
  const mode = modeFrom(args);
  // The local live secret file is ignored by Git and is not loaded for replay commands.
  if (mode === "live" && ["check-config", "status"].includes(command ?? "")) {
    const localSecrets = resolve(".dev.vars.live");
    if (existsSync(localSecrets)) process.loadEnvFile(localSecrets);
  }
  if (command === "devices" && subcommand === "prepare") {
    const label = args.options.get("label"), output = args.options.get("output");
    if (typeof label !== "string" || !label.trim() || label.length > 80) fail("devices prepare requires --label with 1-80 characters");
    if (typeof output !== "string" || !output.trim()) fail("devices prepare requires --output PATH");
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
    const id = randomUUID(), issuedS = Math.floor(Date.now() / 1000);
    const sql = `-- Miruba device registration; token is stored as SHA-256 only.\n` +
      `INSERT INTO devices(device_id,label,token_sha256,issued_s) VALUES(` +
      `${sqlText(id)},${sqlText(label.trim())},X'${tokenHash}',${issuedS});\n`;
    const destination = resolve(output);
    let created = false;
    try {
      const file = await open(destination, "wx", 0o600);
      created = true;
      try { await file.chmod(0o600); await file.writeFile(sql, { encoding: "utf8" }); await file.sync(); }
      finally { await file.close(); }
    } catch (error) {
      if (created) await unlink(destination).catch(() => undefined);
      fail(`Could not securely create ${destination}; choose a new private output path (${error instanceof Error ? error.message : "write failed"})`);
    }
    console.error(`Device ID: ${id}`);
    console.error(`Prepared SQL: ${destination} (mode 0600; exclusive create)`);
    console.log(token);
    return;
  }
  if (command === "sync") {
    if (args.options.has("dry-run") && args.options.has("due")) fail("Choose one of --dry-run or --due");
    const config = localConfig(mode);
    if (args.options.has("dry-run")) {
      const now = Date.now(), jobs = planScheduledJobs(now, config.MARKET_SCHEDULE, config.MARKET_EXTRA_US === "true");
      console.log(JSON.stringify({ mode, at: new Date(now).toISOString(), plannedJobs: jobs, upstreamRequests: 0 }, null, 2));
      return;
    }
    if (!args.options.has("due")) fail("sync requires --dry-run or --due");
    if (mode !== "live") fail("sync --due requires --mode live; this only runs against the local live D1 simulation");
    if (config.MARKET_COLLECTION_PAUSED !== "false") fail("Collection is paused; set MARKET_COLLECTION_PAUSED=false for an intentional local live sync");
    await withLocalD1(mode, async db => {
      await requireSchema(db, mode);
      const env: Env = {
        DB: db,
        MARKET_MODE: "live",
        ...config,
      };
      const result = await runScheduled(env, Date.now());
      console.log(JSON.stringify(result, null, 2));
    });
    return;
  }
  await withLocalD1(mode, async db => {
    await requireSchema(db, mode);
    if (command === "traffic" && subcommand === "resume") {
      const api = args.options.get("api");
      if (mode !== "live" || (api !== "routing" && api !== "incidents"))
        fail("Traffic resume requires --mode live (local) and --api routing|incidents");
      await clearTrafficDisabled(db, api);
      console.log(JSON.stringify({ mode, target: "local", api, resumed: true }));
      return;
    }
    if (command === "check-config") {
      const config = localConfig(mode);
      const traffic = trafficConfigStatus(localTrafficConfig(mode));
      if (!traffic.valid) fail(`Traffic configuration is invalid: ${traffic.reason ?? "check traffic settings"}`);
      console.log(JSON.stringify({ ok: true, mode, target: "local", d1: "migrated", marketSchedule: config.MARKET_SCHEDULE, traffic, secretsPresent: mode === "live" ? { EODHD_API_TOKEN: !!config.EODHD_API_TOKEN, JQUANTS_API_KEY: !!config.JQUANTS_API_KEY, TOMTOM_API_KEY: !!process.env.TOMTOM_API_KEY } : {} }, null, 2));
      return;
    }
    if (command === "devices" && subcommand === "add") {
      const label = args.options.get("label");
      if (typeof label !== "string" || !label.trim() || label.length > 80) fail("devices add requires --label with 1-80 characters");
      const token = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token, "utf8").digest();
      const id = randomUUID(), now = Math.floor(Date.now() / 1000);
      await db.prepare("INSERT INTO devices(device_id,label,token_sha256,issued_s) VALUES(?,?,?,?)")
        .bind(id, label.trim(), tokenHash, now).run();
      console.error(`Device ID: ${id}`);
      console.log(token);
      return;
    }
    if (command === "devices" && subcommand === "list") {
      const rows = await db.prepare("SELECT device_id,label,issued_s,revoked_s,last_seen_s,fw_version FROM devices ORDER BY issued_s DESC").all();
      console.log(JSON.stringify(rows.results, null, 2));
      return;
    }
    if (command === "devices" && subcommand === "revoke") {
      const id = args.options.get("id");
      if (typeof id !== "string" || !id) fail("devices revoke requires --id DEVICE_ID");
      const result = await db.prepare("UPDATE devices SET revoked_s=COALESCE(revoked_s,?) WHERE device_id=?")
        .bind(Math.floor(Date.now() / 1000), id).run();
      if (result.meta.changes !== 1) fail("device not found");
      console.log(JSON.stringify({ deviceId: id, revoked: true }, null, 2));
      return;
    }
    if (command === "status") {
      const trafficConfig = localTrafficConfig(mode);
      const [devices, board, budget, ingest, trafficBudget] = await Promise.all([
        db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN revoked_s IS NULL THEN 1 ELSE 0 END) AS active FROM devices").first(),
        db.prepare("SELECT generation,generated_s FROM board_state WHERE singleton=1").first(),
        db.prepare("SELECT provider,day_utc,used FROM budget ORDER BY day_utc DESC,provider").all(),
        db.prepare("SELECT provider,dataset,symbol,last_try_s,last_ok_s,next_try_s,failures,error_code FROM ingest_state ORDER BY provider,dataset,symbol").all(),
        trafficBudgetStatus(db, Math.floor(Date.now() / 1000), Number(trafficConfig.TRAFFIC_ROUTING_MONTHLY_LIMIT), Number(trafficConfig.TRAFFIC_INCIDENT_MONTHLY_LIMIT)),
      ]);
      console.log(JSON.stringify({ mode, target: "local", devices, board, budget: budget.results, ingest: ingest.results,
        traffic: { configuration: trafficConfigStatus(trafficConfig), budget: trafficBudget } }, null, 2));
      return;
    }
    fail("unknown admin command; run npm run admin -- --help");
  });
}

function sqlText(value: string): string { return `'${value.replaceAll("'", "''")}'`; }

main().catch(error => {
  console.error(error instanceof Error ? error.message : "admin command failed");
  process.exitCode = 1;
});
