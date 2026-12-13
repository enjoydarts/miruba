import { commitMarketUpdates, pruneRetention, readBoardCache, readProviderState, reserveAttempt, upsertProviderState } from "./database.ts";
import type { BarRow, QuoteRow, StateRow } from "./database.ts";
import { calendar, isTradingDate, localTimeToMs, marketCloseMinute } from "./calendar.ts";
import type { Calendar } from "./calendar.ts";
import { planJobs, symbolMarket } from "./market.ts";
import type { Dataset, Job } from "./market.ts";
import { fetchDaily, fetchDelayed, fetchFavoriteDaily, fetchFavoriteDelayed, fetchTOPIXPage, validateFavoriteTicker } from "./upstream.ts";
import type { UpstreamError } from "./upstream.ts";
import type { Env } from "./env.ts";
import { favoriteCatalog, favoriteJobSymbol } from "./favorites.ts";
import { fetchJapaneseFavoritePage } from "./jq-favorites.ts";

const allSymbols = ["N225", "TOPX", "GSPC", "IXIC", "SOX", "VIX", "USDJPY", "DJI", "NDX", "NYFANG"];
type Outcome = { job: Job; attempt: number; result: string; endedS: number };

/** Execute the live Cron minute. It has no side effects when there are no due jobs. */
export async function runScheduled(env: Env, scheduledTime: number, upstreamFetch: typeof fetch = fetch, executionClock: () => number = Date.now): Promise<{ jobs: number; sent: number; succeeded: number }> {
  const planMs = scheduledTime;
  if (env.MARKET_MODE !== "live" || env.MARKET_COLLECTION_PAUSED === "true") return { jobs: 0, sent: 0, succeeded: 0 };
  const nowS = Math.floor(executionClock() / 1000);
  await pruneRetention(env.DB, nowS);
  const schedule = env.MARKET_SCHEDULE ?? "daily";
  const baseJobs = planJobs(planMs, schedule, env.MARKET_EXTRA_US === "true", calendar);
  const favorites = await favoriteCatalog(env.DB);
  const favoriteSymbols = new Set(favorites.map((favorite) => favoriteJobSymbol(favorite.ticker)));
  if (schedule === "daily" || schedule === "active") {
    baseJobs.push(...await findCatchupJobs(env, nowS, env.MARKET_EXTRA_US === "true"));
    baseJobs.push(...(await findRetryJobs(env, nowS)).filter((job) => {
      if (job.symbol.startsWith("FAV:")) return favoriteSymbols.has(job.symbol);
      if (env.MARKET_EXTRA_US !== "true" && ["DJI", "NDX", "NYFANG"].includes(job.symbol)) return favoriteSymbols.has(job.symbol);
      return true;
    }));
  }
  const jobs: Job[] = [];
  const jqPaused = env.JQUANTS_API_KEY ? await providerPaused(env, "jquants", env.JQUANTS_API_KEY, nowS) : false;
  for (const job of baseJobs) {
    // TOPIX prefers J-Quants when configured; EODHD remains its fallback.
    if (job.dataset === "daily" && job.symbol === "TOPX") {
      const provider = env.JQUANTS_API_KEY && positive(env.MARKET_JQ_REQUESTS_DAY) && !jqPaused ? "jquants" : "eodhd";
      jobs.push({ ...job, provider, units: 1, pageNo: 0, retryAttempt: job.provider === provider ? (job as Job & { retryAttempt?: number }).retryAttempt : 0 } as Job);
    } else jobs.push(job);
  }
  jobs.push(...await favoriteJobs(env, planMs, schedule, jobs, favorites));
  jobs.sort((a, b) => jobPriority(a) - jobPriority(b));
  if (!jobs.length) return { jobs: 0, sent: 0, succeeded: 0 };

  const before = await readBoardCache(env.DB);
  const outcomes: Outcome[] = [], bars: BarRow[] = [], quotes: QuoteRow[] = [], ingestStates: StateRow[] = [];
  let sent = 0, succeeded = 0;
  for (const job of jobs) {
    const limit = job.provider === "jquants" ? positive(env.MARKET_JQ_REQUESTS_DAY) : positive(env.MARKET_EOD_UNITS_DAY);
    const key = job.provider === "jquants" ? env.JQUANTS_API_KEY : env.EODHD_API_TOKEN;
    if (!key || limit <= 0) continue;
    const providerState = await readProviderState(env.DB, job.provider);
    const stateNowS = Math.floor(executionClock() / 1000);
    if (await providerPausedState(env, providerState, key, stateNowS)) continue;
    const state = await env.DB.prepare(`SELECT last_try_s,last_ok_s,next_try_s,failures,error_code FROM ingest_state WHERE provider=? AND dataset=? AND symbol=?`).bind(job.provider, job.dataset, job.symbol).first<StateRow>();
    if (state?.next_try_s != null && state.next_try_s > stateNowS) continue;

    const attempt = (job as Job & { retryAttempt?: number }).retryAttempt ?? 0;
    const slotJob = job;
    const startedS = Math.floor(executionClock() / 1000);
    const reserved = await reserveAttempt(env.DB, slotJob, attempt, new Date(startedS * 1000).toISOString().slice(0, 10), limit, startedS);
    if (!reserved) continue;
    sent++;
    let result = "ok", nextTryS: number | null = null, errorCode: string | null = null;
    let finishedS: number;
    try {
      const resultData = job.provider === "jquants"
        ? await collectJQuantsDaily(env, slotJob, attempt, startedS, upstreamFetch, executionClock, outcomes)
        : job.dataset === "daily"
          ? await (job.symbol.startsWith("FAV:")
            ? collectFavoriteDaily(slotJob, env.EODHD_API_TOKEN!, upstreamFetch, executionClock)
            : collectDaily(env, slotJob, env.EODHD_API_TOKEN!, upstreamFetch, executionClock))
          : await (job.symbol.startsWith("FAV:")
            ? collectFavoriteDelayed(slotJob, env.EODHD_API_TOKEN!, upstreamFetch, executionClock)
            : collectDelayed(slotJob, env.EODHD_API_TOKEN!, upstreamFetch, executionClock));
      if (job.dataset === "delayed") quotes.push(resultData as QuoteRow);
      else if (resultData) bars.push(...resultData as BarRow[]);
      finishedS = Math.floor(executionClock() / 1000);
      succeeded++;
      if (providerState && providerState.pause_reason && providerState.pause_reason !== "auth") {
        await upsertProviderState(env.DB, { provider: job.provider, pause_reason: null, paused_until_s: null, credential_hash: null, updated_s: finishedS });
      }
    } catch (caught) {
      finishedS = Math.floor(executionClock() / 1000);
      result = "error";
      ({ errorCode, nextTryS } = await recordProviderFailure(env, job.provider, key, caught as UpstreamError, finishedS, attempt));
      if (job.provider === "jquants" && job.symbol === "TOPX" && env.EODHD_API_TOKEN && positive(env.MARKET_EOD_UNITS_DAY) > 0) {
        const fallback: Job = { ...job, provider: "eodhd", pageNo: 0 };
        const eodState = await readProviderState(env.DB, "eodhd");
        const fallbackStartedS = Math.floor(executionClock() / 1000);
        if (!await providerPausedState(env, eodState, env.EODHD_API_TOKEN, fallbackStartedS) && await reserveAttempt(env.DB, fallback, 0, new Date(fallbackStartedS * 1000).toISOString().slice(0, 10), positive(env.MARKET_EOD_UNITS_DAY), fallbackStartedS)) {
          sent++;
          try {
            const fallbackBars = await collectDaily(env, fallback, env.EODHD_API_TOKEN, upstreamFetch, executionClock);
            if (fallbackBars) bars.push(...fallbackBars);
            const fallbackFinishedS = Math.floor(executionClock() / 1000);
            outcomes.push({ job: fallback, attempt: 0, result: "ok", endedS: fallbackFinishedS });
            ingestStates.push({ provider: "eodhd", dataset: "daily", symbol: "TOPX", last_try_s: fallbackStartedS, last_ok_s: fallbackFinishedS, next_try_s: null, failures: 0, error_code: null });
            succeeded++;
          } catch (fallbackError) {
            const fallbackFinishedS = Math.floor(executionClock() / 1000);
            const failure = await recordProviderFailure(env, "eodhd", env.EODHD_API_TOKEN, fallbackError as UpstreamError, fallbackFinishedS, 2);
            outcomes.push({ job: fallback, attempt: 0, result: "error", endedS: fallbackFinishedS });
            ingestStates.push({ provider: "eodhd", dataset: "daily", symbol: "TOPX", last_try_s: fallbackStartedS, last_ok_s: null, next_try_s: null, failures: 1, error_code: failure.errorCode });
          }
        }
      }
    }
    outcomes.push({ job: slotJob, attempt, result, endedS: finishedS });
    ingestStates.push({ provider: job.provider, dataset: job.dataset, symbol: job.symbol, last_try_s: startedS, last_ok_s: result === "ok" ? finishedS : state?.last_ok_s ?? null, next_try_s: nextTryS, failures: result === "ok" ? 0 : (state?.failures ?? 0) + 1, error_code: errorCode });
  }
  if (!sent) return { jobs: jobs.length, sent, succeeded };
  let expectedGeneration = before?.generation ?? 0;
  for (let i = 0; i < 3; i++) {
    const result = await commitMarketUpdates(env.DB, { bars, quotes, attempts: outcomes, ingestStates, expectedGeneration, generatedS: Math.floor(executionClock() / 1000), symbols: allSymbols });
    if (result.published) break;
    expectedGeneration = (await readBoardCache(env.DB))?.generation ?? expectedGeneration;
  }
  return { jobs: jobs.length, sent, succeeded };
}

