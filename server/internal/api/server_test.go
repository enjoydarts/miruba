package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/enjoydarts/miruba/server/internal/store"
)

func TestBoardAuthenticationAndHTTPContract(t *testing.T) {
	root := filepath.Clean("../../..")
	st, err := store.Open(filepath.Join(t.TempDir(), "db.sqlite3"), "replay", filepath.Join(root, "storage", "001_init.sql"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.DB.Close()
	_, token, err := st.AddDevice("test")
	if err != nil {
		t.Fatal(err)
	}
	s := New(st, "replay", []byte(`{"version":1}`), st.Ready)
	cases := []struct {
		method, path, auth string
		want               int
	}{
		{"GET", "/healthz", "", 200}, {"GET", "/readyz", "", 200}, {"GET", "/v1/board", "", 401},
		{"GET", "/v1/board?", "Bearer " + token, 400}, {"GET", "/v1/board", "Bearer invalid", 401},
		{"GET", "/v1/board", "Bearer " + token, 200}, {"POST", "/v1/board", "Bearer " + token, 405}, {"GET", "/missing", "", 404},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		if tc.auth != "" {
			req.Header.Set("Authorization", tc.auth)
		}
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%s %s got %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
	}
	if err = st.RevokeDevice("missing", time.Now()); err != nil {
		t.Fatal(err)
	}
}

func TestBoardRejectsDuplicateSecurityHeaders(t *testing.T) {
	root := filepath.Clean("../../..")
	st, err := store.Open(filepath.Join(t.TempDir(), "db.sqlite3"), "replay", filepath.Join(root, "storage", "001_init.sql"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.DB.Close()
	_, token, err := st.AddDevice("test")
	if err != nil {
		t.Fatal(err)
	}
	server := New(st, "replay", []byte(`{}`), nil)
	req := httptest.NewRequest(http.MethodGet, "/v1/board", nil)
	req.Header.Add("Authorization", "Bearer "+token)
	req.Header.Add("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("duplicate auth status %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), token) {
		t.Fatal("response exposed token")
	}
}

func TestBoardBuilderFeedsCurrentSnapshotAndReadiness(t *testing.T) {
	root := filepath.Clean("../../..")
	st, err := store.Open(filepath.Join(t.TempDir(), "db.sqlite3"), "live", filepath.Join(root, "storage", "001_init.sql"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.DB.Close()
	_, token, err := st.AddDevice("live-test")
	if err != nil {
		t.Fatal(err)
	}
	s := New(st, "live", nil, st.Ready)
	s.SetBoardBuilder(func() ([]byte, error) { return []byte(`{"version":1,"mode":"live"}`), nil })
	req := httptest.NewRequest(http.MethodGet, "/v1/board", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != `{"version":1,"mode":"live"}` {
		t.Fatalf("live board response %d %q", rec.Code, rec.Body.String())
	}
	s.SetBoardBuilder(func() ([]byte, error) { return nil, errors.New("snapshot unavailable") })
	rec = httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("readyz status %d", rec.Code)
	}
}

func TestRateLimiterPrunesExpiredKeys(t *testing.T) {
	s := New(nil, "replay", nil, nil)
	old := time.Now().Add(-2 * time.Minute)
	s.requests[[32]byte{1}] = []time.Time{old}
	s.unauth["192.0.2.1"] = []time.Time{old}
	s.cleanupExpired(time.Now())
	if len(s.requests) != 0 || len(s.unauth) != 0 {
		t.Fatalf("expired keys were retained: requests=%d unauth=%d", len(s.requests), len(s.unauth))
	}
}
