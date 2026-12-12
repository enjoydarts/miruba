package live

import (
	"encoding/json"
	"errors"
	"os"
	"time"
)

// Calendar is the administrator-maintained exchange calendar distributed with Miruba.
type Calendar struct {
	Edition string                    `json:"edition"`
	Years   []int                     `json:"years"`
	Markets map[string]calendarMarket `json:"-"`
	JP      calendarMarket            `json:"JP"`
	US      calendarMarket            `json:"US"`
}

type calendarMarket struct {
	TZ     string            `json:"tz"`
	Closed []string          `json:"closed"`
	Early  map[string]string `json:"early"`
}

func LoadCalendar(path string) (*Calendar, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var c Calendar
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, err
	}
	if len(c.Years) == 0 || c.JP.TZ == "" || c.US.TZ == "" {
		return nil, errors.New("calendar is incomplete")
	}
	for _, m := range []calendarMarket{c.JP, c.US} {
		if _, err := time.LoadLocation(m.TZ); err != nil {
			return nil, err
		}
	}
	return &c, nil
}

type Session struct {
	State  string
	NextAt *time.Time
}

func (c *Calendar) Session(market string, now time.Time) Session {
	m, ok := c.market(market)
	if !ok {
		return Session{State: "unknown"}
	}
	loc, err := time.LoadLocation(m.TZ)
	if err != nil {
		return Session{State: "unknown"}
	}
	local := now.In(loc)
	y := local.Year()
	day := local.Format("2006-01-02")
	if !c.hasYear(y) {
		return Session{State: "unknown"}
	}
	closed := false
	for _, date := range m.Closed {
		if date == day {
			closed = true
			break
		}
	}
	if local.Weekday() == time.Saturday || local.Weekday() == time.Sunday {
		closed = true
	}
	open, closeAt, breakStart, breakEnd := "09:00", "15:30", "", ""
	if market == "US" {
		open, closeAt = "09:30", "16:00"
		if e := m.Early[day]; e != "" {
			closeAt = e
		}
	} else {
		breakStart, breakEnd = "11:30", "12:30"
	}
	if !closed {
		if !local.Before(at(local, open)) && local.Before(at(local, closeAt)) {
			if breakStart != "" && !local.Before(at(local, breakStart)) && local.Before(at(local, breakEnd)) {
				return Session{"break", ptr(at(local, breakEnd))}
			}
			return Session{"open", ptr(nextBoundary(local, breakStart, breakEnd, closeAt))}
		}
		if local.Before(at(local, open)) {
			return Session{"pre", ptr(at(local, open))}
		}
		// The UI's next event after the close is the next regular open.
		next := nextOpen(c, market, local)
		if next.IsZero() {
			return Session{State: "unknown"}
		}
		return Session{"post", ptr(next)}
	}
	next := nextOpen(c, market, local)
	if next.IsZero() {
		return Session{State: "unknown"}
	}
	return Session{"closed", ptr(next)}
}

func (c *Calendar) market(name string) (calendarMarket, bool) {
	if name == "JP" {
		return c.JP, true
	}
	if name == "US" {
		return c.US, true
	}
	return calendarMarket{}, false
}
func (c *Calendar) hasYear(y int) bool {
	for _, v := range c.Years {
		if y == v {
			return true
		}
	}
	return false
}

// PreviousTradingDay returns the preceding exchange session for a trading
// date. It returns false when the bundled calendar cannot establish the date.
func (c *Calendar) PreviousTradingDay(market, tradingDay string) (string, bool) {
	m, ok := c.market(market)
	if !ok {
		return "", false
	}
	date, err := time.ParseInLocation("2006-01-02", tradingDay, mustLocation(m.TZ))
	if err != nil {
		return "", false
	}
	for i := 1; i <= 14; i++ {
		candidate := date.AddDate(0, 0, -i)
		if !c.hasYear(candidate.Year()) {
			return "", false
		}
		if !isMarketClosed(m, candidate) {
			return candidate.Format("2006-01-02"), true
		}
	}
	return "", false
}

func isMarketClosed(m calendarMarket, date time.Time) bool {
	if date.Weekday() == time.Saturday || date.Weekday() == time.Sunday {
		return true
	}
	for _, closed := range m.Closed {
		if closed == date.Format("2006-01-02") {
			return true
		}
	}
	return false
}
func at(t time.Time, hm string) time.Time {
	parsed, _ := time.Parse("15:04", hm)
	return time.Date(t.Year(), t.Month(), t.Day(), parsed.Hour(), parsed.Minute(), 0, 0, t.Location())
}
func ptr(t time.Time) *time.Time { return &t }
func nextBoundary(t time.Time, bs, be, closeAt string) time.Time {
	if bs != "" && t.Before(at(t, bs)) {
		return at(t, bs)
	}
	if bs != "" && t.Before(at(t, be)) {
		return at(t, be)
	}
	return at(t, closeAt)
}
func nextOpen(c *Calendar, market string, after time.Time) time.Time {
	m, _ := c.market(market)
	loc, _ := time.LoadLocation(m.TZ)
	for i := 1; i <= 14; i++ {
		day := after.In(loc).AddDate(0, 0, i)
		date := day.Format("2006-01-02")
		y := day.Year()
		if !c.hasYear(y) {
			return time.Time{}
		}
		closed := day.Weekday() == time.Saturday || day.Weekday() == time.Sunday
		for _, d := range m.Closed {
			if d == date {
				closed = true
				break
			}
		}
		if !closed {
			hm := "09:00"
			if market == "US" {
				hm = "09:30"
			}
			return at(day, hm)
		}
	}
	return time.Time{}
}
