package live

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestClientUsesFakeProvidersAndPagination(t *testing.T) {
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		status, body := http.StatusOK, ""
		switch r.URL.Path {
		case "/api/eod/N225.INDX":
			if r.URL.Query().Get("api_token") != "test-token" || r.URL.Query().Get("period") != "d" {
				return nil, fmt.Errorf("unexpected EODHD query")
			}
			body = `[{"date":"2026-12-10","close":52364}]`
		case "/v2/indices/bars/daily/topix":
			if r.Header.Get("x-api-key") != "test-jq-key" {
				return nil, fmt.Errorf("J-Quants API key header missing")
			}
			body = `{"data":[{"Date":"2026-12-10","C":3321.13}],"pagination_key":"next"}`
		default:
			status = http.StatusNotFound
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})
	c := NewClient("test-token", "test-jq-key")
	c.HTTP = &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	c.EODBaseURL = "https://fake.invalid/api"
	c.JQBaseURL = "https://fake.invalid/v2"
	body, status, _, err := c.EOD(context.Background(), "N225.INDX", "2026-12-01", "2026-12-11")
	if err != nil || status != 200 {
		t.Fatalf("EODHD fake response status=%d err=%v", status, err)
	}
	if bars, err := ParseEODBars(body); err != nil || len(bars) != 1 {
		t.Fatalf("EODHD fixture bars=%#v err=%v", bars, err)
	}
	body, page, status, _, err := c.TOPIX(context.Background(), "2026-12-01", "2026-12-11", "")
	if err != nil || status != 200 || page != "next" {
		t.Fatalf("J-Quants fake response page=%q status=%d err=%v", page, status, err)
	}
	if bars, gotPage, err := ParseJQuantsBars(body); err != nil || gotPage != "next" || len(bars) != 1 {
		t.Fatalf("J-Quants fixture bars=%#v page=%q err=%v", bars, gotPage, err)
	}
}

func TestClientDoesNotFollowRedirects(t *testing.T) {
	client := NewClient("token", "")
	calls := 0
	client.HTTP = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: http.StatusFound, Header: http.Header{"Location": []string{"/target"}}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	}), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	client.EODBaseURL = "https://fake.invalid/api"
	_, status, _, err := client.EOD(context.Background(), "N225.INDX", "2026-12-01", "2026-12-11")
	if err != nil || status != http.StatusFound || calls != 1 {
		t.Fatalf("redirect response status=%d err=%v", status, err)
	}
}

func TestRetryAfter(t *testing.T) {
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	h := http.Header{}
	h.Set("Retry-After", "30")
	if got := StatusRetryAfter(h, now); got != 30*time.Second {
		t.Fatalf("retry delay %s", got)
	}
	h.Set("Retry-After", now.Add(time.Minute).Format(http.TimeFormat))
	if got := StatusRetryAfter(h, now); got != time.Minute {
		t.Fatalf("HTTP-date retry delay %s", got)
	}
}
