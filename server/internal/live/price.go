package live

import (
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"strings"
	"time"
)

var ErrInvalidPrice = errors.New("invalid price")

func PriceE4(raw json.Number) (int64, error) {
	s := strings.TrimSpace(raw.String())
	if s == "" {
		return 0, ErrInvalidPrice
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() <= 0 {
		return 0, ErrInvalidPrice
	}
	r.Mul(r, big.NewRat(10000, 1))
	n, d := r.Num(), r.Denom()
	q, rem := new(big.Int).QuoRem(n, d, new(big.Int))
	if new(big.Int).Lsh(rem, 1).Cmp(d) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	if !q.IsInt64() || q.Sign() <= 0 || q.Cmp(big.NewInt(999999999999)) > 0 {
		return 0, ErrInvalidPrice
	}
	return q.Int64(), nil
}

func ChangeBP(price, previous int64) (int64, error) {
	if price <= 0 || previous <= 0 {
		return 0, ErrInvalidPrice
	}
	n := new(big.Int).Sub(big.NewInt(price), big.NewInt(previous))
	n.Mul(n, big.NewInt(10000))
	d := big.NewInt(previous)
	negative := n.Sign() < 0
	n.Abs(n)
	q, r := new(big.Int).QuoRem(n, d, new(big.Int))
	if new(big.Int).Lsh(r, 1).Cmp(d) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	if negative {
		q.Neg(q)
	}
	if !q.IsInt64() {
		return 0, ErrInvalidPrice
	}
	return q.Int64(), nil
}

type Delayed struct {
	Code          string      `json:"code"`
	Timestamp     json.Number `json:"timestamp"`
	Close         json.Number `json:"close"`
	PreviousClose json.Number `json:"previousClose"`
}
type Quote struct {
	Symbol     string
	TradingDay string
	AsOf       time.Time
	PriceE4    int64
	PreviousE4 *int64
}

func ParseDelayed(item Delayed, expectedCode string, market string, now time.Time) (Quote, error) {
	if item.Code != expectedCode {
		return Quote{}, ErrInvalidPrice
	}
	sec, err := item.Timestamp.Int64()
	if err != nil || sec <= 0 {
		return Quote{}, ErrInvalidPrice
	}
	observed := time.Unix(sec, 0).UTC()
	if observed.After(now.Add(time.Minute)) {
		return Quote{}, ErrInvalidPrice
	}
	price, err := PriceE4(item.Close)
	if err != nil {
		return Quote{}, err
	}
	q := Quote{AsOf: observed, PriceE4: price}
	if prev, e := PriceE4(item.PreviousClose); e == nil {
		q.PreviousE4 = &prev
	}
	loc := time.UTC
	if market == "JP" {
		loc, _ = time.LoadLocation("Asia/Tokyo")
	} else if market == "US" {
		loc, _ = time.LoadLocation("America/New_York")
	}
	q.TradingDay = observed.In(loc).Format("2006-01-02")
	return q, nil
}

type Bar struct {
	Day     string
	CloseE4 int64
}
type eodBar struct {
	Date  string      `json:"date"`
	Close json.Number `json:"close"`
}

func ParseEODBars(data []byte) ([]Bar, error) {
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.UseNumber()
	var rows []eodBar
	if err := dec.Decode(&rows); err != nil {
		return nil, err
	}
	if err := ensureJSONEOF(dec); err != nil {
		return nil, err
	}
	out := make([]Bar, 0, len(rows))
	seen := map[string]bool{}
	for _, r := range rows {
		if _, e := time.Parse("2006-01-02", r.Date); e != nil {
			return nil, ErrInvalidPrice
		}
		v, e := PriceE4(r.Close)
		if e != nil {
			return nil, e
		}
		if seen[r.Date] {
			return nil, ErrInvalidPrice
		}
		seen[r.Date] = true
		out = append(out, Bar{r.Date, v})
	}
	for i := 1; i < len(out); i++ {
		if out[i-1].Day > out[i].Day {
			return nil, ErrInvalidPrice
		}
	}
	if len(out) > 60 {
		out = out[len(out)-60:]
	}
	return out, nil
}

type jqResponse struct {
	Data []struct {
		Date  string      `json:"Date"`
		Close json.Number `json:"C"`
	} `json:"data"`
	PaginationKey string `json:"pagination_key"`
}

func ParseJQuantsBars(data []byte) ([]Bar, string, error) {
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.UseNumber()
	var rows jqResponse
	if err := dec.Decode(&rows); err != nil {
		return nil, "", err
	}
	if err := ensureJSONEOF(dec); err != nil {
		return nil, "", err
	}
	out := make([]Bar, 0, len(rows.Data))
	seen := map[string]bool{}
	for _, r := range rows.Data {
		if _, e := time.Parse("2006-01-02", r.Date); e != nil {
			return nil, "", ErrInvalidPrice
		}
		v, e := PriceE4(r.Close)
		if e != nil {
			return nil, "", e
		}
		if seen[r.Date] {
			return nil, "", ErrInvalidPrice
		}
		seen[r.Date] = true
		out = append(out, Bar{r.Date, v})
	}
	for i := 1; i < len(out); i++ {
		if out[i-1].Day > out[i].Day {
			return nil, "", ErrInvalidPrice
		}
	}
	return out, rows.PaginationKey, nil
}

func ensureJSONEOF(dec *json.Decoder) error {
	var extra any
	if err := dec.Decode(&extra); err == io.EOF {
		return nil
	} else if err != nil {
		return err
	}
	return ErrInvalidPrice
}
