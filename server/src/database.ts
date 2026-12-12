export interface Job {
  provider: "eodhd" | "jquants";
  dataset: string;
  symbol: string;
  slotS: number;
  units: number;
  pageNo?: number;
}

export interface BarRow {
  symbol: string;
  trading_day: string;
  close_e4: number;
  source: "eodhd" | "jquants";
  fetched_s: number;
}

export interface QuoteRow {
  symbol: string;
  trading_day: string;
  asof_s: number;
  price_e4: number;
  prev_e4: number | null;
  fetched_s: number;
  source: "eodhd";
}

export interface StateRow {
  provider: string;
  dataset: string;
  symbol: string;
  last_try_s: number;
  last_ok_s: number | null;
  next_try_s: number | null;
  failures: number;
  error_code: string | null;
}

export interface ProviderStateRow {
  provider: string;
  pause_reason: string | null;
  paused_until_s: number | null;
  credential_hash: string | null;
  updated_s: number;
}

export interface BoardCache {
  bars: BarRow[];
  quotes: QuoteRow[];
  states: StateRow[];
  vixUnchanged?: number;
}

export interface BoardCacheRow {
  generation: number;
  sourceRevision: number;
  generatedS: number;
  cache: BoardCache;
}

export interface D1Result {
  success: boolean;
  meta: { changes: number; duration?: number; last_row_id?: number; rows_read?: number; rows_written?: number };
  results?: unknown[];
  error?: string;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean; meta: D1Result["meta"]; error?: string }>;
  run<T = Record<string, unknown>>(): Promise<D1Result & { results?: T[] }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<D1Result & { results?: T[] }>>;
}

export async function reserveAttempt(
  db: D1Database,
  job: Job,
  attempt: number,
  utcDay: string,
  dailyLimit: number,
  startedS: number,
): Promise<boolean> {
  const result = await db.prepare(`
    INSERT INTO job_attempts
      (provider,dataset,symbol,slot_s,page_no,attempt,charged_day,units,started_s,result)
    SELECT ?,?,?,?,?,?,?,?,?, 'reserved'
    WHERE ? > 0 AND ? > 0
      AND MAX(
        (SELECT COALESCE(SUM(units), 0) FROM job_attempts WHERE provider=? AND charged_day=?),
        COALESCE((SELECT used FROM budget WHERE provider=? AND day_utc=?), 0)
      ) + ? <= ?
    ON CONFLICT(provider,dataset,symbol,slot_s,page_no,attempt) DO NOTHING
    RETURNING 1 AS reserved
  `).bind(
    job.provider, job.dataset, job.symbol, job.slotS, job.pageNo ?? 0,
    attempt, utcDay, job.units, startedS,
    job.units, dailyLimit, job.provider, utcDay, job.provider, utcDay, job.units, dailyLimit,
  ).first<{ reserved: number }>();
  return result?.reserved === 1;
}

export async function finishAttempt(
  db: D1Database,
  job: Job,
  attempt: number,
  endedS: number,
  result: string,
): Promise<void> {
  await db.prepare(`
    UPDATE job_attempts SET ended_s=?, result=?
    WHERE provider=? AND dataset=? AND symbol=? AND slot_s=? AND page_no=? AND attempt=? AND ended_s IS NULL
  `).bind(endedS, result, job.provider, job.dataset, job.symbol, job.slotS, job.pageNo ?? 0, attempt).run();
}

export async function upsertIngestState(db: D1Database, state: StateRow): Promise<void> {
  await db.prepare(`
    INSERT INTO ingest_state(provider,dataset,symbol,last_try_s,last_ok_s,next_try_s,failures,error_code)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(provider,dataset,symbol) DO UPDATE SET
      last_try_s=excluded.last_try_s,
      last_ok_s=CASE WHEN excluded.last_ok_s IS NOT NULL THEN MAX(COALESCE(ingest_state.last_ok_s,0),excluded.last_ok_s) ELSE ingest_state.last_ok_s END,
      next_try_s=excluded.next_try_s, failures=excluded.failures, error_code=excluded.error_code
    WHERE excluded.last_try_s >= ingest_state.last_try_s
  `).bind(state.provider,state.dataset,state.symbol,state.last_try_s,state.last_ok_s,state.next_try_s,state.failures,state.error_code).run();
}

export async function readProviderState(db: D1Database, provider: string): Promise<ProviderStateRow | null> {
  return db.prepare(`SELECT provider,pause_reason,paused_until_s,credential_hash,updated_s FROM provider_state WHERE provider=?`)
    .bind(provider).first<ProviderStateRow>();
}

export async function upsertProviderState(db: D1Database, state: ProviderStateRow): Promise<void> {
  await db.prepare(`
    INSERT INTO provider_state(provider,pause_reason,paused_until_s,credential_hash,updated_s) VALUES(?,?,?,?,?)
    ON CONFLICT(provider) DO UPDATE SET pause_reason=excluded.pause_reason,
      paused_until_s=excluded.paused_until_s,credential_hash=excluded.credential_hash,updated_s=excluded.updated_s
    WHERE excluded.updated_s >= provider_state.updated_s
  `).bind(state.provider,state.pause_reason,state.paused_until_s,state.credential_hash,state.updated_s).run();
}

