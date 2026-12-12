package live

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"time"
)

func providerPaused(ctx context.Context, db *sql.DB, provider, credential string, now time.Time) (bool, error) {
	key := "provider_pause_" + provider
	var reason, fingerprint string
	var until int64
	err := db.QueryRowContext(ctx, "SELECT v FROM meta WHERE k=?", key+"_reason").Scan(&reason)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var untilText string
	if err := db.QueryRowContext(ctx, "SELECT v FROM meta WHERE k=?", key+"_until").Scan(&untilText); err != nil && err != sql.ErrNoRows {
		return false, err
	}
	if untilText != "" {
		until, _ = parseInt64(untilText)
	}
	if err := db.QueryRowContext(ctx, "SELECT v FROM meta WHERE k=?", key+"_credential").Scan(&fingerprint); err != nil && err != sql.ErrNoRows {
		return false, err
	}
	if reason == "auth" && fingerprint != credentialHash(credential) {
		if err := clearProviderPause(ctx, db, provider); err != nil {
			return false, err
		}
		return false, nil
	}
	if until > now.Unix() {
		return true, nil
	}
	if err := clearProviderPause(ctx, db, provider); err != nil {
		return false, err
	}
	return false, nil
}

func pauseProvider(ctx context.Context, db *sql.DB, provider, reason, credential string, until time.Time) error {
	key := "provider_pause_" + provider
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for k, v := range map[string]string{key + "_reason": reason, key + "_until": fmt.Sprint(until.Unix()), key + "_credential": credentialHash(credential)} {
		if _, err = tx.ExecContext(ctx, "INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, v); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func clearProviderPause(ctx context.Context, db *sql.DB, provider string) error {
	_, err := db.ExecContext(ctx, "DELETE FROM meta WHERE k IN (?,?,?)", "provider_pause_"+provider+"_reason", "provider_pause_"+provider+"_until", "provider_pause_"+provider+"_credential")
	return err
}

func setNextTry(ctx context.Context, db *sql.DB, job Job, until time.Time) error {
	_, err := db.ExecContext(ctx, "UPDATE ingest_state SET next_try_s=? WHERE provider=? AND dataset=? AND symbol=?", until.Unix(), job.Provider, job.Dataset, job.Symbol)
	return err
}

func credentialHash(credential string) string {
	sum := sha256.Sum256([]byte(credential))
	return hex.EncodeToString(sum[:])
}
func parseInt64(v string) (int64, error) { var n int64; _, err := fmt.Sscan(v, &n); return n, err }
