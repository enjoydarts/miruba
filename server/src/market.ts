import { isTradingDate, marketCloseMinute } from "./calendar.ts";
import type { Calendar } from "./calendar.ts";

export type Provider = "eodhd" | "jquants";
export type Dataset = "daily" | "delayed" | "search";
export interface Job { provider: Provider; dataset: Dataset; symbol: string; slotS: number; units: number; pageNo?: number }

const usBase = ["GSPC", "IXIC", "SOX", "VIX"];
const usExtra = ["DJI", "NDX", "NYFANG"];
const symbols: Record<string, string> = {
  N225: "N225.INDX", TOPX: "TOPX.INDX", GSPC: "GSPC.INDX", IXIC: "IXIC.INDX",
  SOX: "SOX.INDX", VIX: "VIX.INDX", USDJPY: "USDJPY.FOREX", DJI: "DJI.INDX",
  NDX: "NDX.INDX", NYFANG: "NYFANG.INDX",
};

/** Expand all refreshes at the UTC minute selected by the Cron trigger. */
export function planJobs(nowMs: number, schedule: string, extraUS: boolean, cal: Calendar): Job[] {
  const now = new Date(Math.floor(nowMs / 60_000) * 60_000);
  const epoch = Math.floor(now.getTime() / 1000);
  const jp = localParts(now, "Asia/Tokyo"), us = localParts(now, "America/New_York");
  const jpMinute = jp.hour * 60 + jp.minute, usMinute = us.hour * 60 + us.minute;
  const jobs: Job[] = [];
  const add = (dataset: Dataset, list: string[], provider: Provider = "eodhd") => {
    for (const symbol of list) jobs.push({ provider, dataset, symbol, slotS: epoch, units: 1 });
  };
  if (schedule === "daily" || schedule === "active") {
    if (isTradingDate(cal, "JP", jp.day) && jpMinute === 18 * 60 + 30) add("daily", ["N225"], "eodhd"), add("daily", ["TOPX"], "eodhd");
    if (isTradingDate(cal, "US", us.day) && usMinute === 18 * 60 + 30) add("daily", [...usBase, ...(extraUS ? usExtra : [])]);
    if (now.getUTCHours() === 0 && now.getUTCMinutes() === 30 && now.getUTCDay() >= 2 && now.getUTCDay() <= 6) add("daily", ["USDJPY"]);
  }
  if (schedule !== "active") return jobs;
  if (isTradingDate(cal, "JP", jp.day) && now.getUTCMinutes() % 15 === 0 && ((jpMinute >= 9 * 60 + 15 && jpMinute <= 11 * 60 + 30) || (jpMinute >= 12 * 60 + 45 && jpMinute <= 15 * 60 + 30))) add("delayed", ["N225"]);
  // Wait 15 minutes for EODHD's close update, then allow a five-minute buffer.
  if (isTradingDate(cal, "JP", jp.day) && jpMinute === 11 * 60 + 50) add("delayed", ["N225"]);
  if (isTradingDate(cal, "JP", jp.day) && jpMinute === 15 * 60 + 55) add("delayed", ["N225"]);
  if (isTradingDate(cal, "US", us.day) && now.getUTCMinutes() % 15 === 0 && usMinute >= 9 * 60 + 45 && usMinute <= marketCloseMinute(cal, "US", us.day) && (usMinute - (9 * 60 + 45)) % 15 === 0) add("delayed", [...usBase, ...(extraUS ? usExtra : [])]);
  if (isTradingDate(cal, "US", us.day) && usMinute === marketCloseMinute(cal, "US", us.day) + 30) add("delayed", [...usBase, ...(extraUS ? usExtra : [])]);
  if (now.getUTCMinutes() % 30 === 0 && now.getUTCDay() >= 1 && now.getUTCDay() <= 5) add("delayed", ["USDJPY"]);
  return jobs;
}

export function symbolCode(symbol: string): string | null { return symbols[symbol] ?? null; }
export function symbolMarket(symbol: string): "JP" | "US" | "FX" | null {
  if (symbol === "N225" || symbol === "TOPX") return "JP";
  if ([...usBase, ...usExtra].includes(symbol)) return "US";
  if (symbol === "USDJPY") return "FX";
  return null;
}