/** Retain the legacy windows: 35 days for attempts/budget and 400 days of
 * bars while always preserving the newest bar for each symbol. */
export async function pruneRetention(db: D1Database, nowS: number): Promise<void> {
  const day = new Date(nowS * 1000).toISOString().slice(0, 10);
  const attemptCutoff = nowS - 35 * 86400;
  const dayCutoff = new Date((nowS - 35 * 86400) * 1000).toISOString().slice(0, 10);
  const barCutoff = new Date((nowS - 400 * 86400) * 1000).toISOString().slice(0, 10);
  const marker = await db.prepare(`
    INSERT INTO meta(k,v) VALUES('retention_day',?)
    ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE meta.v < excluded.v
    RETURNING 1 AS changed
  `).bind(day).first<{ changed: number }>();
  if (!marker) return;
  const results = await db.batch([
    db.prepare(`DELETE FROM job_attempts WHERE started_s < ?`).bind(attemptCutoff),
    db.prepare(`DELETE FROM budget WHERE day_utc < ? AND NOT EXISTS(SELECT 1 FROM job_attempts WHERE job_attempts.provider=budget.provider AND job_attempts.charged_day=budget.day_utc)`).bind(dayCutoff),
    db.prepare(`DELETE FROM bars WHERE trading_day < ? AND trading_day < (SELECT MAX(keep.trading_day) FROM bars keep WHERE keep.symbol=bars.symbol)`).bind(barCutoff),
    db.prepare(`DELETE FROM request_limits WHERE requested_ms < ?`).bind(nowS * 1000 - 60000),
  ]);
  if (results.some((result) => !result.success)) throw new Error("retention cleanup failed");
}

export async function readBoardCache(db: D1Database): Promise<BoardCacheRow | null> {
  const row = await db.prepare(`
    SELECT generation, source_revision, generated_s, payload_json FROM board_state WHERE singleton=1
  `).first<{ generation: number; source_revision: number; generated_s: number; payload_json: string }>();
  if (!row) return null;
  try {
    const cache = JSON.parse(row.payload_json) as BoardCache;
    if (!Array.isArray(cache.bars) || !Array.isArray(cache.quotes) || !Array.isArray(cache.states)) return null;
    return { generation: row.generation, sourceRevision: row.source_revision, generatedS: row.generated_s, cache };
  } catch {
    return null;
  }
}

/** Build the bounded projection for Cron publication. This is intentionally
 * called by ingestion after writes, never by the device request handler. */
export async function readMarketCache(
  db: D1Database,
  symbols: string[],
  seriesLimit = 61,
): Promise<BoardCache> {
  return (await readMarketProjection(db, symbols, seriesLimit)).cache;
}

async function readMarketProjection(
  db: D1Database,
  symbols: string[],
  seriesLimit: number,
): Promise<{ cache: BoardCache; sourceRevision: number }> {
  if (!Number.isInteger(seriesLimit) || seriesLimit < 1 || seriesLimit > 61) {
    throw new RangeError("seriesLimit must be between 1 and 61");
  }
  const results = await db.batch(projectionStatements(db, symbols, seriesLimit));
  return decodeMarketProjection(results);
}

function projectionStatements(db: D1Database, symbols: string[], seriesLimit: number): D1PreparedStatement[] {
  const inList = symbols.length ? symbols.map(() => "?").join(",") : "NULL";
  return [
    db.prepare(`SELECT CAST(v AS INTEGER) AS revision,
      (SELECT json_extract(v, '$.unchanged') FROM meta WHERE k='vix_observation') AS vix_unchanged
      FROM meta WHERE k='source_revision'`),
    db.prepare(`
      SELECT symbol,trading_day,close_e4,source,fetched_s FROM (
        SELECT symbol,trading_day,close_e4,source,fetched_s,
          ROW_NUMBER() OVER(PARTITION BY symbol ORDER BY trading_day DESC) AS rn
        FROM bars WHERE symbol IN (${inList})
      ) WHERE rn<=? ORDER BY symbol,trading_day
    `).bind(...symbols, seriesLimit),
    db.prepare(`SELECT symbol,trading_day,asof_s,price_e4,prev_e4,fetched_s,source FROM quotes WHERE symbol IN (${inList}) ORDER BY symbol`).bind(...symbols),
    db.prepare(`SELECT provider,dataset,symbol,last_try_s,last_ok_s,next_try_s,failures,error_code FROM ingest_state ORDER BY provider,dataset,symbol`),
  ];
}

function decodeMarketProjection(results: Array<D1Result & { results?: unknown[] }>): { cache: BoardCache; sourceRevision: number } {
  const [revisionResult, barsResult, quotesResult, stateResult] = results;
  const metadata = revisionResult.results?.[0] as { revision: number; vix_unchanged: number | null } | undefined;
  const bars = ((barsResult.results ?? []) as BarRow[]);
  const quotes = ((quotesResult.results ?? []) as QuoteRow[]);
  const states = ((stateResult.results ?? []) as StateRow[]);
  return {
    cache: { bars, quotes, states, vixUnchanged: metadata?.vix_unchanged ?? 0 },
    sourceRevision: metadata?.revision ?? 0,
  };
}

