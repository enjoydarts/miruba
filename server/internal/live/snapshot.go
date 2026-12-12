package live

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"
)

type boardSnapshot struct {
	Version     int             `json:"version"`
	Seq         int64           `json:"seq"`
	Mode        string          `json:"mode"`
	GeneratedAt time.Time       `json:"generated_at"`
	Calendar    string          `json:"calendar"`
	JP          sessionSnapshot `json:"jp"`
	US          sessionSnapshot `json:"us"`
	Focus       string          `json:"focus"`
	ExtraUS     bool            `json:"extra_us"`
	PollSeconds int             `json:"poll_s"`
	Quotes      []quoteSnapshot `json:"quotes"`
}
type sessionSnapshot struct {
	Day       string     `json:"day"`
	Phase     string     `json:"phase"`
	NextAt    *time.Time `json:"next_at"`
	NextEvent string     `json:"next_event"`
}
type quoteSnapshot struct {
	ID        string          `json:"id"`
	Kind      string          `json:"kind"`
	Quality   string          `json:"quality"`
	Source    string          `json:"source"`
	Day       *string         `json:"day"`
	AsOf      *time.Time      `json:"as_of"`
	FetchedAt *time.Time      `json:"fetched_at"`
	PriceE4   *int64          `json:"price_e4"`
	PrevE4    *int64          `json:"prev_e4"`
	ChangeBP  *int64          `json:"change_bp"`
	Series    []pointSnapshot `json:"series"`
}
type pointSnapshot struct {
	Day   string `json:"d"`
	Close int64  `json:"c"`
}

