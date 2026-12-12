package store

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

type Store struct{ DB *sql.DB }

func Open(path, mode, migrationPath string) (*Store, error) {
	absolutePath, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	path = absolutePath
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		file, createErr := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
		if createErr != nil {
			return nil, createErr
		}
		if closeErr := file.Close(); closeErr != nil {
			return nil, closeErr
		}
	} else if err != nil {
		return nil, err
	} else if !info.Mode().IsRegular() {
		return nil, errors.New("database path must be a regular file")
	}
	dsn := (&url.URL{Scheme: "file", Path: filepath.ToSlash(path)}).String() + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{DB: db}
	if err = db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	if err = s.Migrate(migrationPath); err != nil {
		db.Close()
		return nil, err
	}
	var current string
	err = db.QueryRow("SELECT v FROM meta WHERE k='mode'").Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		_, err = db.Exec("INSERT INTO meta(k,v) VALUES('mode',?)", mode)
	}
	if err != nil {
		db.Close()
		return nil, err
	}
	if current != "" && current != mode {
		db.Close()
		return nil, fmt.Errorf("database mode is %q, configured mode is %q", current, mode)
	}
	if err = os.Chmod(path, 0600); err != nil {
		db.Close()
		return nil, err
	}
	if _, err = db.Exec("PRAGMA journal_mode=WAL"); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Migrate(path string) error {
	var version int
	if err := s.DB.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > 1 {
		return fmt.Errorf("database schema version %d is newer than supported version 1", version)
	}
	if version == 1 {
		var applied int
		if err := s.DB.QueryRow("SELECT version FROM migrations WHERE version=1").Scan(&applied); err != nil {
			return fmt.Errorf("migration ledger does not match schema version 1: %w", err)
		}
		return nil
	}
	sqlBytes, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	_, err = s.DB.Exec(string(sqlBytes))
	return err
}

func (s *Store) AddDevice(label string) (id, token string, err error) {
	label = strings.TrimSpace(label)
	if label == "" {
		return "", "", errors.New("device label cannot be empty")
	}
	idBytes := make([]byte, 12)
	tokenBytes := make([]byte, 32)
	if _, err = rand.Read(idBytes); err != nil {
		return
	}
	if _, err = rand.Read(tokenBytes); err != nil {
		return
	}
	id = base64.RawURLEncoding.EncodeToString(idBytes)
	token = base64.RawURLEncoding.EncodeToString(tokenBytes)
	sum := sha256.Sum256([]byte(token))
	_, err = s.DB.Exec("INSERT INTO devices(device_id,label,token_sha256,issued_s) VALUES(?,?,?,?)", id, label, sum[:], time.Now().Unix())
	return
}

func (s *Store) Authenticate(token string) (bool, error) {
	if len(token) != 43 {
		return false, nil
	}
	sum := sha256.Sum256([]byte(token))
	var one int
	err := s.DB.QueryRow("SELECT 1 FROM devices WHERE token_sha256=? AND revoked_s IS NULL", sum[:]).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (s *Store) TouchDevice(token, firmware string, now time.Time) error {
	sum := sha256.Sum256([]byte(token))
	_, err := s.DB.Exec("UPDATE devices SET last_seen_s=?,fw_version=? WHERE token_sha256=? AND revoked_s IS NULL AND (last_seen_s IS NULL OR last_seen_s<=?)", now.Unix(), firmware, sum[:], now.Add(-5*time.Minute).Unix())
	return err
}

type Device struct {
	ID, Label         string
	Firmware          sql.NullString
	LastSeen, Revoked sql.NullInt64
}

func (s *Store) ListDevices() ([]Device, error) {
	rows, err := s.DB.Query("SELECT device_id,label,fw_version,last_seen_s,revoked_s FROM devices ORDER BY issued_s,device_id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Device{}
	for rows.Next() {
		var d Device
		if err = rows.Scan(&d.ID, &d.Label, &d.Firmware, &d.LastSeen, &d.Revoked); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}
func (s *Store) RevokeDevice(id string, now time.Time) error {
	_, err := s.DB.Exec("UPDATE devices SET revoked_s=COALESCE(revoked_s,?) WHERE device_id=?", now.Unix(), id)
	return err
}

func (s *Store) Ready() error {
	var n int
	if err := s.DB.QueryRow("SELECT user_version FROM pragma_user_version").Scan(&n); err != nil {
		return err
	}
	if n != 1 {
		return fmt.Errorf("unsupported schema version %d", n)
	}
	return nil
}

func (s *Store) Backup(path string) (string, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	if _, statErr := os.Lstat(path); statErr == nil {
		return "", errors.New("backup path already exists")
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return "", statErr
	}
	parent := filepath.Dir(path)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return "", err
	}
	tempDir, err := os.MkdirTemp(parent, ".miruba-backup-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tempDir)
	tempPath := filepath.Join(tempDir, "backup.sqlite3")
	quoted := strings.ReplaceAll(filepath.ToSlash(tempPath), "'", "''")
	if _, err := s.DB.Exec("VACUUM INTO '" + quoted + "'"); err != nil {
		return "", err
	}
	var integrity string
	checkURL := (&url.URL{Scheme: "file", Path: filepath.ToSlash(tempPath)}).String() + "?mode=ro"
	check, err := sql.Open("sqlite", checkURL)
	if err != nil {
		return "", err
	}
	defer check.Close()
	if err = check.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil {
		return "", err
	}
	if integrity != "ok" {
		return "", fmt.Errorf("backup integrity check failed: %s", integrity)
	}
	if err = os.Chmod(tempPath, 0600); err != nil {
		return "", err
	}
	f, err := os.OpenFile(tempPath, os.O_RDWR, 0600)
	if err != nil {
		return "", err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		return "", err
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		f.Close()
		return "", err
	}
	h := sha256.New()
	buf := make([]byte, 64*1024)
	for {
		n, e := f.Read(buf)
		if n > 0 {
			h.Write(buf[:n])
		}
		if e != nil {
			if errors.Is(e, io.EOF) {
				break
			}
			return "", e
		}
	}
	if err = f.Close(); err != nil {
		return "", err
	}
	if err = os.Link(tempPath, path); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}