/** Persist source rows and retry state together, then build a bounded cache
 * from the committed D1 rows and publish it with the generation CAS. */
export async function commitMarketUpdates(
  db: D1Database,
  input: {
    bars?: BarRow[];
    quotes?: QuoteRow[];
    attempts?: Array<{ job: Job; attempt: number; endedS: number; result: string }>;
    ingestStates?: StateRow[];
    expectedGeneration: number;
    generatedS: number;
    symbols: string[];
  },
): Promise<{ published: boolean; cache: BoardCache }> {
  const writes: D1PreparedStatement[] = [];
  for (const bar of input.bars ?? []) writes.push(db.prepare(`
    INSERT INTO bars(symbol,trading_day,close_e4,source,fetched_s) VALUES(?,?,?,?,?)
    ON CONFLICT(symbol,trading_day) DO UPDATE SET close_e4=excluded.close_e4,source=excluded.source,fetched_s=excluded.fetched_s
    WHERE (bars.source='eodhd' AND excluded.source='jquants') OR
      (excluded.source=bars.source AND excluded.fetched_s > bars.fetched_s AND excluded.close_e4 <> bars.close_e4)
  `).bind(bar.symbol,bar.trading_day,bar.close_e4,bar.source,bar.fetched_s));
  for (const quote of input.quotes ?? []) {
    if (quote.symbol === "VIX") writes.push(db.prepare(`
      INSERT INTO meta(k,v) VALUES('vix_observation',json_object('received',?1,'unchanged',
        CASE WHEN EXISTS (SELECT 1 FROM quotes WHERE symbol='VIX' AND asof_s>=?2)
          THEN COALESCE((SELECT json_extract(v,'$.unchanged') FROM meta WHERE k='vix_observation'),0)+1
          ELSE 0 END))
      ON CONFLICT(k) DO UPDATE SET v=excluded.v WHERE json_extract(meta.v,'$.received')<?1
    `).bind(quote.fetched_s, quote.asof_s));
    writes.push(db.prepare(`
    INSERT INTO quotes(symbol,trading_day,asof_s,price_e4,prev_e4,fetched_s,source) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(symbol) DO UPDATE SET trading_day=excluded.trading_day,asof_s=excluded.asof_s,price_e4=excluded.price_e4,
      prev_e4=excluded.prev_e4,fetched_s=excluded.fetched_s,source=excluded.source
    WHERE excluded.asof_s > quotes.asof_s AND excluded.fetched_s >= quotes.fetched_s
  `).bind(quote.symbol,quote.trading_day,quote.asof_s,quote.price_e4,quote.prev_e4,quote.fetched_s,quote.source));
  }
  for (const item of input.attempts ?? []) writes.push(db.prepare(`
    UPDATE job_attempts SET ended_s=?,result=? WHERE provider=? AND dataset=? AND symbol=? AND slot_s=? AND page_no=? AND attempt=? AND ended_s IS NULL
  `).bind(item.endedS,item.result,item.job.provider,item.job.dataset,item.job.symbol,item.job.slotS,item.job.pageNo ?? 0,item.attempt));
  for (const state of input.ingestStates ?? []) writes.push(db.prepare(`
    INSERT INTO ingest_state(provider,dataset,symbol,last_try_s,last_ok_s,next_try_s,failures,error_code)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(provider,dataset,symbol) DO UPDATE SET last_try_s=excluded.last_try_s,
      last_ok_s=CASE WHEN excluded.last_ok_s IS NOT NULL THEN MAX(COALESCE(ingest_state.last_ok_s,0),excluded.last_ok_s) ELSE ingest_state.last_ok_s END,
      next_try_s=excluded.next_try_s,failures=excluded.failures,error_code=excluded.error_code
    WHERE excluded.last_try_s >= ingest_state.last_try_s
  `).bind(state.provider,state.dataset,state.symbol,state.last_try_s,state.last_ok_s,state.next_try_s,state.failures,state.error_code));
  const projectionStart = writes.length;
  writes.push(...projectionStatements(db,input.symbols,61));
  const results = await db.batch(writes);
  if (results.slice(0, projectionStart).some((result) => !result.success)) throw new Error("market write batch failed");
  const projection = decodeMarketProjection(results.slice(projectionStart));
  const published = await db.prepare(`
    UPDATE board_state SET generation=generation+1,source_revision=?,generated_s=?,payload_json=?
    WHERE singleton=1 AND generation=? AND generated_s<=?
      AND EXISTS(SELECT 1 FROM meta WHERE k='source_revision' AND CAST(v AS INTEGER)=?)
    RETURNING 1 AS published
  `).bind(projection.sourceRevision, input.generatedS, JSON.stringify(projection.cache), input.expectedGeneration,
    input.generatedS, projection.sourceRevision).first<{ published: number }>();
  return { published: published?.published === 1, cache: projection.cache };
}
