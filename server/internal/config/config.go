package config

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	Host, Mode, Replay, Listen, DBPath, ConfigDir, Schedule, LogLevel string
	ExtraUS                                                           bool
	CollectionPaused                                                  bool
	EODUnitsDay, JQRequestsDay                                        int
	EODToken, JQAPIKey                                                string
}

func Load() (Config, error) {
	c := Config{Host: "localhost", Mode: "replay", Replay: "tokyo", Listen: "127.0.0.1:8080", DBPath: "./var/market.sqlite3", ConfigDir: "./config", Schedule: "daily", LogLevel: "info"}
	if path := os.Getenv("MARKET_ENV_FILE"); path != "" {
		if err := loadEnvFile(path); err != nil {
			return c, err
		}
	}
	get := func(key string, dst *string) {
		if v, ok := os.LookupEnv(key); ok {
			*dst = v
		}
	}
	get("MARKET_HOST", &c.Host)
	get("MARKET_MODE", &c.Mode)
	get("MARKET_REPLAY", &c.Replay)
	get("MARKET_LISTEN", &c.Listen)
	get("MARKET_DB", &c.DBPath)
	get("MARKET_CONFIG", &c.ConfigDir)
	get("MARKET_SCHEDULE", &c.Schedule)
	get("MARKET_LOG_LEVEL", &c.LogLevel)
	get("EODHD_API_TOKEN", &c.EODToken)
	get("JQUANTS_API_KEY", &c.JQAPIKey)
	for _, secret := range []struct {
		valueKey, fileKey string
		value             *string
	}{
		{"EODHD_API_TOKEN", "EODHD_API_TOKEN_FILE", &c.EODToken},
		{"JQUANTS_API_KEY", "JQUANTS_API_KEY_FILE", &c.JQAPIKey},
	} {
		file := os.Getenv(secret.fileKey)
		if file == "" {
			continue
		}
		if os.Getenv(secret.valueKey) != "" {
			return c, fmt.Errorf("set only one of %s and %s", secret.valueKey, secret.fileKey)
		}
		contents, err := os.ReadFile(file)
		if err != nil {
			return c, fmt.Errorf("read %s: %w", secret.fileKey, err)
		}
		*secret.value = strings.TrimSpace(string(contents))
	}
	if v, ok := os.LookupEnv("MARKET_EXTRA_US"); ok {
		parsed, err := strconv.ParseBool(v)
		if err != nil {
			return c, fmt.Errorf("MARKET_EXTRA_US: %w", err)
		}
		c.ExtraUS = parsed
	}
	if v, ok := os.LookupEnv("MARKET_COLLECTION_PAUSED"); ok {
		parsed, err := strconv.ParseBool(v)
		if err != nil {
			return c, fmt.Errorf("MARKET_COLLECTION_PAUSED: %w", err)
		}
		c.CollectionPaused = parsed
	}
	for key, dst := range map[string]*int{"MARKET_EOD_UNITS_DAY": &c.EODUnitsDay, "MARKET_JQ_REQUESTS_DAY": &c.JQRequestsDay} {
		if v, ok := os.LookupEnv(key); ok {
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, fmt.Errorf("%s must be a non-negative integer", key)
			}
			*dst = n
		}
	}
	if err := c.Validate(); err != nil {
		return c, err
	}
	return c, nil
}

func (c Config) Validate() error {
	if c.Mode != "replay" && c.Mode != "live" {
		return errors.New("MARKET_MODE must be replay or live")
	}
	if c.Mode == "replay" && !validScene(c.Replay) {
		return errors.New("MARKET_REPLAY must name a known fixture scene")
	}
	if c.Schedule != "daily" && c.Schedule != "active" {
		return errors.New("MARKET_SCHEDULE must be daily or active")
	}
	if c.DBPath == "" || c.ConfigDir == "" || c.Listen == "" {
		return errors.New("MARKET_DB, MARKET_CONFIG, and MARKET_LISTEN are required")
	}
	if c.Mode == "live" && (c.EODToken == "" || c.EODUnitsDay < 1) {
		return errors.New("live mode requires an EODHD token and a positive daily EOD budget")
	}
	return nil
}

func validScene(s string) bool {
	switch s {
	case "morning", "tokyo", "lunch", "partial", "us", "weekend":
		return true
	}
	return false
}

func loadEnvFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	s := bufio.NewScanner(f)
	for s.Scan() {
		line := strings.TrimSpace(s.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			return fmt.Errorf("invalid environment line")
		}
		key = strings.TrimSpace(key)
		value = strings.Trim(strings.TrimSpace(value), "\"'")
		if _, exists := os.LookupEnv(key); !exists {
			if err := os.Setenv(key, value); err != nil {
				return err
			}
		}
	}
	return s.Err()
}

func ResolvePath(base, path string) string {
	if filepath.IsAbs(path) {
		return filepath.Clean(path)
	}
	return filepath.Clean(filepath.Join(base, path))
}