const favoriteJobLimit = 8;

async function favoriteJobs(env: Env, scheduledMs: number, schedule: string, existing: Job[], favoriteRows: Awaited<ReturnType<typeof favoriteCatalog>>): Promise<Job[]> {
  if (env.MARKET_COLLECTION_PAUSED === "true" ||
      (schedule !== "daily" && schedule !== "active")) return [];
  const favoritesToCollect = favoriteRows.filter((favorite) => {
    const symbol = favoriteJobSymbol(favorite.ticker);
    if (symbol.startsWith("FAV:")) {
      if (favorite.market === "JP") return !!env.JQUANTS_API_KEY && positive(env.MARKET_JQ_REQUESTS_DAY) > 0;
      return !!env.EODHD_API_TOKEN && positive(env.MARKET_EOD_UNITS_DAY) > 0;
    }
    return env.MARKET_EXTRA_US !== "true" && ["DJI", "NDX", "NYFANG"].includes(symbol);
  });
  if (!favoritesToCollect.length) return [];
  const symbols = favoritesToCollect.map((favorite) => favoriteJobSymbol(favorite.ticker));
  const stateRows = await env.DB.prepare(`SELECT provider,symbol,dataset,last_try_s FROM ingest_state
    JOIN json_each(?) favorites ON favorites.value=ingest_state.symbol WHERE provider IN ('eodhd','jquants')`).bind(JSON.stringify(symbols)).all<{
        provider: string; symbol: string; dataset: string; last_try_s: number;
      }>();
  const stateMap = new Map(stateRows.results.map((state) => [`${state.provider}:${state.symbol}:${state.dataset}`, state]));
  const now = new Date(Math.floor(scheduledMs / 60_000) * 60_000);
  const nowUtc = Math.floor(now.getTime() / 1000);
  const jpParts = zoned(now, "Asia/Tokyo"), usParts = zoned(now, "America/New_York");
  const planned: Array<{ job: Job; lastTry: number }> = [];
  for (const favorite of favoritesToCollect) {
    const symbol = favoriteJobSymbol(favorite.ticker);
    const market = favorite.market;
    if (market === "FX") continue; // The base collector already refreshes USD/JPY.
    const provider = market === "JP" ? "jquants" : "eodhd";
    const parts = market === "JP" ? jpParts : usParts;
    const day = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
    const minute = parts.hour * 60 + parts.minute;
    const trading = isTradingDate(calendar, market, day);
    const dailyMinute = 18 * 60 + 30;
    const add = (dataset: "daily" | "delayed", dueMinute: number | null) => {
      const state = stateMap.get(`${provider}:${symbol}:${dataset}`);
      const slotS = dueMinute === null ? nowUtc : nowUtc - (minute - dueMinute) * 60;
      // Use the same slot on subsequent Cron minutes if the per-run cap deferred this job.
      if (state && (dueMinute === null || state.last_try_s >= slotS) ||
          existing.some((job) => job.symbol === symbol && job.dataset === dataset)) return;
      planned.push({ job: { provider, dataset, symbol, slotS, units: 1 }, lastTry: state?.last_try_s ?? 0 });
    };
    add("daily", trading && minute >= dailyMinute ? dailyMinute : null);
    if (schedule === "active" && market === "US") add("delayed", trading ? favoriteDelayedMinute(day, minute) : null);
  }
  return planned.sort((left, right) => left.lastTry - right.lastTry || left.job.symbol.localeCompare(right.job.symbol) ||
    left.job.dataset.localeCompare(right.job.dataset)).slice(0, favoriteJobLimit).map(({ job }) => job);
}

