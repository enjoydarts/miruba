package store

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestDeviceTokenLifecycleAndModeBinding(t *testing.T) {
	root := filepath.Clean("../../..")
	dbPath := filepath.Join(t.TempDir(), "db.sqlite3")
	s, err := Open(dbPath, "replay", filepath.Join(root, "storage", "001_init.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		info, e := os.Stat(dbPath)
		if e != nil {
			t.Fatal(e)
		}
		if got := info.Mode().Perm(); got != 0600 {
			t.Fatalf("database permissions are %04o", got)
		}
	}
	id, token, err := s.AddDevice("desk")
	if err != nil {
		t.Fatal(err)
	}
	if len(id) != 16 || len(token) != 43 {
		t.Fatalf("unexpected generated credentials lengths: %d, %d", len(id), len(token))
	}
	valid, err := s.Authenticate(token)
	if err != nil || !valid {
		t.Fatalf("fresh token not accepted: %v", err)
	}
	if _, err = s.DB.Exec("SELECT 1 FROM devices WHERE device_id=? AND token_sha256=?", id, []byte(token)); err != nil {
		t.Fatal(err)
	}
	if err = s.RevokeDevice(id, time.Now()); err != nil {
		t.Fatal(err)
	}
	valid, err = s.Authenticate(token)
	if err != nil || valid {
		t.Fatalf("revoked token accepted: %v", err)
	}
	if err = s.DB.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = Open(dbPath, "live", filepath.Join(root, "storage", "001_init.sql")); err == nil {
		t.Fatal("mode mismatch should fail")
	}
}

func TestBackupIsVerifiedAndNeverOverwrites(t *testing.T) {
	root := filepath.Clean("../../..")
	s, err := Open(filepath.Join(t.TempDir(), "db.sqlite3"), "replay", filepath.Join(root, "storage", "001_init.sql"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.DB.Close()
	dest := filepath.Join(t.TempDir(), "backup.sqlite3")
	sum, err := s.Backup(dest)
	if err != nil {
		t.Fatal(err)
	}
	if len(sum) != 64 {
		t.Fatalf("unexpected SHA-256 %q", sum)
	}
	if _, err = os.Stat(dest); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Backup(dest); err == nil {
		t.Fatal("existing backup should never be overwritten")
	}
}
