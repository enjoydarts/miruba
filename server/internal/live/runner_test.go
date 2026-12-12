package live

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/enjoydarts/miruba/server/internal/config"
	_ "modernc.org/sqlite"
)

func runnerDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	if _, err = db.Exec("PRAGMA foreign_keys=ON"); err != nil {
		db.Close()
		t.Fatal(err)
	}
	if err = applyTestMigration(db); err != nil {
		db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestRetryReservationsChargeEachAttemptAndPersistResult(t *testing.T) {
	db := runnerDB(t)
	calls := 0
	transport := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		status, body := http.StatusInternalServerError, "temporary"
		if calls == 3 {
			status = http.StatusOK
			body = `{"code":"N225.INDX","timestamp":1796950800,"close":52364,"previousClose":52208}`
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})
	calendar := testCalendar(t)
	cfg := config.Config{Mode: "live", EODToken: "dummy-token", EODUnitsDay: 3}
	r := NewRunner(db, cfg, calendar)
	r.Client.HTTP = &http.Client{Transport: transport}
	r.Wait = func(context.Context, time.Duration) error { return nil }
	now := time.Unix(1796950860, 0).UTC()
	job := Job{Provider: "eodhd", Dataset: "delayed", Symbol: "N225", Slot: now.Truncate(time.Minute), Units: 1}
	if err := r.Execute(context.Background(), job, now); err != nil {
		t.Fatal(err)
	}
	if calls != 3 {
		t.Fatalf("provider calls=%d, want 3", calls)
	}
	var used int
	if err := db.QueryRow("SELECT used FROM budget WHERE provider='eodhd'").Scan(&used); err != nil || used != 3 {
		t.Fatalf("charged budget=%d err=%v", used, err)
	}
	var attempts int
	if err := db.QueryRow("SELECT COUNT(*) FROM job_attempts WHERE provider='eodhd' AND result='ok'").Scan(&attempts); err != nil || attempts != 1 {
		t.Fatalf("successful attempts=%d err=%v", attempts, err)
	}
	var quoteCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM quotes WHERE symbol='N225'").Scan(&quoteCount); err != nil || quoteCount != 1 {
		t.Fatalf("stored quote count=%d err=%v", quoteCount, err)
	}
}

func TestReservedAttemptIsNotResentAfterRestart(t *testing.T) {
	db := runnerDB(t)
	now := time.Date(2026, 12, 11, 1, 15, 0, 0, time.UTC)
	job := Job{Provider: "eodhd", Dataset: "delayed", Symbol: "N225", Slot: now, Units: 1}
	if err := ReserveAttempt(context.Background(), db, job, now, 5, 0); err != nil {
		t.Fatal(err)
	}
	calls := 0
	r := NewRunner(db, config.Config{Mode: "live", EODToken: "dummy", EODUnitsDay: 5}, testCalendar(t))
	r.Client.HTTP = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) { calls++; return nil, errors.New("must not be called") })}
	if err := r.Execute(context.Background(), job, now); err == nil {
		t.Fatal("reserved attempt was resent")
	}
	if calls != 0 {
		t.Fatalf("provider calls after restart=%d", calls)
	}
	var used int
	if err := db.QueryRow("SELECT used FROM budget WHERE provider='eodhd'").Scan(&used); err != nil || used != 1 {
		t.Fatalf("budget charged again: used=%d err=%v", used, err)
	}
}

