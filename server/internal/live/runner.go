package live

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"net/http"
	"time"

	"github.com/enjoydarts/miruba/server/internal/config"
)

type Runner struct {
	DB       *sql.DB
	Config   config.Config
	Calendar *Calendar
	Client   *Client
	Now      func() time.Time
	Wait     func(context.Context, time.Duration) error
}

func NewRunner(db *sql.DB, c config.Config, calendar *Calendar) *Runner {
	return &Runner{DB: db, Config: c, Calendar: calendar, Client: NewClient(c.EODToken, c.JQAPIKey), Now: time.Now, Wait: contextWait}
}

func (r *Runner) Due(now time.Time) ([]Job, error) {
	catchup, err := r.missedDaily(now)
	if err != nil {
		return nil, err
	}
	jobs := append(catchup, PlanAt(now, r.Config.Schedule, r.Config.ExtraUS, r.Calendar, nil)...)
	due := jobs[:0]
	for _, job := range jobs {
		var reserved bool
		err := r.DB.QueryRow("SELECT EXISTS(SELECT 1 FROM job_attempts WHERE dataset=? AND symbol=? AND slot_s=?)",
			job.Dataset, job.Symbol, job.Slot.Unix()).Scan(&reserved)
		if err != nil {
			return nil, err
		}
		if reserved {
			continue
		}
		stateProvider := job.Provider
		credential := r.Config.EODToken
		if job.Dataset == "daily" && job.Symbol == "TOPX" && r.Config.JQAPIKey != "" && r.Config.JQRequestsDay > 0 {
			paused, err := providerPaused(context.Background(), r.DB, "jquants", r.Config.JQAPIKey, now)
			if err != nil {
				return nil, err
			}
			if !paused {
				stateProvider = "jquants"
				credential = r.Config.JQAPIKey
				var jqNext sql.NullInt64
				err = r.DB.QueryRow("SELECT next_try_s FROM ingest_state WHERE provider='jquants' AND dataset='daily' AND symbol='TOPX'").Scan(&jqNext)
				if err != nil && err != sql.ErrNoRows {
					return nil, err
				}
				if err == nil && jqNext.Valid && jqNext.Int64 > now.Unix() {
					stateProvider = "eodhd"
					credential = r.Config.EODToken
				}
			}
		}
		paused, err := providerPaused(context.Background(), r.DB, stateProvider, credential, now)
		if err != nil {
			return nil, err
		}
		if paused {
			continue
		}
		var next sql.NullInt64
		err = r.DB.QueryRow("SELECT next_try_s FROM ingest_state WHERE provider=? AND dataset=? AND symbol=?", stateProvider, job.Dataset, job.Symbol).Scan(&next)
		if err != nil && err != sql.ErrNoRows {
			return nil, err
		}
		if err == nil && next.Valid && next.Int64 > now.Unix() {
			continue
		}
		due = append(due, job)
	}
	return due, nil
}

