package live

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func testCalendar(t *testing.T) *Calendar {
	t.Helper()
	c, err := LoadCalendar("../../../config/calendar.json")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestCalendarSessions(t *testing.T) {
	c := testCalendar(t)
	cases := []struct{ market, stamp, state, next string }{
		{"JP", "2026-12-10T23:59:00Z", "pre", "2026-12-11T00:00:00Z"},
		{"JP", "2026-12-11T02:30:00Z", "break", "2026-12-11T03:30:00Z"},
		{"US", "2026-11-27T18:00:00Z", "post", "2026-11-30T14:30:00Z"},
		{"US", "2026-12-12T15:00:00Z", "closed", "2026-12-14T14:30:00Z"},
		{"JP", "2028-01-01T00:00:00Z", "unknown", ""},
	}
	for _, tc := range cases {
		t.Run(tc.market+tc.stamp, func(t *testing.T) {
			now, _ := time.Parse(time.RFC3339, tc.stamp)
			s := c.Session(tc.market, now)
			if s.State != tc.state {
				t.Fatalf("state %q, want %q", s.State, tc.state)
			}
			if tc.next == "" {
				if s.NextAt != nil {
					t.Fatalf("unexpected next event %v", s.NextAt)
				}
				return
			}
			want, _ := time.Parse(time.RFC3339, tc.next)
			if s.NextAt == nil || !s.NextAt.Equal(want) {
				t.Fatalf("next %v, want %v", s.NextAt, want)
			}
		})
	}
}

func TestPreviousTradingDay(t *testing.T) {
	c := testCalendar(t)
	got, ok := c.PreviousTradingDay("US", "2026-11-30")
	if !ok || got != "2026-11-27" {
		t.Fatalf("previous session = %q, %v", got, ok)
	}
	got, ok = c.PreviousTradingDay("US", "2026-11-27")
	if !ok || got != "2026-11-25" {
		t.Fatalf("previous session before Thanksgiving = %q, %v", got, ok)
	}
}

func TestFixedPointParsing(t *testing.T) {
	for input, want := range map[string]int64{"157.12345": 1571235, "1.00005": 10001, "1.00004": 10000} {
		got, err := PriceE4(json.Number(input))
		if err != nil || got != want {
			t.Fatalf("PriceE4(%s) = %d, %v, want %d", input, got, err, want)
		}
	}
	if _, err := PriceE4(json.Number("0")); err == nil {
		t.Fatal("accepted zero")
	}
	got, err := ChangeBP(10005, 10000)
	if err != nil || got != 5 {
		t.Fatalf("positive change = %d, %v", got, err)
	}
	got, err = ChangeBP(9995, 10000)
	if err != nil || got != -5 {
		t.Fatalf("negative change = %d, %v", got, err)
	}
}

func TestParseProviderBars(t *testing.T) {
	eod := []byte(`[{"date":"2026-12-09","close":3210.1},{"date":"2026-12-10","close":3321.13,"adjusted_close":3300}]`)
	bars, err := ParseEODBars(eod)
	if err != nil || len(bars) != 2 || bars[1].CloseE4 != 33211300 {
		t.Fatalf("EOD bars %#v, %v", bars, err)
	}
	jq := []byte(`{"data":[{"Date":"2026-12-09","C":3210.1},{"Date":"2026-12-10","C":3321.13}],"pagination_key":"next"}`)
	bars, page, err := ParseJQuantsBars(jq)
	if err != nil || page != "next" || bars[1].CloseE4 != 33211300 {
		t.Fatalf("JQ bars %#v, %q, %v", bars, page, err)
	}
	bad := []byte(`[{"date":"2026-12-10","close":3},{"date":"2026-12-09","close":4}]`)
	if _, err := ParseEODBars(bad); err == nil {
		t.Fatal("accepted reverse-ordered EOD bars")
	}
}

func TestPlanUsesMarketCalendar(t *testing.T) {
	c := testCalendar(t)
	now, _ := time.Parse(time.RFC3339, "2026-12-11T00:15:00Z") // 09:15 JST
	jobs := PlanAt(now, "active", false, c, nil)
	if len(jobs) != 1 || jobs[0].Symbol != "N225" || jobs[0].Dataset != "delayed" {
		t.Fatalf("unexpected JP jobs: %#v", jobs)
	}
	now, _ = time.Parse(time.RFC3339, "2026-12-12T00:30:00Z") // Saturday UTC FX daily
	jobs = PlanAt(now, "daily", false, c, map[string]bool{"USDJPY": true})
	if len(jobs) != 1 || jobs[0].Symbol != "USDJPY" {
		t.Fatalf("unexpected FX jobs: %#v", jobs)
	}
}

func TestActivePlanBoundariesAndEarlyClose(t *testing.T) {
	c := testCalendar(t)
	cases := []struct {
		stamp          string
		wantUS, wantJP int
	}{
		{"2026-12-11T00:15:00Z", 0, 1}, // JP 09:15
		{"2026-12-11T02:30:00Z", 0, 1}, // JP lunch begins at 11:30
		{"2026-12-11T06:30:00Z", 0, 1}, // JP close
		{"2026-12-11T06:55:00Z", 0, 1}, // JP close follow-up
		{"2026-11-27T14:30:00Z", 0, 0}, // US 09:30 before first quote
		{"2026-11-27T14:45:00Z", 4, 0}, // US 09:45
		{"2026-11-27T17:45:00Z", 4, 0}, // short day 12:45
		{"2026-11-27T18:00:00Z", 4, 0}, // short close 13:00
		{"2026-11-27T18:30:00Z", 4, 0}, // 30m after short close
	}
	for _, tc := range cases {
		now, _ := time.Parse(time.RFC3339, tc.stamp)
		jobs := PlanAt(now, "active", false, c, nil)
		us, jp := 0, 0
		for _, j := range jobs {
			if j.Symbol == "N225" {
				jp++
			}
			if j.Symbol == "GSPC" || j.Symbol == "IXIC" || j.Symbol == "SOX" || j.Symbol == "VIX" {
				us++
			}
		}
		if us != tc.wantUS || jp != tc.wantJP {
			t.Errorf("%s produced US=%d JP=%d, want US=%d JP=%d", tc.stamp, us, jp, tc.wantUS, tc.wantJP)
		}
	}
}

func TestDailyPlanSkipsExchangeHoliday(t *testing.T) {
	c := testCalendar(t)
	now, _ := time.Parse(time.RFC3339, "2026-12-31T09:30:00Z") // JP 18:30
	jobs := PlanAt(now, "daily", false, c, map[string]bool{"N225": true, "TOPX": true})
	if len(jobs) != 0 {
		t.Fatalf("holiday produced daily jobs: %#v", jobs)
	}
}

func TestDailyPlanRunsForCorrectionEvenWhenBarsExist(t *testing.T) {
	c := testCalendar(t)
	now, _ := time.Parse(time.RFC3339, "2026-12-11T09:30:00Z") // JP 18:30
	jobs := PlanAt(now, "daily", false, c, map[string]bool{"N225": false, "TOPX": false})
	if len(jobs) != 2 || jobs[0].Symbol != "N225" || jobs[1].Symbol != "TOPX" {
		t.Fatalf("correction plan %#v", jobs)
	}
}

func TestBuildSnapshotUsesConsistentMarketData(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err = db.Exec("PRAGMA foreign_keys=ON"); err != nil {
		t.Fatal(err)
	}
	if err = applyTestMigration(db); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO bars(symbol,trading_day,close_e4,source,fetched_s) VALUES('N225','2026-12-10',522080000,'eodhd',1796860000),('N225','2026-12-11',523640000,'eodhd',1796940000)"); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO quotes(symbol,trading_day,asof_s,price_e4,prev_e4,fetched_s,source) VALUES('N225','2026-12-11',1796950800,523640000,522080000,1796950800,'eodhd')"); err != nil {
		t.Fatal(err)
	}
	now, _ := time.Parse(time.RFC3339, "2026-12-11T01:15:00Z")
	body, err := BuildSnapshot(db, testCalendar(t), false, "active", now)
	if err != nil {
		t.Fatal(err)
	}
	var board struct {
		Seq    int64  `json:"seq"`
		Focus  string `json:"focus"`
		Poll   int    `json:"poll_s"`
		Quotes []struct {
			ID, Kind string
			Price    *int64          `json:"price_e4"`
			Change   *int64          `json:"change_bp"`
			Series   []pointSnapshot `json:"series"`
		} `json:"quotes"`
	}
	if err = json.Unmarshal(body, &board); err != nil {
		t.Fatal(err)
	}
	if board.Seq != 0 || board.Focus != "N225" || board.Poll != 30 || len(board.Quotes) != 7 {
		t.Fatalf("unexpected board header: %#v", board)
	}
	q := board.Quotes[0]
	if q.ID != "N225" || q.Kind != "daily" || q.Price == nil || *q.Price != 523640000 || q.Change == nil || *q.Change != 30 || len(q.Series) != 2 {
		t.Fatalf("unexpected N225 quote: %#v", q)
	}
	if board.Quotes[1].Price != nil {
		t.Fatal("missing TOPIX price should serialize as null")
	}
}