function zoned(date: Date, timezone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute) };
}

function favoriteDelayedMinute(day: string, minute: number): number | null {
  const close = marketCloseMinute(calendar, "US", day);
  const post = close + 30;
  if (minute >= post && minute < post + 15) return post;
  const quarter = minute - minute % 15;
  return quarter >= 9 * 60 + 45 && quarter <= close ? quarter : null;
}

async function recordProviderFailure(env: Env, provider: Job["provider"], key: string, error: UpstreamError, finishedS: number, attempt: number) {
  const errorCode = error.status === 401 || error.status === 403 ? "auth" : "upstream_error";
  let nextTryS: number | null = null;
  if (errorCode === "auth") {
    await upsertProviderState(env.DB, { provider, pause_reason: "auth", paused_until_s: null, credential_hash: await credentialHash(key), updated_s: finishedS });
  } else if (error.status === 402 || error.status === 429) {
    nextTryS = error.status === 402 ? nextUtcDay(finishedS) : finishedS + Math.max(60, Math.ceil((error.retryAfterMs ?? 0) / 1000));
    await upsertProviderState(env.DB, { provider, pause_reason: error.status === 402 ? "budget" : "rate_limit", paused_until_s: nextTryS, credential_hash: null, updated_s: finishedS });
  } else if (error.transient && attempt < 2) {
    nextTryS = finishedS + Math.max(attempt === 0 ? 5 : 30, Math.ceil((error.retryAfterMs ?? 0) / 1000));
  }
  return { errorCode, nextTryS };
}