/** Parse decimal source text exactly and round half up to 4 decimal places. */
export function priceE4(input: string | number): number | null {
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(String(input).trim());
  if (!match || match[1] === "-") return null;
  const fraction = match[3] ?? match[4] ?? "";
  const digits = ((match[2] ?? "") + fraction).replace(/^0+/, "");
  const shift = Number(match[5] ?? "0") - fraction.length + 4;
  const length = digits.length + shift;
  if (!digits || length < 0 || length > 12) return null;
  const rounded = shift >= 0 ? BigInt(digits + "0".repeat(shift)) :
    BigInt(digits.slice(0, length) || "0") + (digits[length]! >= "5" ? 1n : 0n);
  if (rounded <= 0n || rounded > 999_999_999_999n) return null;
  return Number(rounded);
}

/** Change in basis points, rounded half away from zero as in the Go reference. */
export function changeBP(price: number, previous: number): number | null {
  if (!Number.isSafeInteger(price) || !Number.isSafeInteger(previous) || price <= 0 || previous <= 0) return null;
  const n = (BigInt(price) - BigInt(previous)) * 10_000n;
  const d = BigInt(previous), abs = n < 0 ? -n : n;
  const rounded = (abs + d / 2n) / d;
  const result = n < 0 ? -rounded : rounded;
  const number = Number(result);
  return Number.isSafeInteger(number) ? number : null;
}

export interface DailyBar { day: string; closeE4: number }
export function parseEODBars(body: string): DailyBar[] {
  const rows: unknown = parsePreservingNumbers(body);
  if (!Array.isArray(rows)) throw new Error("invalid upstream data");
  const out: DailyBar[] = [], seen = new Set<string>();
  for (const item of rows) {
    if (!item || typeof item !== "object") throw new Error("invalid upstream data");
    const row = item as { date?: unknown; close?: unknown };
    if (typeof row.date !== "string" || !validDay(row.date) || seen.has(row.date)) throw new Error("invalid upstream data");
    const closeE4 = priceE4(typeof row.close === "number" || typeof row.close === "string" ? row.close : "");
    if (closeE4 === null) throw new Error("invalid upstream data");
    seen.add(row.date); out.push({ day: row.date, closeE4 });
  }
  out.sort((a, b) => a.day.localeCompare(b.day));
  return out.slice(-60);
}

export function parseJQuantsBars(body: string): { bars: DailyBar[]; paginationKey: string } {
  const parsed = parsePreservingNumbers(body) as { data?: unknown; pagination_key?: unknown };
  if (!Array.isArray(parsed.data)) throw new Error("invalid upstream data");
  const bars: DailyBar[] = [], seen = new Set<string>();
  for (const item of parsed.data) {
    if (!item || typeof item !== "object") throw new Error("invalid upstream data");
    const row = item as { Date?: unknown; C?: unknown };
    if (typeof row.Date !== "string" || !validDay(row.Date) || seen.has(row.Date)) throw new Error("invalid upstream data");
    const closeE4 = priceE4(typeof row.C === "number" || typeof row.C === "string" ? row.C : "");
    if (closeE4 === null) throw new Error("invalid upstream data");
    seen.add(row.Date); bars.push({ day: row.Date, closeE4 });
  }
  bars.sort((a, b) => a.day.localeCompare(b.day));
  return { bars, paginationKey: typeof parsed.pagination_key === "string" ? parsed.pagination_key : "" };
}

function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
/** JSON.parse rounds numeric literals to binary floats. Quote number tokens first so price decimals remain exact. */
export function parsePreservingNumbers(source: string): unknown {
  let output = "", inString = false, escaped = false;
  for (let i = 0; i < source.length;) {
    const char = source[i]!;
    if (inString) {
      output += char; i++;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; output += char; i++; continue; }
    if (char === "-" || (char >= "0" && char <= "9")) {
      const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(i));
      if (match) { output += JSON.stringify(match[0]); i += match[0].length; continue; }
    }
    output += char; i++;
  }
  return JSON.parse(output);
}
function localParts(date: Date, timeZone: string): { day: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (k: string) => parts.find(p => p.type === k)?.value ?? "0";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: +get("hour"), minute: +get("minute") };
}