func TestQuoteFreshnessThresholds(t *testing.T) {
	c := testCalendar(t)
	day := "2026-12-10"
	daily := quoteSnapshot{Kind: "daily", ID: "N225", Day: &day}
	beforeClose := time.Date(2026, 12, 11, 7, 0, 0, 0, time.UTC) // 16:00 JST
	if isStale(daily, c, beforeClose, "daily") {
		t.Fatal("daily quote became stale before the close grace period")
	}
	afterGrace := time.Date(2026, 12, 11, 8, 31, 0, 0, time.UTC) // 17:31 JST
	if !isStale(daily, c, afterGrace, "daily") {
		t.Fatal("daily quote did not become stale after the close grace period")
	}
	marketOpen := time.Date(2026, 12, 11, 1, 15, 0, 0, time.UTC)
	asof := marketOpen.Add(-time.Hour)
	delayed := quoteSnapshot{Kind: "delayed", ID: "N225", AsOf: &asof}
	if !isStale(delayed, c, marketOpen, "active") {
		t.Fatal("delayed quote did not become stale during regular trading")
	}
}

func TestBudgetReservationIsAtomic(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err = db.Exec("PRAGMA foreign_keys=ON"); err != nil {
		t.Fatal(err)
	}
	if err = applyTestMigration(db); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	job := Job{Provider: "eodhd", Dataset: "delayed", Symbol: "N225", Slot: now, Units: 1}
	if err = Reserve(context.Background(), db, job, now, 1); err != nil {
		t.Fatal(err)
	}
	if err = Reserve(context.Background(), db, job, now, 1); err == nil {
		t.Fatal("duplicate slot reservation succeeded")
	}
	if err = Reserve(context.Background(), db, Job{Provider: "eodhd", Dataset: "delayed", Symbol: "SOX", Slot: now, Units: 1}, now, 1); err != ErrBudgetExhausted {
		t.Fatalf("budget result %v", err)
	}
	var used int
	if err = db.QueryRow("SELECT used FROM budget WHERE provider='eodhd'").Scan(&used); err != nil || used != 1 {
		t.Fatalf("budget used=%d err=%v", used, err)
	}
}

func TestLoadCalendarRejectsIncomplete(t *testing.T) {
	path := t.TempDir() + "/calendar.json"
	if err := os.WriteFile(path, []byte(`{"years":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadCalendar(path); err == nil {
		t.Fatal("accepted incomplete calendar")
	}
}

func applyTestMigration(db *sql.DB) error {
	sqlBytes, err := os.ReadFile("../../../storage/001_init.sql")
	if err != nil {
		return err
	}
	_, err = db.Exec(string(sqlBytes))
	return err
}