export function planScheduledJobs(nowMs: number, schedule: string, extraUS: boolean, cal: Calendar = calendar): Job[] {
  return planJobs(nowMs, schedule, extraUS, cal);
}

async function collectDaily(env: Env, job: Job, token: string, fetcher: typeof fetch, clock: () => number): Promise<BarRow[]> {
  const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM bars WHERE symbol=?`).bind(job.symbol).first<{ n: number }>();
  const result = await fetchDaily(job, token, fetcher, count && count.n > 0 ? 10 : 120, clock);
  const day = dailyDate(job);
  const eligible = result.bars.filter(bar => bar.day <= day);
  if (!eligible.length) throw Object.assign(new Error("no eligible bars"), { transient: false });
  const receivedS = Math.floor(clock() / 1000);
  return eligible.map(bar => ({ symbol: job.symbol, trading_day: bar.day, close_e4: bar.closeE4, source: result.source, fetched_s: receivedS }));
}
async function collectFavoriteDaily(job: Job, token: string, fetcher: typeof fetch, clock: () => number): Promise<BarRow[]> {
  const ticker = job.symbol.slice("FAV:".length);
  const result = await fetchFavoriteDaily(ticker, job.slotS, token, 120, fetcher, clock);
  const metadata = validateFavoriteTicker(ticker);
  if (!metadata) throw Object.assign(new Error("invalid favorite ticker"), { transient: false });
  const now = new Date(clock());
  const local = zoned(now, metadata.timezone);
  const day = `${local.year}-${String(local.month).padStart(2,"0")}-${String(local.day).padStart(2,"0")}`;
  const minute = local.hour * 60 + local.minute;
  const close = marketCloseMinute(calendar, metadata.market, day);
  const omitPartialToday = isTradingDate(calendar, metadata.market, day) && minute < close;
  const receivedS = Math.floor(clock() / 1000);
  return result.bars.filter((bar) => !omitPartialToday || bar.day < day)
    .map((bar) => ({ symbol: job.symbol, trading_day: bar.day, close_e4: bar.closeE4, source: "eodhd", fetched_s: receivedS }));
}
async function collectDelayed(job: Job, token: string, fetcher: typeof fetch, clock: () => number): Promise<QuoteRow> {
  const quote = await fetchDelayed(job, token, fetcher, clock);
  const receivedS = Math.floor(clock() / 1000);
  return { symbol: quote.symbol, trading_day: quote.tradingDay, asof_s: quote.asofS, price_e4: quote.priceE4, prev_e4: quote.previousE4, fetched_s: receivedS, source: "eodhd" };
}
async function collectFavoriteDelayed(job: Job, token: string, fetcher: typeof fetch, clock: () => number): Promise<QuoteRow> {
  const ticker = job.symbol.slice("FAV:".length);
  const quote = await fetchFavoriteDelayed(ticker, token, fetcher, clock);
  const receivedS = Math.floor(clock() / 1000);
  return { symbol: job.symbol, trading_day: quote.tradingDay, asof_s: quote.asofS, price_e4: quote.priceE4,
    prev_e4: quote.previousE4, fetched_s: receivedS, source: "eodhd" };
}
async function collectJQuantsDaily(env: Env, job: Job, initialAttempt: number, initialStartedS: number, fetcher: typeof fetch, clock: () => number, outcomes: Outcome[]): Promise<BarRow[] | void> {
  const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM bars WHERE symbol=?`).bind(job.symbol).first<{ n: number }>();
  const ticker = job.symbol.startsWith("FAV:") ? job.symbol.slice("FAV:".length) : null;
  const end = ticker ? japaneseFavoriteEnd(job.slotS) : dailyDate(job);
  const from = addDay(end, count && count.n > 0 ? -10 : -120), key = env.JQUANTS_API_KEY;
  if (!key) throw Object.assign(new Error("missing J-Quants credential"), { transient: false });
  const all: BarRow[] = [];
  let page = "";
  for (let pageNo = 0; pageNo < 100; pageNo++) {
    const pageJob = { ...job, pageNo, slotS: job.slotS };
    let pageAttempt = initialAttempt, pageStartedS = initialStartedS;
    if (pageNo > 0) {
      const previous = await env.DB.prepare(`SELECT MAX(attempt) AS last_attempt FROM job_attempts WHERE provider=? AND dataset=? AND symbol=? AND slot_s=? AND page_no=?`)
        .bind(job.provider, job.dataset, job.symbol, job.slotS, pageNo).first<{ last_attempt: number | null }>();
      pageAttempt = previous?.last_attempt == null ? 0 : previous.last_attempt + 1;
      if (pageAttempt > 2) throw Object.assign(new Error("pagination attempts exhausted"), { transient: false });
      pageStartedS = Math.floor(clock() / 1000);
      if (!await reserveAttempt(env.DB, pageJob, pageAttempt, new Date(pageStartedS * 1000).toISOString().slice(0, 10), positive(env.MARKET_JQ_REQUESTS_DAY), pageStartedS)) throw Object.assign(new Error("pagination reservation raced"), { transient: false });
    }
    const loading = ticker ? fetchJapaneseFavoritePage(ticker, from, end, page, key, fetcher, clock)
      : fetchTOPIXPage(from, end, page, key, fetcher, clock);
    const result = await loading.catch((cause: unknown) => {
      if (pageNo > 0) outcomes.push({ job: pageJob, attempt: pageAttempt, result: "error", endedS: Math.floor(clock() / 1000) });
      throw cause;
    });
    const receivedS = Math.floor(clock() / 1000);
    if (pageNo > 0) outcomes.push({ job: pageJob, attempt: pageAttempt, result: "ok", endedS: receivedS });
    all.push(...result.bars.filter(bar => bar.day <= end).map(bar => ({ symbol: job.symbol, trading_day: bar.day, close_e4: bar.closeE4, source: "jquants" as const, fetched_s: receivedS })));
    page = result.next;
    if (!page) break;
    if (pageNo === 99) throw Object.assign(new Error("pagination limit exceeded"), { transient: false });
  }
  if (!all.length) throw Object.assign(new Error("no eligible bars"), { transient: false });
  return all;
}
function japaneseFavoriteEnd(slot: number): string {
  const time = new Date(slot * 1000);
  const day = localDate(time.getTime(), "Asia/Tokyo");
  const { hour, minute } = zoned(time, "Asia/Tokyo");
  const incomplete = isTradingDate(calendar, "JP", day) && hour * 60 + minute < marketCloseMinute(calendar, "JP", day);
  return incomplete ? addDay(day, -1) : day;
}

