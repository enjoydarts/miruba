import calendarSource from "../../config/calendar.json" with { type: "json" };

export interface CalendarMarket {
  tz: string;
  closed: string[];
  early: Record<string, string>;
}

export interface Calendar {
  edition: string;
  years: number[];
  JP: CalendarMarket;
  US: CalendarMarket;
}

export const calendar = calendarSource as Calendar;
export interface Session { state: "unknown" | "closed" | "pre" | "open" | "break" | "post"; nextAt: number | null }

export function session(cal: Calendar, market: string, nowMs: number): Session {
  const m = getMarket(cal, market);
  if (!m) return { state: "unknown", nextAt: null };
  const parts = zonedParts(nowMs, m.tz);
  if (!cal.years.includes(parts.year)) return { state: "unknown", nextAt: null };
  const day = dateString(parts);
  const closed = isClosed(cal, market, day);
  const open = market === "JP" ? "09:00" : "09:30";
  const close = m.early[day] ?? (market === "JP" ? "15:30" : "16:00");
  const minute = parts.hour * 60 + parts.minute;
  const openMin = toMinute(open), closeMin = toMinute(close);
  if (!closed && minute >= openMin && minute < closeMin) {
    if (market === "JP" && minute >= 11 * 60 + 30 && minute < 12 * 60 + 30) {
      return { state: "break", nextAt: zonedTime(parts, "12:30", m.tz) };
    }
    let boundary = close;
    if (market === "JP" && minute < 11 * 60 + 30) boundary = "11:30";
    else if (market === "JP" && minute < 12 * 60 + 30) boundary = "12:30";
    return { state: "open", nextAt: zonedTime(parts, boundary, m.tz) };
  }
  if (!closed && minute < openMin) return { state: "pre", nextAt: zonedTime(parts, open, m.tz) };
  const next = nextOpen(cal, market, day);
  if (next === null) return { state: "unknown", nextAt: null };
  return { state: closed ? "closed" : "post", nextAt: next };
}

export function previousTradingDay(cal: Calendar, market: string, tradingDay: string): string | null {
  if (!getMarket(cal, market) || !validDay(tradingDay)) return null;
  let day = tradingDay;
  for (let i = 0; i < 14; i++) {
    day = addDays(day, -1);
    if (!cal.years.includes(Number(day.slice(0, 4)))) return null;
    if (!isClosed(cal, market, day)) return day;
  }
  return null;
}

export function isTradingDate(cal: Calendar, market: string, day: string): boolean {
  const m = getMarket(cal, market);
  return !!m && cal.years.includes(Number(day.slice(0, 4))) && validDay(day) && !isClosed(cal, market, day);
}

export function marketCloseMinute(cal: Calendar, market: "JP" | "US", day: string): number {
  const m = cal[market];
  return toMinute(m.early[day] ?? (market === "JP" ? "15:30" : "16:00"));
}

export function localTimeToMs(day: string, hm: string, timeZone: string): number {
  if (!validDay(day)) throw new RangeError("invalid local date");
  return zonedTime(dateParts(day), hm, timeZone);
}

function getMarket(cal: Calendar, name: string): CalendarMarket | null {
  return name === "JP" || name === "US" ? cal[name] : null;
}
function isClosed(cal: Calendar, market: string, day: string): boolean {
  const m = getMarket(cal, market);
  if (!m) return true;
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6 || m.closed.includes(day);
}
function nextOpen(cal: Calendar, market: string, afterDay: string): number | null {
  const m = getMarket(cal, market);
  if (!m) return null;
  let day = afterDay;
  for (let i = 0; i < 14; i++) {
    day = addDays(day, 1);
    if (!cal.years.includes(Number(day.slice(0, 4)))) return null;
    if (!isClosed(cal, market, day)) return zonedTime(dateParts(day), market === "JP" ? "09:00" : "09:30", m.tz);
  }
  return null;
}
function dateParts(day: string): Pick<ZonedParts, "year" | "month" | "day"> {
  return { year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)), day: Number(day.slice(8, 10)) };
}
function dateString(p: ZonedParts): string { return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`; }
function addDays(day: string, count: number): string {
  const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + count); return d.toISOString().slice(0, 10);
}
function validDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}
function toMinute(hm: string): number { const [h, m] = hm.split(":").map(Number); return h * 60 + m; }
interface ZonedParts { year: number; month: number; day: number; hour: number; minute: number; weekday: number }
function zonedParts(ms: number, tz: string): ZonedParts {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(new Date(ms));
  const get = (type: string) => p.find(x => x.type === type)?.value ?? "0";
  return { year: +get("year"), month: +get("month"), day: +get("day"), hour: +get("hour"), minute: +get("minute"), weekday: 0 };
}
function zonedTime(day: Pick<ZonedParts, "year" | "month" | "day">, hm: string, tz: string): number {
  const [hour, minute] = hm.split(":").map(Number);
  const wanted = Date.UTC(day.year, day.month - 1, day.day, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(guess, tz);
    const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += wanted - represented;
  }
  return guess;
}
