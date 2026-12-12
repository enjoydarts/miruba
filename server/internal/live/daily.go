package live

import "time"

// missedDaily returns only the latest eligible slot per market and only for
// symbols still missing that session's closing bar. The reservation table
// prevents repeat submissions when the service restarts within that slot.
func (r *Runner) missedDaily(now time.Time) ([]Job, error) {
	if r.Config.Schedule != "daily" && r.Config.Schedule != "active" {
		return nil, nil
	}
	now = now.UTC().Truncate(time.Minute)
	var due []Job
	for _, market := range []string{"JP", "US", "FX"} {
		regular := r.lastRegularDailySlot(market, now)
		if regular.IsZero() || !regular.Before(now) {
			continue
		}
		slot := regular
		for _, delay := range []time.Duration{30 * time.Minute, 90 * time.Minute} {
			recheck := regular.Add(delay)
			if !recheck.After(now) {
				slot = recheck
			}
		}
		for _, job := range PlanAt(regular, "daily", r.Config.ExtraUS, r.Calendar, nil) {
			var present bool
			err := r.DB.QueryRow("SELECT EXISTS(SELECT 1 FROM bars WHERE symbol=? AND trading_day=?)",
				job.Symbol, dailyDate(job).Format("2006-01-02")).Scan(&present)
			if err != nil {
				return nil, err
			}
			if !present {
				job.Slot = slot
				due = append(due, job)
			}
		}
	}
	return due, nil
}

func (r *Runner) lastRegularDailySlot(market string, now time.Time) time.Time {
	loc := dailyLocation(market)
	hour := 18
	if market == "FX" {
		hour = 0
	}
	local := now.In(loc)
	if market != "FX" && (r.Calendar == nil || !r.Calendar.hasYear(local.Year())) {
		return time.Time{}
	}
	for age := 0; age < 8; age++ {
		day := local.AddDate(0, 0, -age)
		slot := time.Date(day.Year(), day.Month(), day.Day(), hour, 30, 0, 0, loc)
		if slot.After(now) {
			continue
		}
		if market == "FX" {
			if day.Weekday() >= time.Tuesday && day.Weekday() <= time.Saturday {
				return slot.UTC()
			}
		} else if exchangeOpenDate(r.Calendar, market, day) {
			return slot.UTC()
		}
	}
	return time.Time{}
}

func dailyLocation(market string) *time.Location {
	switch market {
	case "JP":
		return mustLocation("Asia/Tokyo")
	case "US":
		return mustLocation("America/New_York")
	default:
		return time.UTC
	}
}

func dailyDate(job Job) time.Time {
	_, market, _ := symbolInfo(job.Symbol)
	date := job.Slot.In(dailyLocation(market))
	if market == "FX" {
		date = date.AddDate(0, 0, -1)
	}
	return date
}