func (r *Runner) SyncOnce(ctx context.Context, now time.Time) ([]Job, error) {
	if err := Prune(ctx, r.DB, now); err != nil {
		return nil, err
	}
	jobs, err := r.Due(now)
	if err != nil {
		return nil, err
	}
	var firstErr error
	for _, job := range jobs {
		if err := r.Execute(ctx, job, now); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return jobs, firstErr
}

func (r *Runner) Execute(ctx context.Context, job Job, now time.Time) error {
	if job.Dataset == "daily" && job.Symbol == "TOPX" && r.Config.JQAPIKey != "" && r.Config.JQRequestsDay > 0 {
		return r.executeTOPIX(ctx, job, now)
	}
	credential := r.Config.EODToken
	paused, err := providerPaused(ctx, r.DB, job.Provider, credential, now)
	if err != nil {
		return err
	}
	if paused {
		return fmt.Errorf("provider is paused")
	}
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			wait := []time.Duration{0, 5 * time.Second, 30 * time.Second}[attempt] + time.Duration(rand.Intn(3001))*time.Millisecond
			if r.Wait != nil {
				if err := r.Wait(ctx, wait); err != nil {
					return err
				}
			} else if err := contextWait(ctx, wait); err != nil {
				return err
			}
		}
		if err := ReserveAttempt(ctx, r.DB, job, now, r.Config.EODUnitsDay, attempt); err != nil {
			return err
		}
		err := r.executeAttempt(ctx, job, now)
		result := "ok"
		if err != nil {
			result = "error"
		}
		if finishErr := FinishAttempt(ctx, r.DB, job, attempt, now, result); err == nil {
			err = finishErr
		}
		if err == nil {
			return nil
		}
		lastErr = err
		if !isTransient(err) || attempt == 2 {
			break
		}
	}
	if err := r.saveIngestState(job, now, lastErr); err != nil {
		return err
	}
	if err := r.recordFailure(ctx, job, now, lastErr, credential); err != nil {
		return err
	}
	return lastErr
}

func (r *Runner) executeTOPIX(ctx context.Context, job Job, now time.Time) error {
	jqJob := job
	jqJob.Provider = "jquants"
	paused, err := providerPaused(ctx, r.DB, "jquants", r.Config.JQAPIKey, now)
	if err != nil {
		return err
	}
	jqDue := true
	if !paused {
		var next sql.NullInt64
		err = r.DB.QueryRowContext(ctx, "SELECT next_try_s FROM ingest_state WHERE provider='jquants' AND dataset='daily' AND symbol='TOPX'").Scan(&next)
		if err == sql.ErrNoRows || !next.Valid || next.Int64 <= now.Unix() {
			err = r.fetchTOPIX(ctx, jqJob, now)
		} else {
			jqDue = false
		}
		if err == nil {
			return nil
		}
		if jqDue {
			_ = r.saveIngestState(jqJob, now, err)
			if failureErr := r.recordFailure(ctx, jqJob, now, err, r.Config.JQAPIKey); failureErr != nil {
				return failureErr
			}
		}
	}
	eodPaused, err := providerPaused(ctx, r.DB, "eodhd", r.Config.EODToken, now)
	if err != nil {
		return err
	}
	if eodPaused {
		return fmt.Errorf("provider is paused")
	}
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			delay := []time.Duration{0, 5 * time.Second, 30 * time.Second}[attempt] + time.Duration(rand.Intn(3001))*time.Millisecond
			if err := r.wait(ctx, delay); err != nil {
				return err
			}
		}
		if err := ReserveAttempt(ctx, r.DB, job, now, r.Config.EODUnitsDay, attempt); err != nil {
			return err
		}
		err := r.fetchDailyEOD(ctx, job, now)
		result := "ok"
		if err != nil {
			result = "error"
		}
		_ = FinishAttempt(ctx, r.DB, job, attempt, now, result)
		if err == nil {
			return nil
		}
		if !isTransient(err) || attempt == 2 {
			_ = r.saveIngestState(job, now, err)
			_ = r.recordFailure(ctx, job, now, err, r.Config.EODToken)
			return err
		}
	}
	return nil
}

func (r *Runner) executeAttempt(ctx context.Context, job Job, now time.Time) error {
	switch job.Dataset {
	case "delayed":
		return r.fetchDelayed(ctx, job, now)
	case "daily":
		return r.fetchDaily(ctx, job, now)
	default:
		return fmt.Errorf("unsupported ingestion dataset")
	}
}