async function findRetryJobs(env: Env, nowS: number): Promise<Job[]> {
  const due = await env.DB.prepare(`SELECT provider,dataset,symbol FROM ingest_state WHERE next_try_s IS NOT NULL AND next_try_s<=? AND error_code='upstream_error'`).bind(nowS).all<{ provider: "eodhd" | "jquants"; dataset: Dataset; symbol: string }>();
  const jobs: Job[] = [];
  for (const row of due.results) {
    const prior = await env.DB.prepare(`SELECT slot_s,page_no,attempt FROM job_attempts WHERE provider=? AND dataset=? AND symbol=? AND page_no=0 AND result='error' ORDER BY started_s DESC,attempt DESC LIMIT 1`).bind(row.provider, row.dataset, row.symbol).first<{ slot_s: number; page_no: number; attempt: number }>();
    if (!prior || prior.attempt >= 2 || nowS - prior.slot_s > 86_400) continue;
    jobs.push({ provider: row.provider, dataset: row.dataset, symbol: row.symbol, slotS: prior.slot_s, units: 1, pageNo: prior.page_no, retryAttempt: prior.attempt + 1 } as Job);
  }
  // A terminated Worker may leave a charged reservation with unknown outcome
  // and no ingest_state row. Wait a full Cron interval before using a new attempt.
  const abandoned = await env.DB.prepare(`
    SELECT prior.provider,prior.dataset,prior.symbol,prior.slot_s,prior.attempt
    FROM job_attempts prior
    WHERE prior.page_no=0 AND prior.ended_s IS NULL AND prior.attempt<2
      AND prior.started_s BETWEEN ? AND ?
      AND NOT EXISTS (
        SELECT 1 FROM job_attempts latest
        WHERE latest.provider=prior.provider AND latest.dataset=prior.dataset AND latest.symbol=prior.symbol
          AND latest.slot_s=prior.slot_s AND latest.page_no=0 AND latest.attempt>prior.attempt
      )
  `).bind(nowS - 86_400, nowS - 60).all<{ provider: "eodhd" | "jquants"; dataset: Dataset; symbol: string; slot_s: number; attempt: number }>();
  for (const row of abandoned.results) {
    if (jobs.some(job => job.provider === row.provider && job.dataset === row.dataset && job.symbol === row.symbol && job.slotS === row.slot_s)) continue;
    jobs.push({ provider: row.provider, dataset: row.dataset, symbol: row.symbol, slotS: row.slot_s, units: 1, pageNo: 0, retryAttempt: row.attempt + 1 } as Job);
  }
  return jobs;
}

