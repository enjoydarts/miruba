import { describe, expect, it } from "vitest";
import { calendar, previousTradingDay, session } from "../src/calendar.ts";
import { changeBP, parseEODBars, planJobs, priceE4 } from "../src/market.ts";

describe("market precision and planning", () => {
  it("converts decimal strings to fixed precision without binary float rounding", () => {
    expect(priceE4("3321.12505")).toBe(33_211_251);
    expect(priceE4("0.00005")).toBe(1);
    expect(parseEODBars('[{"date":"2026-06-01","close":12345678.12345}]')[0].closeE4).toBe(123_456_781_235);
    expect(parseEODBars('[{"date":"2026-06-01","close":1.5712345e2}]')[0].closeE4).toBe(1_571_235);
    expect(priceE4(".00005")).toBe(1);
    expect(priceE4("1e100000")).toBeNull();
    expect(priceE4("1e-100000")).toBeNull();
    expect(changeBP(10_005, 10_000)).toBe(5);
    expect(changeBP(9_995, 10_000)).toBe(-5);
  });

  it("sorts daily bars chronologically and keeps the newest 60", () => {
    const data = Array.from({ length: 62 }, (_, i) => ({ date: `2026-${String(Math.floor(i / 28) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`, close: "100.01" }));
    const result = parseEODBars(JSON.stringify(data.reverse()));
    expect(result).toHaveLength(60);
    expect(result[0].day < result[59].day).toBe(true);
  });

  it("uses Tokyo and New York exchange calendars, including early close", () => {
    const jpOpen = Date.parse("2026-06-01T00:00:00Z"); // 09:00 JST
    expect(session(calendar, "JP", jpOpen).state).toBe("open");
    expect(previousTradingDay(calendar, "JP", "2026-06-02")).toBe("2026-06-01");
    const earlyClose = Date.parse("2026-11-27T18:00:00Z"); // 13:00 EST
    expect(session(calendar, "US", earlyClose).state).toBe("post");
  });

  it("plans only jobs due in the selected UTC minute", () => {
    const daily = planJobs(Date.parse("2026-06-01T09:30:00Z"), "daily", false, calendar);
    expect(daily.map(job => job.symbol)).toEqual(["N225", "TOPX"]);
    const closed = planJobs(Date.parse("2026-06-01T09:30:00Z"), "daily", false, { ...calendar, JP: { ...calendar.JP, closed: [...calendar.JP.closed, "2026-06-01"] } });
    expect(closed).toEqual([]);
  });

  it("keeps the 11:30 quote slot and adds one 11:50 lunch refresh on JP trading days", () => {
    const at1130 = planJobs(Date.parse("2026-06-02T02:30:00Z"), "active", false, calendar);
    const at1150 = planJobs(Date.parse("2026-06-02T02:50:00Z"), "active", false, calendar);
    const dailyAt1150 = planJobs(Date.parse("2026-06-02T02:50:00Z"), "daily", false, calendar);
    const closed = planJobs(Date.parse("2026-06-06T02:50:00Z"), "active", false, calendar);

    expect(at1130.filter(job => job.symbol === "N225" && job.dataset === "delayed")).toHaveLength(1);
    expect(at1150.filter(job => job.symbol === "N225" && job.dataset === "delayed")).toHaveLength(1);
    expect(dailyAt1150.filter(job => job.symbol === "N225" && job.dataset === "delayed")).toHaveLength(0);
    expect(closed.filter(job => job.symbol === "N225" && job.dataset === "delayed")).toHaveLength(0);
  });
});