// BuildSnapshot constructs a board from one SQLite read transaction. The
// caller supplies the captured generation time to keep tests deterministic.
func BuildSnapshot(db *sql.DB, calendar *Calendar, extraUS bool, schedule string, now time.Time) ([]byte, error) {
	if db == nil || calendar == nil {
		return nil, fmt.Errorf("snapshot dependencies are unavailable")
	}
	tx, err := db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var seq int64
	if err = tx.QueryRow("SELECT CAST(v AS INTEGER) FROM meta WHERE k='snapshot_seq'").Scan(&seq); err != nil {
		return nil, err
	}
	jp := makeSession(calendar, "JP", now)
	us := makeSession(calendar, "US", now)
	focus := "GSPC"
	switch {
	case us.Phase == "open":
		focus = "GSPC"
	case jp.Phase == "open" || jp.Phase == "break" || jp.Phase == "post":
		focus = "N225"
	case jp.Phase == "pre":
		focus = "SOX"
	}
	poll := 300
	if jp.Phase == "open" || us.Phase == "open" {
		poll = 30
	} else if jp.Phase == "pre" || jp.Phase == "break" || jp.Phase == "post" {
		poll = 60
	}
	b := boardSnapshot{Version: 1, Seq: seq, Mode: "live", GeneratedAt: now.UTC().Truncate(time.Second), Calendar: calendar.Edition, JP: jp, US: us, Focus: focus, ExtraUS: extraUS, PollSeconds: poll}
	ids := []string{"N225", "TOPX", "GSPC", "IXIC", "SOX", "VIX", "USDJPY"}
	if extraUS {
		ids = append(ids, "DJI", "NDX", "NYFANG")
	}
	b.Quotes = make([]quoteSnapshot, 0, len(ids))
	for _, id := range ids {
		q, e := makeQuote(tx, calendar, id, now, schedule)
		if e != nil {
			return nil, e
		}
		b.Quotes = append(b.Quotes, q)
	}
	out, err := json.Marshal(b)
	if err != nil {
		return nil, err
	}
	if len(out) > 32768 {
		return nil, fmt.Errorf("board snapshot exceeds 32768 bytes")
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return out, nil
}

func makeSession(calendar *Calendar, market string, now time.Time) sessionSnapshot {
	s := calendar.Session(market, now)
	m, _ := calendar.market(market)
	loc := mustLocation(m.TZ)
	var nextAt *time.Time
	if s.NextAt != nil {
		utc := s.NextAt.UTC()
		nextAt = &utc
	}
	result := sessionSnapshot{Day: now.In(loc).Format("2006-01-02"), Phase: s.State, NextAt: nextAt, NextEvent: "unknown"}
	if s.NextAt == nil {
		return result
	}
	switch s.State {
	case "pre", "closed", "post":
		result.NextEvent = "open"
	case "break":
		result.NextEvent = "resume"
	case "open":
		if market == "JP" && now.In(loc).Hour()*60+now.In(loc).Minute() < 11*60+30 {
			result.NextEvent = "break"
		} else {
			result.NextEvent = "close"
		}
	}
	return result
}

func makeQuote(tx *sql.Tx, calendar *Calendar, id string, now time.Time, schedule string) (quoteSnapshot, error) {
	q := quoteSnapshot{ID: id, Kind: "missing", Quality: "missing", Source: "none", Series: []pointSnapshot{}}
	rows, err := tx.Query("SELECT trading_day,close_e4 FROM bars WHERE symbol=? ORDER BY trading_day", id)
	if err != nil {
		return q, err
	}
	for rows.Next() {
		var p pointSnapshot
		if err = rows.Scan(&p.Day, &p.Close); err != nil {
			rows.Close()
			return q, err
		}
		q.Series = append(q.Series, p)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return q, err
	}
	if err = rows.Close(); err != nil {
		return q, err
	}
	if len(q.Series) > 60 {
		q.Series = q.Series[len(q.Series)-60:]
	}
	var quoteDay string
	var asof, fetched int64
	var price int64
	var previous sql.NullInt64
	var quoteSource string
	quoteErr := tx.QueryRow("SELECT trading_day,asof_s,price_e4,prev_e4,fetched_s,source FROM quotes WHERE symbol=?", id).Scan(&quoteDay, &asof, &price, &previous, &fetched, &quoteSource)
	if quoteErr != nil && quoteErr != sql.ErrNoRows {
		return q, quoteErr
	}
	var barDay, barSource string
	var barPrice int64
	var barFetched int64
	if len(q.Series) > 0 {
		barDay = q.Series[len(q.Series)-1].Day
		barPrice = q.Series[len(q.Series)-1].Close
		if err = tx.QueryRow("SELECT source,fetched_s FROM bars WHERE symbol=? AND trading_day=?", id, barDay).Scan(&barSource, &barFetched); err != nil {
			return q, err
		}
	}
	useBar := barDay != "" && (quoteErr == sql.ErrNoRows || barDay >= quoteDay)
	if useBar {
		q.Kind = "daily"
		q.Source = barSource
		q.Day = stringPtr(barDay)
		q.PriceE4 = int64Ptr(barPrice)
		q.FetchedAt = timePtr(time.Unix(barFetched, 0).UTC())
		_, market, _ := symbolInfo(id)
		if market == "FX" && len(q.Series) > 1 {
			q.PrevE4 = int64Ptr(q.Series[len(q.Series)-2].Close)
		} else if prevDay := previousBarDay(calendar, id, barDay); prevDay != "" {
			for i := len(q.Series) - 1; i >= 0; i-- {
				if q.Series[i].Day == prevDay {
					q.PrevE4 = int64Ptr(q.Series[i].Close)
					break
				}
			}
		}
	} else if quoteErr == nil {
		q.Kind = "delayed"
		q.Source = quoteSource
		q.Day = stringPtr(quoteDay)
		q.AsOf = timePtr(time.Unix(asof, 0).UTC())
		q.FetchedAt = timePtr(time.Unix(fetched, 0).UTC())
		q.PriceE4 = int64Ptr(price)
		if previous.Valid {
			q.PrevE4 = int64Ptr(previous.Int64)
		}
	}
	if q.PriceE4 != nil {
		q.Quality = "ok"
		if q.PrevE4 != nil {
			if bp, e := ChangeBP(*q.PriceE4, *q.PrevE4); e == nil {
				q.ChangeBP = int64Ptr(bp)
			}
		}
	}
	var failures int
	dataset := q.Kind
	if dataset == "missing" {
		dataset = "delayed"
	}
	if tx.QueryRow("SELECT failures FROM ingest_state WHERE provider=? AND dataset=? AND symbol=?", q.Source, dataset, id).Scan(&failures) == nil && failures >= 2 && q.PriceE4 != nil {
		q.Quality = "stale"
	}
	if q.ID == "VIX" && calendar.Session("US", now).State == "open" {
		var unchanged string
		if tx.QueryRow("SELECT v FROM meta WHERE k='vix_unchanged_attempts'").Scan(&unchanged) == nil {
			attempts, _ := parseInt64(unchanged)
			if attempts >= 3 && q.PriceE4 != nil {
				q.Quality = "stale"
			}
		}
	}
	if q.PriceE4 != nil && q.Quality == "ok" && isStale(q, calendar, now, schedule) {
		q.Quality = "stale"
	}
	return q, nil
}

func isStale(q quoteSnapshot, calendar *Calendar, now time.Time, schedule string) bool {
	if q.Kind == "daily" && q.Day != nil {
		_, market, ok := symbolInfo(q.ID)
		if !ok || market == "FX" {
			return false
		}
		m, _ := calendar.market(market)
		loc := mustLocation(m.TZ)
		local := now.In(loc)
		today := local.Format("2006-01-02")
		expected, ok := calendar.PreviousTradingDay(market, today)
		if !isMarketClosed(m, local) {
			closeMinute := marketCloseMinute(m, local)
			minute := local.Hour()*60 + local.Minute()
			if minute >= closeMinute+90 {
				expected = today
				ok = true
			}
		}
		return ok && *q.Day < expected
	}
	if q.Kind != "delayed" || q.AsOf == nil {
		return false
	}
	_, market, ok := symbolInfo(q.ID)
	if !ok {
		return false
	}
	if market == "FX" {
		if schedule != "active" || now.Weekday() == time.Saturday || now.Weekday() == time.Sunday {
			return false
		}
		return now.Sub(*q.AsOf) > 75*time.Minute
	}
	if calendar.Session(market, now).State == "open" {
		return now.Sub(*q.AsOf) > 45*time.Minute
	}
	return false
}

func previousBarDay(calendar *Calendar, id, day string) string {
	_, market, ok := symbolInfo(id)
	if !ok {
		return ""
	}
	if market == "FX" || calendar == nil {
		return ""
	}
	previous, ok := calendar.PreviousTradingDay(market, day)
	if !ok {
		return ""
	}
	return previous
}
func stringPtr(s string) *string     { return &s }
func int64Ptr(v int64) *int64        { return &v }
func timePtr(v time.Time) *time.Time { return &v }
