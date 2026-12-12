package live

import (
	"time"
)

type Job struct {
	Provider, Dataset, Symbol string
	Slot                      time.Time
	Units                     int
}

// PlanAt expands daily work and intraday refreshes for one UTC minute.
// A caller persists reservations before executing any returned job.
func PlanAt(now time.Time, schedule string, extraUS bool, calendar *Calendar, _ map[string]bool) []Job {
	now = now.UTC().Truncate(time.Minute)
	jobs := make([]Job, 0)
	localJP := now.In(mustLocation("Asia/Tokyo"))
	localUS := now.In(mustLocation("America/New_York"))
	minute := localJP.Hour()*60 + localJP.Minute()
	if schedule == "daily" || schedule == "active" {
		if exchangeOpenDate(calendar, "JP", localJP) && minute == 18*60+30 {
			for _, s := range []string{"N225", "TOPX"} {
				jobs = append(jobs, Job{"eodhd", "daily", s, now, 1})
			}
		}
		usMinute := localUS.Hour()*60 + localUS.Minute()
		if exchangeOpenDate(calendar, "US", localUS) && usMinute == 18*60+30 {
			for _, s := range []string{"GSPC", "IXIC", "SOX", "VIX"} {
				jobs = append(jobs, Job{"eodhd", "daily", s, now, 1})
			}
			if extraUS {
				for _, s := range []string{"DJI", "NDX", "NYFANG"} {
					jobs = append(jobs, Job{"eodhd", "daily", s, now, 1})
				}
			}
		}
		if now.Minute() == 30 && now.Hour() == 0 && now.Weekday() >= time.Tuesday && now.Weekday() <= time.Saturday {
			jobs = append(jobs, Job{"eodhd", "daily", "USDJPY", now, 1})
		}
	}
	if schedule != "active" {
		return jobs
	}
	if exchangeOpenDate(calendar, "JP", localJP) && now.Minute()%15 == 0 {
		if (minute >= 9*60+15 && minute <= 11*60+30) || (minute >= 12*60+45 && minute <= 15*60+30) {
			jobs = append(jobs, Job{"eodhd", "delayed", "N225", now, 1})
		}
	}
	if exchangeOpenDate(calendar, "JP", localJP) && minute == 15*60+55 {
		jobs = append(jobs, Job{"eodhd", "delayed", "N225", now, 1})
	}
	if exchangeOpenDate(calendar, "US", localUS) && now.Minute()%15 == 0 {
		usMinute := localUS.Hour()*60 + localUS.Minute()
		closeMinute := marketCloseMinute(calendar.US, localUS)
		inRegularWindow := usMinute >= 9*60+45 && usMinute <= closeMinute && (usMinute-(9*60+45))%15 == 0
		if inRegularWindow {
			jobs = appendUSJobs(jobs, now, extraUS)
		}
	}
	if exchangeOpenDate(calendar, "US", localUS) && localUS.Hour()*60+localUS.Minute() == marketCloseMinute(calendar.US, localUS)+30 {
		jobs = appendUSJobs(jobs, now, extraUS)
	}
	if now.Minute()%30 == 0 && now.Weekday() >= time.Monday && now.Weekday() <= time.Friday {
		jobs = append(jobs, Job{"eodhd", "delayed", "USDJPY", now, 1})
	}
	return jobs
}

func appendUSJobs(jobs []Job, now time.Time, extra bool) []Job {
	jobs = append(jobs, Job{"eodhd", "delayed", "GSPC", now, 1}, Job{"eodhd", "delayed", "IXIC", now, 1}, Job{"eodhd", "delayed", "SOX", now, 1}, Job{"eodhd", "delayed", "VIX", now, 1})
	if extra {
		jobs = append(jobs, Job{"eodhd", "delayed", "DJI", now, 1}, Job{"eodhd", "delayed", "NDX", now, 1}, Job{"eodhd", "delayed", "NYFANG", now, 1})
	}
	return jobs
}

func exchangeOpenDate(calendar *Calendar, market string, local time.Time) bool {
	if calendar == nil {
		return false
	}
	m, ok := calendar.market(market)
	if !ok || !calendar.hasYear(local.Year()) || isMarketClosed(m, local) {
		return false
	}
	return true
}

func marketCloseMinute(m calendarMarket, local time.Time) int {
	if closeAt, ok := m.Early[local.Format("2006-01-02")]; ok {
		parsed, err := time.Parse("15:04", closeAt)
		if err == nil {
			return parsed.Hour()*60 + parsed.Minute()
		}
	}
	return 16 * 60
}
func mustLocation(name string) *time.Location {
	l, e := time.LoadLocation(name)
	if e != nil {
		return time.UTC
	}
	return l
}