async function findCatchupJobs(env: Env, nowS: number, extraUS: boolean): Promise<Job[]> {
  const candidates: Job[] = [];
  for (const market of ["JP", "US"] as const) {
    const zone = calendar[market].tz;
    const today = localDate(nowS * 1000, zone);
    let day = today;
    for (let age = 0; age < 8; age++, day = addDay(day, -1)) {
      if (!isTradingDate(calendar, market, day)) continue;
      const regularS = Math.floor(localTimeToMs(day, "18:30", zone) / 1000);
      if (regularS > nowS) continue;
      const slotS = nowS >= regularS + 90 * 60 ? regularS + 90 * 60 : nowS >= regularS + 30 * 60 ? regularS + 30 * 60 : regularS;
      const scheduled = planJobs(regularS * 1000, "daily", extraUS, calendar);
      for (const job of scheduled) {
        if (symbolMarket(job.symbol) !== market) continue;
        const tradingDay = dailyDate(job);
        const exists = await env.DB.prepare(`SELECT 1 AS present FROM bars WHERE symbol=? AND trading_day=? LIMIT 1`).bind(job.symbol, tradingDay).first<{ present: number }>();
        if (!exists) candidates.push({ ...job, slotS });
      }
      break; // Only the most recent completed exchange session is eligible for catch-up.
    }
  }
  const utcDay = localDate(nowS * 1000, "UTC");
  const fxDays = [utcDay, ...Array.from({ length: 7 }, (_, i) => addDay(utcDay, -(i + 1)))];
  for (const day of fxDays) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday < 2 || weekday > 6) continue;
    const regularS = Math.floor(Date.parse(`${day}T00:30:00Z`) / 1000);
    if (regularS > nowS) continue;
    const slotS = nowS >= regularS + 90 * 60 ? regularS + 90 * 60 : nowS >= regularS + 30 * 60 ? regularS + 30 * 60 : regularS;
    const tradingDay = addDay(day, -1);
    const exists = await env.DB.prepare(`SELECT 1 AS present FROM bars WHERE symbol='USDJPY' AND trading_day=? LIMIT 1`).bind(tradingDay).first<{ present: number }>();
    if (!exists) candidates.push({ provider: "eodhd", dataset: "daily", symbol: "USDJPY", slotS, units: 1 });
    break;
  }
  const seen = new Set<string>();
  return candidates.filter(job => { const key = `${job.symbol}/${job.slotS}`; if (seen.has(key)) return false; seen.add(key); return true; });
}