func TestAuthorizationFailurePausesUntilCredentialChanges(t *testing.T) {
	db := runnerDB(t)
	calls := 0
	r := NewRunner(db, config.Config{Mode: "live", EODToken: "first-token", EODUnitsDay: 5}, testCalendar(t))
	r.Client.HTTP = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: http.StatusUnauthorized, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
	})}
	now := time.Date(2026, 12, 11, 1, 15, 0, 0, time.UTC)
	job := Job{Provider: "eodhd", Dataset: "delayed", Symbol: "N225", Slot: now, Units: 1}
	if err := r.Execute(context.Background(), job, now); err == nil {
		t.Fatal("unauthorized response succeeded")
	}
	job.Slot = job.Slot.Add(time.Minute)
	if err := r.Execute(context.Background(), job, now.Add(time.Minute)); err == nil || !strings.Contains(err.Error(), "paused") {
		t.Fatalf("expected persistent pause, got %v", err)
	}
	if calls != 1 {
		t.Fatalf("requests while paused=%d", calls)
	}
	r.Config.EODToken = "rotated-token"
	r.Client.EODToken = "rotated-token"
	r.Client.HTTP = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		body := `{"code":"N225.INDX","timestamp":1796950800,"close":52364}`
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})}
	job.Slot = job.Slot.Add(time.Minute)
	if err := r.Execute(context.Background(), job, now.Add(2*time.Minute)); err != nil {
		t.Fatalf("rotated credential did not resume: %v", err)
	}
	if calls != 2 {
		t.Fatalf("provider calls after credential rotation=%d", calls)
	}
}

func TestRateLimitPersistsRetryAfter(t *testing.T) {
	db := runnerDB(t)
	r := NewRunner(db, config.Config{Mode: "live", EODToken: "token", EODUnitsDay: 5}, testCalendar(t))
	r.Client.HTTP = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		h := make(http.Header)
		h.Set("Retry-After", "120")
		return &http.Response{StatusCode: http.StatusTooManyRequests, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
	})}
	now := time.Date(2026, 12, 11, 1, 15, 0, 0, time.UTC)
	job := Job{Provider: "eodhd", Dataset: "delayed", Symbol: "N225", Slot: now, Units: 1}
	if err := r.Execute(context.Background(), job, now); err == nil {
		t.Fatal("429 response succeeded")
	}
	var next int64
	if err := db.QueryRow("SELECT next_try_s FROM ingest_state WHERE provider='eodhd' AND dataset='delayed' AND symbol='N225'").Scan(&next); err != nil {
		t.Fatal(err)
	}
	if next != now.Add(120*time.Second).Unix() {
		t.Fatalf("retry time=%s", time.Unix(next, 0).UTC())
	}
}

func TestTOPIXPrefersJQuantsWithoutChargingEODHD(t *testing.T) {
	db := runnerDB(t)
	r := NewRunner(db, config.Config{Mode: "live", EODToken: "eod-token", EODUnitsDay: 5, JQAPIKey: "jq-token", JQRequestsDay: 5}, testCalendar(t))
	r.Client.HTTP = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		body := `{"data":[{"Date":"2026-12-10","C":3321.13}]}`
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})}
	now := time.Date(2026, 12, 11, 1, 15, 0, 0, time.UTC)
	job := Job{Provider: "eodhd", Dataset: "daily", Symbol: "TOPX", Slot: now, Units: 1}
	if err := r.Execute(context.Background(), job, now); err != nil {
		t.Fatal(err)
	}
	var provider string
	var price int64
	if err := db.QueryRow("SELECT source,close_e4 FROM bars WHERE symbol='TOPX'").Scan(&provider, &price); err != nil || provider != "jquants" || price != 33211300 {
		t.Fatalf("TOPIX source=%s price=%d err=%v", provider, price, err)
	}
	var jqUsed int
	if err := db.QueryRow("SELECT used FROM budget WHERE provider='jquants'").Scan(&jqUsed); err != nil || jqUsed != 1 {
		t.Fatalf("J-Quants units=%d err=%v", jqUsed, err)
	}
	var eodRows int
	if err := db.QueryRow("SELECT COUNT(*) FROM budget WHERE provider='eodhd'").Scan(&eodRows); err != nil || eodRows != 0 {
		t.Fatalf("EODHD budget rows=%d err=%v", eodRows, err)
	}
}