func isTransient(err error) bool {
	var upstream *UpstreamError
	return errors.As(err, &upstream) && upstream.Transient
}
func contextWait(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (r *Runner) wait(ctx context.Context, d time.Duration) error {
	if r.Wait != nil {
		return r.Wait(ctx, d)
	}
	return contextWait(ctx, d)
}

func (r *Runner) recordFailure(ctx context.Context, job Job, now time.Time, err error, credential string) error {
	var upstream *UpstreamError
	if !errors.As(err, &upstream) {
		return nil
	}
	if upstream.Status == http.StatusUnauthorized || upstream.Status == http.StatusForbidden {
		return pauseProvider(ctx, r.DB, job.Provider, "auth", credential, time.Unix(1<<62, 0))
	}
	if upstream.Status == http.StatusPaymentRequired {
		until := time.Date(now.UTC().Year(), now.UTC().Month(), now.UTC().Day()+1, 0, 0, 0, 0, time.UTC)
		return pauseProvider(ctx, r.DB, job.Provider, "budget", credential, until)
	}
	if upstream.Status == http.StatusTooManyRequests {
		delay := upstream.RetryAfter
		if delay <= 0 {
			delay = time.Minute
		}
		return setNextTry(ctx, r.DB, job, now.Add(delay))
	}
	return nil
}

func (r *Runner) fetchDelayed(ctx context.Context, job Job, now time.Time) error {
	code, market, ok := symbolInfo(job.Symbol)
	if !ok {
		return fmt.Errorf("unknown symbol")
	}
	body, status, headers, err := r.Client.Delayed(ctx, []string{code})
	if err != nil {
		return err
	}
	if status >= 300 {
		return statusError("eodhd", status, headers, now)
	}
	var items []Delayed
	if err = json.Unmarshal(body, &items); err != nil {
		var one Delayed
		if err = json.Unmarshal(body, &one); err != nil {
			return err
		}
		items = []Delayed{one}
	}
	for _, item := range items {
		q, err := ParseDelayed(item, code, market, now)
		if err != nil {
			return err
		}
		q.Symbol = job.Symbol
		tx, txErr := r.DB.BeginTx(ctx, nil)
		if txErr != nil {
			return txErr
		}
		defer tx.Rollback()
		var prevDay string
		if market == "FX" {
			_ = tx.QueryRowContext(ctx, "SELECT trading_day FROM bars WHERE symbol=? AND trading_day<? ORDER BY trading_day DESC LIMIT 1", q.Symbol, q.TradingDay).Scan(&prevDay)
		} else if r.Calendar != nil {
			if day, ok := r.Calendar.PreviousTradingDay(market, q.TradingDay); ok {
				prevDay = day
			}
		}
		if prevDay != "" {
			var previous int64
			if err = tx.QueryRowContext(ctx, "SELECT close_e4 FROM bars WHERE symbol=? AND trading_day=?", q.Symbol, prevDay).Scan(&previous); err == nil {
				q.PreviousE4 = &previous
			}
		}
		if job.Symbol == "VIX" {
			var previousAsOf sql.NullInt64
			_ = tx.QueryRowContext(ctx, "SELECT asof_s FROM quotes WHERE symbol='VIX'").Scan(&previousAsOf)
			unchanged := int64(0)
			if previousAsOf.Valid && previousAsOf.Int64 >= q.AsOf.Unix() {
				var value string
				if tx.QueryRowContext(ctx, "SELECT v FROM meta WHERE k='vix_unchanged_attempts'").Scan(&value) == nil {
					unchanged, _ = parseInt64(value)
				}
				unchanged++
			}
			_, err = tx.ExecContext(ctx, "INSERT INTO meta(k,v) VALUES('vix_unchanged_attempts',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", fmt.Sprint(unchanged))
			if err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO quotes(symbol,trading_day,asof_s,price_e4,prev_e4,fetched_s,source) VALUES(?,?,?,?,?,?, 'eodhd') ON CONFLICT(symbol) DO UPDATE SET trading_day=excluded.trading_day,asof_s=excluded.asof_s,price_e4=excluded.price_e4,prev_e4=excluded.prev_e4,fetched_s=excluded.fetched_s WHERE excluded.asof_s>quotes.asof_s", q.Symbol, q.TradingDay, q.AsOf.Unix(), q.PriceE4, q.PreviousE4, now.Unix())
		if err != nil {
			return err
		}
		if err = advanceSequenceTx(tx); err != nil {
			return err
		}
		if err = saveIngestStateTx(ctx, tx, job, now, nil); err != nil {
			return err
		}
		return tx.Commit()
	}
	return fmt.Errorf("EODHD omitted requested symbol")
}

func (r *Runner) fetchDaily(ctx context.Context, job Job, now time.Time) error {
	return r.fetchDailyEOD(ctx, job, now)
}

func (r *Runner) fetchDailyEOD(ctx context.Context, job Job, now time.Time) error {
	code, _, ok := symbolInfo(job.Symbol)
	if !ok {
		return fmt.Errorf("unknown symbol")
	}
	end := dailyDate(job)
	to := end.Format("2006-01-02")
	from, err := r.dailyLookbackStart(job.Symbol, end)
	if err != nil {
		return err
	}
	body, status, headers, err := r.Client.EOD(ctx, code, from, to)
	if err != nil {
		return err
	}
	if status >= 300 {
		return statusError("eodhd", status, headers, now)
	}
	bars, err := ParseEODBars(body)
	if err != nil {
		return err
	}
	return r.storeBars(job, "eodhd", bars, now)
}

func (r *Runner) fetchTOPIX(ctx context.Context, job Job, now time.Time) error {
	end := dailyDate(job)
	to := end.Format("2006-01-02")
	from, err := r.dailyLookbackStart("TOPX", end)
	if err != nil {
		return err
	}
	page := ""
	all := []Bar{}
	for i := 0; i < 100; i++ {
		pageCost := job
		pageCost.Provider = "jquants"
		pageCost.Slot = job.Slot.Add(time.Duration(i) * time.Second)
		var bars []Bar
		var next string
		var pageErr error
		for attempt := 0; attempt < 3; attempt++ {
			if attempt > 0 {
				delay := []time.Duration{0, 5 * time.Second, 30 * time.Second}[attempt] + time.Duration(rand.Intn(3001))*time.Millisecond
				if err := r.wait(ctx, delay); err != nil {
					return err
				}
			}
			if err := ReserveAttempt(ctx, r.DB, pageCost, now, r.Config.JQRequestsDay, attempt); err != nil {
				return err
			}
			body, responsePage, status, headers, requestErr := r.Client.TOPIX(ctx, from, to, page)
			pageErr = requestErr
			if pageErr == nil && status >= 300 {
				pageErr = statusError("jquants", status, headers, now)
			}
			if pageErr == nil {
				bars, next, pageErr = ParseJQuantsBars(body)
			}
			if next == "" {
				next = responsePage
			}
			result := "ok"
			if pageErr != nil {
				result = "error"
			}
			_ = FinishAttempt(ctx, r.DB, pageCost, attempt, now, result)
			if pageErr == nil {
				break
			}
			if !isTransient(pageErr) || attempt == 2 {
				return pageErr
			}
		}
		if pageErr != nil {
			return pageErr
		}
		all = append(all, bars...)
		if next == "" {
			pageCost.Slot = job.Slot
			return r.storeBars(pageCost, "jquants", all, now)
		}
		page = next
	}
	return fmt.Errorf("J-Quants pagination exceeded page limit")
}

func (r *Runner) dailyLookbackStart(symbol string, end time.Time) (string, error) {
	var count int
	if err := r.DB.QueryRow("SELECT COUNT(*) FROM bars WHERE symbol=?", symbol).Scan(&count); err != nil {
		return "", err
	}
	days := 10
	if count == 0 {
		days = 120
	}
	return end.AddDate(0, 0, -days).Format("2006-01-02"), nil
}

func (r *Runner) storeBars(job Job, source string, bars []Bar, now time.Time) error {
	if len(bars) == 0 {
		return fmt.Errorf("provider returned no bars")
	}
	tx, err := r.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	changed := false
	end := dailyDate(job).Format("2006-01-02")
	var eligible int
	for _, b := range bars {
		if b.Day > end {
			continue
		}
		eligible++
		res, e := tx.Exec("INSERT INTO bars(symbol,trading_day,close_e4,source,fetched_s) VALUES(?,?,?,?,?) ON CONFLICT(symbol,trading_day) DO UPDATE SET close_e4=excluded.close_e4,source=excluded.source,fetched_s=excluded.fetched_s WHERE (bars.source=excluded.source OR excluded.source='jquants') AND bars.close_e4<>excluded.close_e4", job.Symbol, b.Day, b.CloseE4, source, now.Unix())
		if e != nil {
			return e
		}
		n, _ := res.RowsAffected()
		changed = changed || n > 0
	}
	if eligible == 0 {
		return fmt.Errorf("provider returned no eligible bars")
	}
	if _, err = tx.Exec("DELETE FROM bars WHERE trading_day < ? AND trading_day < (SELECT MAX(keep.trading_day) FROM bars keep WHERE keep.symbol=bars.symbol)", now.UTC().AddDate(0, 0, -400).Format("2006-01-02")); err != nil {
		return err
	}
	if changed {
		if err = advanceSequenceTx(tx); err != nil {
			return err
		}
	}
	if err = saveIngestStateTx(context.Background(), tx, job, now, nil); err != nil {
		return err
	}
	return tx.Commit()
}

func advanceSequenceTx(tx *sql.Tx) error {
	_, err := tx.Exec("UPDATE meta SET v=CAST(v AS INTEGER)+1 WHERE k='snapshot_seq'")
	return err
}
func (r *Runner) saveIngestState(job Job, now time.Time, jobErr error) error {
	tx, err := r.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = saveIngestStateTx(context.Background(), tx, job, now, jobErr); err != nil {
		return err
	}
	return tx.Commit()
}
func saveIngestStateTx(ctx context.Context, tx *sql.Tx, job Job, now time.Time, jobErr error) error {
	code := ""
	if jobErr != nil {
		code = "upstream_error"
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO ingest_state(provider,dataset,symbol,last_try_s,last_ok_s,next_try_s,failures,error_code) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(provider,dataset,symbol) DO UPDATE SET last_try_s=excluded.last_try_s,last_ok_s=CASE WHEN excluded.error_code IS NULL THEN excluded.last_try_s ELSE ingest_state.last_ok_s END,next_try_s=excluded.next_try_s,failures=CASE WHEN excluded.error_code IS NULL THEN 0 ELSE ingest_state.failures+1 END,error_code=excluded.error_code", job.Provider, job.Dataset, job.Symbol, now.Unix(), nullableOnSuccess(jobErr, now.Unix()), now.Add(time.Minute).Unix(), boolInt(jobErr != nil), nullableString(code))
	return err
}
func nullableOnSuccess(err error, n int64) any {
	if err != nil {
		return nil
	}
	return n
}
func nullableString(s string) any {
	if s == "" {
		return nil
	}
	return s
}
func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
func symbolInfo(id string) (string, string, bool) {
	switch id {
	case "N225":
		return "N225.INDX", "JP", true
	case "TOPX":
		return "TOPX.INDX", "JP", true
	case "GSPC":
		return "GSPC.INDX", "US", true
	case "IXIC":
		return "IXIC.INDX", "US", true
	case "SOX":
		return "SOX.INDX", "US", true
	case "VIX":
		return "VIX.INDX", "US", true
	case "DJI":
		return "DJI.INDX", "US", true
	case "NDX":
		return "NDX.INDX", "US", true
	case "NYFANG":
		return "NYFANG.INDX", "US", true
	case "USDJPY":
		return "USDJPY.FOREX", "FX", true
	}
	return "", "", false
}