function localDate(ms: number, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const value = (key: string) => parts.find(part => part.type === key)?.value ?? "00";
  return `${value("year")}-${value("month")}-${value("day")}`;
}
async function providerPaused(env: Env, provider: string, credential: string, nowS: number): Promise<boolean> {
  const state = await readProviderState(env.DB, provider);
  return providerPausedState(env, state, credential, nowS);
}
async function providerPausedState(env: Env, state: Awaited<ReturnType<typeof readProviderState>>, credential: string | undefined, nowS: number): Promise<boolean> {
  if (!state?.pause_reason) return false;
  if (state.pause_reason === "auth") {
    if (!credential || !state.credential_hash || state.credential_hash !== await credentialHash(credential)) {
      await upsertProviderState(env.DB, { provider: state.provider, pause_reason: null, paused_until_s: null, credential_hash: null, updated_s: nowS });
      return false;
    }
    return true;
  }
  return state.paused_until_s != null && state.paused_until_s > nowS;
}
async function credentialHash(secret: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}
function positive(value: string | undefined): number { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : 0; }
function jobPriority(job: Job): number {
  if (job.dataset === "daily") return 0;
  if (job.symbol === "USDJPY") return 2;
  if (job.symbol === "DJI" || job.symbol === "NDX" || job.symbol === "NYFANG") return 3;
  return 1;
}
function dailyDate(job: Job): string {
  const timezone = job.symbol === "USDJPY" ? "UTC" : job.symbol === "N225" || job.symbol === "TOPX" ? "Asia/Tokyo" : "America/New_York";
  const day = localDate(job.slotS * 1000, timezone);
  return job.symbol === "USDJPY" ? addDay(day, -1) : day;
}
function addDay(day: string, delta: number): string { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); }
function nextUtcDay(nowS: number): number { const date = new Date(nowS * 1000); date.setUTCHours(24, 0, 0, 0); return Math.floor(date.getTime() / 1000); }