func TestTOPIXJQuantsAuthorizationFallsBackAndPauses(t *testing.T) {
	db := runnerDB(t)
	calls := 0
	r := NewRunner(db, config.Config{Mode: "live", EODToken: "eod-token", EODUnitsDay: 5, JQAPIKey: "jq-token", JQRequestsDay: 5}, testCalendar(t))
	r.Client.HTTP = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		status := http.StatusUnauthorized
		body := ""
		if strings.Contains(req.URL.Path, "/eod/") {
			status = http.StatusOK
			body = `[{"date":"2026-12-10","close":3321.13}]`
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})}
	now := time.Date(2026, 12, 11, 1, 15, 0, 0, time.UTC)
	job := Job{Provider: "eodhd", Dataset: "daily", Symbol: "TOPX", Slot: now, Units: 1}
	if err := r.Execute(context.Background(), job, now); err != nil {
		t.Fatal(err)
	}
	paused, err := providerPaused(context.Background(), db, "jquants", "jq-token", now)
	if err != nil || !paused {
		t.Fatalf("J-Quants pause=%v err=%v", paused, err)
	}
	var source string
	if err := db.QueryRow("SELECT source FROM bars WHERE symbol='TOPX'").Scan(&source); err != nil || source != "eodhd" {
		t.Fatalf("fallback source=%q err=%v", source, err)
	}
	if calls != 2 {
		t.Fatalf("provider calls=%d, want J-Quants plus EODHD", calls)
	}
}

func TestRetentionKeepsLatestBarAndPrunesAttempts(t *testing.T) {
	db := runnerDB(t)
	r := NewRunner(db, config.Config{}, testCalendar(t))
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	job := Job{Provider: "eodhd", Dataset: "daily", Symbol: "N225", Slot: now}
	if err := r.storeBars(job, "eodhd", []Bar{{Day: "2025-01-01", CloseE4: 10000}, {Day: "2025-02-01", CloseE4: 11000}}, now); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM bars WHERE symbol='N225'").Scan(&count); err != nil || count != 1 {
		t.Fatalf("retained bars=%d err=%v", count, err)
	}
	old := now.AddDate(0, 0, -40)
	attempt := Job{Provider: "eodhd", Dataset: "delayed", Symbol: "N225", Slot: old, Units: 1}
	if err := ReserveAttempt(context.Background(), db, attempt, old, 10, 0); err != nil {
		t.Fatal(err)
	}
	if err := Prune(context.Background(), db, now); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM job_attempts").Scan(&count); err != nil || count != 0 {
		t.Fatalf("old attempts retained=%d err=%v", count, err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM budget WHERE day_utc<?", now.UTC().AddDate(0, 0, -35).Format("2006-01-02")).Scan(&count); err != nil || count != 0 {
		t.Fatalf("old budget rows retained=%d err=%v", count, err)
	}
}

