package live

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"encoding/json"
)

const maxResponseBytes = 2 << 20

type Client struct {
	HTTP       *http.Client
	EODToken   string
	JQuantsKey string
	EODBaseURL string
	JQBaseURL  string
}

type UpstreamError struct {
	Status     int
	RetryAfter time.Duration
	Transient  bool
	Cause      string
}

func (e *UpstreamError) Error() string {
	if e.Status > 0 {
		return fmt.Sprintf("upstream returned HTTP %d", e.Status)
	}
	if e.Cause != "" {
		return "upstream " + e.Cause
	}
	return "upstream request failed"
}

func statusError(provider string, status int, headers http.Header, now time.Time) error {
	transient := status == http.StatusRequestTimeout || status >= 500
	return &UpstreamError{Status: status, RetryAfter: StatusRetryAfter(headers, now), Transient: transient, Cause: provider}
}

func NewClient(eodToken, jqKey string) *Client {
	transport := &http.Transport{DialContext: (&net.Dialer{Timeout: 3 * time.Second, KeepAlive: 30 * time.Second}).DialContext, TLSHandshakeTimeout: 3 * time.Second, ResponseHeaderTimeout: 10 * time.Second, MaxConnsPerHost: 2}
	return &Client{HTTP: &http.Client{Transport: transport, Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, EODToken: eodToken, JQuantsKey: jqKey, EODBaseURL: "https://eodhd.com/api", JQBaseURL: "https://api.jquants.com/v2"}
}

func (c *Client) get(ctx context.Context, endpoint string, headers http.Header) ([]byte, int, http.Header, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, 0, nil, errors.New("invalid upstream request")
	}
	for k, vs := range headers {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, 0, nil, ctx.Err()
		}
		return nil, 0, nil, &UpstreamError{Transient: true, Cause: "request failed"}
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return nil, resp.StatusCode, resp.Header, &UpstreamError{Status: resp.StatusCode, Transient: true, Cause: "response read failed"}
	}
	if len(b) > maxResponseBytes {
		return nil, resp.StatusCode, resp.Header, fmt.Errorf("upstream response exceeds limit")
	}
	return b, resp.StatusCode, resp.Header, nil
}

func (c *Client) Delayed(ctx context.Context, codes []string) ([]byte, int, http.Header, error) {
	if len(codes) == 0 {
		return nil, 0, nil, errors.New("at least one symbol is required")
	}
	if c.EODToken == "" {
		return nil, 0, nil, fmt.Errorf("EODHD credential is missing")
	}
	base := c.EODBaseURL
	if base == "" {
		base = "https://eodhd.com/api"
	}
	u := base + "/real-time/" + url.PathEscape(codes[0])
	q := url.Values{"api_token": {c.EODToken}, "fmt": {"json"}}
	if len(codes) > 1 {
		q.Set("s", strings.Join(codes[1:], ","))
	}
	b, s, h, e := c.get(ctx, u+"?"+q.Encode(), nil)
	return b, s, h, e
}
func (c *Client) EOD(ctx context.Context, code, from, to string) ([]byte, int, http.Header, error) {
	if c.EODToken == "" {
		return nil, 0, nil, fmt.Errorf("EODHD credential is missing")
	}
	base := c.EODBaseURL
	if base == "" {
		base = "https://eodhd.com/api"
	}
	q := url.Values{"from": {from}, "to": {to}, "period": {"d"}, "order": {"a"}, "fmt": {"json"}, "api_token": {c.EODToken}}
	b, s, h, e := c.get(ctx, base+"/eod/"+url.PathEscape(code)+"?"+q.Encode(), nil)
	return b, s, h, e
}
func (c *Client) TOPIX(ctx context.Context, from, to string, page string) ([]byte, string, int, http.Header, error) {
	if c.JQuantsKey == "" {
		return nil, "", 0, nil, fmt.Errorf("J-Quants credential is missing")
	}
	base := c.JQBaseURL
	if base == "" {
		base = "https://api.jquants.com/v2"
	}
	q := url.Values{"from": {strings.ReplaceAll(from, "-", "")}, "to": {strings.ReplaceAll(to, "-", "")}}
	if page != "" {
		q.Set("pagination_key", page)
	}
	h := make(http.Header)
	h.Set("x-api-key", c.JQuantsKey)
	b, s, responseHeaders, e := c.get(ctx, base+"/indices/bars/daily/topix?"+q.Encode(), h)
	if e != nil {
		return nil, "", s, responseHeaders, e
	}
	if s >= 300 {
		return b, "", s, responseHeaders, nil
	}
	var p struct {
		PaginationKey string `json:"pagination_key"`
	}
	if e := json.Unmarshal(b, &p); e != nil {
		return nil, "", s, responseHeaders, e
	}
	return b, p.PaginationKey, s, responseHeaders, nil
}

func StatusRetryAfter(h http.Header, now time.Time) time.Duration {
	v := strings.TrimSpace(h.Get("Retry-After"))
	if v == "" {
		return 0
	}
	if seconds, e := strconv.Atoi(v); e == nil && seconds > 0 {
		if seconds > 365*24*60*60 {
			return 365 * 24 * time.Hour
		}
		return time.Duration(seconds) * time.Second
	}
	if t, e := http.ParseTime(v); e == nil && t.After(now) {
		return t.Sub(now)
	}
	return 0
}
