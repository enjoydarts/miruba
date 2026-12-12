package api

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/enjoydarts/miruba/server/internal/store"
)

type Server struct {
	Store      *store.Store
	Mode       string
	Board      []byte
	Ready      func() error
	BuildBoard func() ([]byte, error)
	mu         sync.Mutex
	requests   map[[32]byte][]time.Time
	unauth     map[string][]time.Time
	cleanupOps uint64
}

func (s *Server) SetBoardBuilder(builder func() ([]byte, error)) { s.BuildBoard = builder }

func New(st *store.Store, mode string, body []byte, ready func() error) *Server {
	return &Server{Store: st, Mode: mode, Board: body, Ready: ready, requests: map[[32]byte][]time.Time{}, unauth: map[string][]time.Time{}}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	switch r.URL.Path {
	case "/healthz":
		s.health(w, r, false)
	case "/readyz":
		s.health(w, r, true)
	case "/v1/board":
		s.board(w, r)
	default:
		writeError(w, http.StatusNotFound, "not_found")
	}
}

func (s *Server) health(w http.ResponseWriter, r *http.Request, ready bool) {
	if r.Method != "GET" {
		w.Header().Set("Allow", "GET")
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	if r.URL.RawQuery != "" {
		writeError(w, http.StatusBadRequest, "bad_request")
		return
	}
	if ready && s.Ready != nil {
		if err := s.Ready(); err != nil {
			writeError(w, http.StatusServiceUnavailable, "not_ready")
			return
		}
	}
	if ready && s.BuildBoard != nil {
		if _, err := s.BuildBoard(); err != nil {
			writeError(w, http.StatusServiceUnavailable, "not_ready")
			return
		}
	}
	writeJSON(w, http.StatusOK, []byte(`{"status":"ok"}`))
}

func (s *Server) board(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		w.Header().Set("Allow", "GET")
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	if r.URL.RawQuery != "" || r.URL.ForceQuery || r.ContentLength > 0 || len(r.TransferEncoding) > 0 || len(r.Header.Values("Authorization")) > 1 || len(r.Header.Values("X-Tab5-Firmware")) > 1 {
		writeError(w, http.StatusBadRequest, "bad_request")
		return
	}
	if fw := r.Header.Get("X-Tab5-Firmware"); len(r.Header.Values("X-Tab5-Firmware")) == 1 && !validFirmware(fw) {
		writeError(w, http.StatusBadRequest, "bad_request")
		return
	}
	token, ok := bearer(r.Header.Get("Authorization"))
	if !ok {
		s.limitUnauth(w, r)
		return
	}
	accepted, err := s.Store.Authenticate(token)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal")
		return
	}
	if !accepted {
		s.limitUnauth(w, r)
		return
	}
	if !s.allow(token) {
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	if s.Ready != nil {
		if err = s.Ready(); err != nil {
			writeError(w, http.StatusServiceUnavailable, "not_ready")
			return
		}
	}
	body := s.Board
	if s.BuildBoard != nil {
		body, err = s.BuildBoard()
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "not_ready")
			return
		}
	}
	if len(body) == 0 || len(body) > 32768 {
		writeError(w, http.StatusInternalServerError, "internal")
		return
	}
	_ = s.Store.TouchDevice(token, r.Header.Get("X-Tab5-Firmware"), time.Now())
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", fmt.Sprint(len(body)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func (s *Server) allow(token string) bool {
	h := sha256.Sum256([]byte(token))
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cleanupOps++
	if s.cleanupOps%64 == 0 {
		s.cleanupExpired(now)
	}
	times := s.requests[h][:0]
	for _, t := range s.requests[h] {
		if now.Sub(t) < time.Minute {
			times = append(times, t)
		}
	}
	if len(times) >= 12 {
		return false
	}
	recent := 0
	for _, t := range times {
		if now.Sub(t) < time.Second {
			recent++
		}
	}
	if recent >= 3 {
		return false
	}
	s.requests[h] = append(times, now)
	return true
}
func (s *Server) limitUnauth(w http.ResponseWriter, r *http.Request) {
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if ip == "" {
		ip = r.RemoteAddr
	}
	s.mu.Lock()
	now := time.Now()
	s.cleanupOps++
	if s.cleanupOps%64 == 0 {
		s.cleanupExpired(now)
	}
	items := s.unauth[ip][:0]
	for _, t := range s.unauth[ip] {
		if now.Sub(t) < time.Minute {
			items = append(items, t)
		}
	}
	if len(items) < 30 {
		s.unauth[ip] = append(items, now)
	}
	s.mu.Unlock()
	if len(items) >= 30 {
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	writeError(w, http.StatusUnauthorized, "unauthorized")
}

func (s *Server) cleanupExpired(now time.Time) {
	for key, timestamps := range s.requests {
		live := timestamps[:0]
		for _, timestamp := range timestamps {
			if now.Sub(timestamp) < time.Minute {
				live = append(live, timestamp)
			}
		}
		if len(live) == 0 {
			delete(s.requests, key)
		} else {
			s.requests[key] = live
		}
	}
	for ip, timestamps := range s.unauth {
		live := timestamps[:0]
		for _, timestamp := range timestamps {
			if now.Sub(timestamp) < time.Minute {
				live = append(live, timestamp)
			}
		}
		if len(live) == 0 {
			delete(s.unauth, ip)
		} else {
			s.unauth[ip] = live
		}
	}
}

func bearer(v string) (string, bool) {
	prefix, token, ok := strings.Cut(v, " ")
	if !ok || !strings.EqualFold(prefix, "Bearer") || len(token) != 43 || strings.ContainsAny(token, " \t\r\n") {
		return "", false
	}
	for _, character := range token {
		if !(character >= 'a' && character <= 'z' || character >= 'A' && character <= 'Z' || character >= '0' && character <= '9' || character == '-' || character == '_') {
			return "", false
		}
	}
	return token, true
}
func validFirmware(v string) bool {
	if len(v) < 1 || len(v) > 40 {
		return false
	}
	for _, c := range v {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("._+-", c)) {
			return false
		}
	}
	return true
}
func writeError(w http.ResponseWriter, status int, code string) {
	b, _ := json.Marshal(map[string]string{"error": code})
	writeJSON(w, status, b)
}
func writeJSON(w http.ResponseWriter, status int, b []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", fmt.Sprint(len(b)))
	w.WriteHeader(status)
	_, _ = w.Write(b)
}
