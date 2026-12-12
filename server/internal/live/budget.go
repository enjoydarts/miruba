package live

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

var ErrBudgetExhausted = errors.New("provider budget exhausted")

// Reserve charges the attempt before network I/O. A committed reservation is
// retained if the process exits before recording the result.
func Reserve(ctx context.Context, db *sql.DB, job Job, now time.Time, limit int) error {
	return ReserveAttempt(ctx, db, job, now, limit, 0)
}

func ReserveAttempt(ctx context.Context, db *sql.DB, job Job, now time.Time, limit, attempt int) error {
	if limit <= 0 || job.Units <= 0 {
		return ErrBudgetExhausted
	}
	if attempt < 0 || attempt > 2 {
		return errors.New("attempt must be between 0 and 2")
	}
	day := now.UTC().Format("2006-01-02")
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, "INSERT INTO budget(provider,day_utc,used) VALUES(?,?,0) ON CONFLICT(provider,day_utc) DO NOTHING", job.Provider, day)
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, "UPDATE budget SET used=used+? WHERE provider=? AND day_utc=? AND used+?<=?", job.Units, job.Provider, day, job.Units, limit)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrBudgetExhausted
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO job_attempts(provider,dataset,symbol,slot_s,attempt,charged_day,units,started_s,result) VALUES(?,?,?,?,?,?,?,?, 'reserved')", job.Provider, job.Dataset, job.Symbol, job.Slot.Unix(), attempt, day, job.Units, now.Unix())
	if err != nil {
		return err
	}
	return tx.Commit()
}

func Prune(ctx context.Context, db *sql.DB, now time.Time) error {
	cutoff := now.UTC().AddDate(0, 0, -35).Unix()
	day := now.UTC().AddDate(0, 0, -35).Format("2006-01-02")
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "DELETE FROM job_attempts WHERE started_s<?", cutoff); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM budget WHERE day_utc<?", day); err != nil {
		return err
	}
	return tx.Commit()
}

func FinishAttempt(ctx context.Context, db *sql.DB, job Job, attempt int, now time.Time, result string) error {
	_, err := db.ExecContext(ctx, "UPDATE job_attempts SET ended_s=?,result=? WHERE provider=? AND dataset=? AND symbol=? AND slot_s=? AND attempt=?", now.Unix(), result, job.Provider, job.Dataset, job.Symbol, job.Slot.Unix(), attempt)
	return err
}