func TestDueRespectsPersistedRetryTimeAndReportsDBErrors(t *testing.T) {
	db := runnerDB(t)
	cfg := config.Config{Mode: "live", Schedule: "active", EODToken: "token", EODUnitsDay: 5}
	r := NewRunner(db, cfg, testCalendar(t))
	now := time.Date(2026, 12, 11, 0, 15, 0, 0, time.UTC) // 09:15 JST
	if _, err := db.Exec("INSERT INTO ingest_state(provider,dataset,symbol,last_try_s,next_try_s,failures) VALUES('eodhd','delayed','N225',?,?,0)", now.Unix(), now.Add(10*time.Minute).Unix()); err != nil {
		t.Fatal(err)
	}
	jobs, err := r.Due(now)
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range jobs {
		if job.Symbol == "N225" && job.Dataset == "delayed" {
			t.Fatalf("retried before next_try_s: %#v", jobs)
		}
	}
	jobs, err = r.Due(now.Add(15 * time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	resumed := false
	for _, job := range jobs {
		if job.Symbol == "N225" && job.Dataset == "delayed" {
			resumed = true
		}
	}
	if !resumed {
		t.Fatalf("did not resume after next_try_s: %#v", jobs)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = r.Due(now); err == nil {
		t.Fatal("Due hid its database read error")
	}
}

func TestInitialAndRoutineDailyLookback(t *testing.T) {
	db := runnerDB(t)
	r := NewRunner(db, config.Config{}, testCalendar(t))
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)
	from, err := r.dailyLookbackStart("N225", now.In(mustLocation("Asia/Tokyo")))
	if err != nil {
		t.Fatal(err)
	}
	if from != "2026-08-13" {
		t.Fatalf("initial lookback starts %s", from)
	}
	if _, err = db.Exec("INSERT INTO bars(symbol,trading_day,close_e4,source,fetched_s) VALUES('N225','2026-12-10',10000,'eodhd',?)", now.Unix()); err != nil {
		t.Fatal(err)
	}
	from, err = r.dailyLookbackStart("N225", now.In(mustLocation("Asia/Tokyo")))
	if err != nil {
		t.Fatal(err)
	}
	if from != "2026-12-01" {
		t.Fatalf("routine lookback starts %s", from)
	}
}

func TestDueKeepsTOPIXFallbackWhenJQuantsPaused(t *testing.T) {
	db := runnerDB(t)
	now := time.Date(2026, 12, 11, 18, 30, 0, 0, time.FixedZone("JST", 9*60*60))
	cfg := config.Config{Mode: "live", Schedule: "daily", EODToken: "eod-token", EODUnitsDay: 5, JQAPIKey: "jq-token", JQRequestsDay: 5}
	r := NewRunner(db, cfg, testCalendar(t))
	if err := pauseProvider(context.Background(), db, "jquants", "auth", cfg.JQAPIKey, time.Unix(1<<62, 0)); err != nil {
		t.Fatal(err)
	}
	jobs, err := r.Due(now)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, job := range jobs {
		if job.Symbol == "TOPX" {
			found = true
		}
	}
	if !found {
		t.Fatalf("TOPIX fallback was suppressed: %#v", jobs)
	}
}

func TestRetryAfterAndHTTPClassification(t *testing.T) {
	now := time.Now().UTC()
	h := make(http.Header)
	h.Set("Retry-After", strconv.Itoa(75))
	err := statusError("eodhd", http.StatusTooManyRequests, h, now)
	var upstream *UpstreamError
	if !errors.As(err, &upstream) || upstream.Transient || upstream.RetryAfter != 75*time.Second {
		t.Fatalf("bad 429 classification: %#v", upstream)
	}
	err = statusError("eodhd", http.StatusServiceUnavailable, nil, now)
	if !errors.As(err, &upstream) || !upstream.Transient {
		t.Fatalf("5xx should be transient: %#v", upstream)
	}
}

func TestMissedDailySkipsReservedSlotsAndRechecksMissingBars(t *testing.T) {
	db := runnerDB(t)
	r := NewRunner(db, config.Config{Schedule: "daily", EODToken: "fixture", EODUnitsDay: 10}, testCalendar(t))
	start := time.Date(2026, 12, 11, 9, 30, 0, 0, time.UTC)
	n225 := func(now time.Time) (Job, bool) {
		t.Helper()
		jobs, err := r.Due(now)
		if err != nil {
			t.Fatal(err)
		}
		for _, job := range jobs {
			if job.Symbol == "N225" && job.Dataset == "daily" {
				return job, true
			}
		}
		return Job{}, false
	}
	for _, delay := range []time.Duration{0, 30 * time.Minute, 90 * time.Minute} {
		slot := start.Add(delay)
		now := slot.Add(2 * time.Minute)
		job, found := n225(now)
		if !found || !job.Slot.Equal(slot) {
			t.Fatalf("at %v found %v for expected slot %v", now, job, slot)
		}
		if err := ReserveAttempt(context.Background(), db, job, now, 10, 0); err != nil {
			t.Fatal(err)
		}
		if _, found = n225(now.Add(time.Minute)); found {
			t.Fatal("offered a reserved slot again")
		}
	}
	if _, err := db.Exec("DELETE FROM job_attempts"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO bars VALUES ('N225','2026-12-11',10000,'eodhd',?)", start.Unix()); err != nil {
		t.Fatal(err)
	}
	if _, found := n225(start.Add(90 * time.Minute)); found {
		t.Fatal("offered a recheck for an existing bar")
	}
}
