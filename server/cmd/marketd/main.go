package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/enjoydarts/miruba/server/internal/api"
	"github.com/enjoydarts/miruba/server/internal/config"
	"github.com/enjoydarts/miruba/server/internal/live"
	"github.com/enjoydarts/miruba/server/internal/store"
)

func main() { code := run(os.Args[1:]); os.Exit(code) }

func run(args []string) int {
	if len(args) == 0 {
		usage()
		return 2
	}
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	root, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	dbPath := config.ResolvePath(root, cfg.DBPath)
	migration := filepath.Join(root, "storage", "001_init.sql")
	switch args[0] {
	case "check-config":
		if err = checkConfig(cfg, root); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 2
		}
		fmt.Println("configuration ok")
		return 0
	case "migrate":
		st, e := store.Open(dbPath, cfg.Mode, migration)
		if e != nil {
			fmt.Fprintln(os.Stderr, e)
			return 1
		}
		defer st.DB.Close()
		fmt.Println("database schema 1 ready")
		return 0
	case "device":
		return deviceCommand(args[1:], dbPath, cfg.Mode, migration)
	case "serve":
		if err = checkConfig(cfg, root); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 2
		}
		return serve(cfg, root, dbPath, migration)
	case "sync":
		return syncCommand(args[1:], cfg)
	case "status":
		return statusCommand(args[1:], cfg, dbPath, migration, root)
	case "backup":
		return backupCommand(args[1:], dbPath, cfg.Mode, migration)
	default:
		usage()
		return 2
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: marketd {check-config|migrate|device add|device list|device revoke|serve|sync|status|backup}")
}

func checkConfig(c config.Config, root string) error {
	if err := c.Validate(); err != nil {
		return err
	}
	for _, name := range []string{"symbols.json", "calendar.json"} {
		b, err := os.ReadFile(filepath.Join(config.ResolvePath(root, c.ConfigDir), name))
		if err != nil {
			return fmt.Errorf("read config %s: %w", name, err)
		}
		var value any
		if err = json.Unmarshal(b, &value); err != nil {
			return fmt.Errorf("parse config %s: %w", name, err)
		}
	}
	if c.Mode == "replay" {
		path := filepath.Join(root, "fixtures", "board", c.Replay+".json")
		b, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("read replay fixture: %w", err)
		}
		if len(b) > 32768 {
			return errors.New("replay fixture exceeds API response limit")
		}
		var board map[string]any
		if err = json.Unmarshal(b, &board); err != nil {
			return fmt.Errorf("parse replay fixture: %w", err)
		}
		if board["mode"] != "replay" || board["focus"] == nil || board["quotes"] == nil {
			return errors.New("replay fixture is missing required board fields")
		}
	}
	return nil
}

func deviceCommand(args []string, dbPath, mode, migration string) int {
	if len(args) < 1 {
		usage()
		return 2
	}
	st, err := store.Open(dbPath, mode, migration)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer st.DB.Close()
	switch args[0] {
	case "add":
		fs := flag.NewFlagSet("device add", flag.ContinueOnError)
		label := fs.String("label", "", "human-readable device label")
		if err = fs.Parse(args[1:]); err != nil {
			return 2
		}
		if *label == "" {
			fmt.Fprintln(os.Stderr, "device add requires --label")
			return 2
		}
		id, token, e := st.AddDevice(*label)
		if e != nil {
			fmt.Fprintln(os.Stderr, e)
			return 1
		}
		fmt.Fprintf(os.Stderr, "device_id=%s\n", id)
		fmt.Println(token)
		return 0
	case "list":
		if len(args) != 1 {
			usage()
			return 2
		}
		items, e := st.ListDevices()
		if e != nil {
			fmt.Fprintln(os.Stderr, e)
			return 1
		}
		fmt.Printf("DEVICE_ID\tLABEL\tFIRMWARE\tLAST_SEEN_UTC\tREVOKED\n")
		for _, d := range items {
			fw := d.Firmware.String
			seen := ""
			if d.LastSeen.Valid {
				seen = time.Unix(d.LastSeen.Int64, 0).UTC().Format(time.RFC3339)
			}
			revoked := "no"
			if d.Revoked.Valid {
				revoked = "yes"
			}
			fmt.Printf("%s\t%s\t%s\t%s\t%s\n", d.ID, d.Label, fw, seen, revoked)
		}
		return 0
	case "revoke":
		fs := flag.NewFlagSet("device revoke", flag.ContinueOnError)
		id := fs.String("id", "", "device ID")
		if err = fs.Parse(args[1:]); err != nil {
			return 2
		}
		if *id == "" {
			fmt.Fprintln(os.Stderr, "device revoke requires --id")
			return 2
		}
		if e := st.RevokeDevice(*id, time.Now()); e != nil {
			fmt.Fprintln(os.Stderr, e)
			return 1
		}
		fmt.Println("device revoked")
		return 0
	default:
		usage()
		return 2
	}
}

func serve(c config.Config, root, dbPath, migration string) int {
	st, err := store.Open(dbPath, c.Mode, migration)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer st.DB.Close()
	var body []byte
	ready := st.Ready
	var runner *live.Runner
	var calendar *live.Calendar
	if c.Mode == "replay" {
		body, err = os.ReadFile(filepath.Join(root, "fixtures", "board", c.Replay+".json"))
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
	} else {
		var loadErr error
		calendar, loadErr = live.LoadCalendar(filepath.Join(config.ResolvePath(root, c.ConfigDir), "calendar.json"))
		if loadErr != nil {
			fmt.Fprintln(os.Stderr, "invalid live calendar")
			return 2
		}
		runner = live.NewRunner(st.DB, c, calendar)
	}
	apiServer := api.New(st, c.Mode, body, ready)
	if c.Mode == "live" {
		apiServer.SetBoardBuilder(func() ([]byte, error) {
			return live.BuildSnapshot(st.DB, calendar, c.ExtraUS, c.Schedule, time.Now().UTC())
		})
	}
	httpServer := &http.Server{Addr: c.Listen, Handler: apiServer, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 8 * 1024}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	var planner sync.WaitGroup
	if runner != nil && !c.CollectionPaused {
		planner.Add(1)
		go func() { defer planner.Done(); runPlanner(ctx, runner) }()
	}
	done := make(chan error, 1)
	go func() { done <- httpServer.ListenAndServe() }()
	fmt.Fprintf(os.Stderr, "marketd listening on %s in %s mode\n", c.Listen, c.Mode)
	select {
	case <-ctx.Done():
		shutdown, cancelShutdown := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancelShutdown()
		if err = httpServer.Shutdown(shutdown); err != nil {
			fmt.Fprintln(os.Stderr, err)
			planner.Wait()
			return 1
		}
		planner.Wait()
		return 0
	case err = <-done:
		cancel()
		planner.Wait()
		if err != nil && err != http.ErrServerClosed {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		return 0
	}
}

func syncCommand(args []string, c config.Config) int {
	fs := flag.NewFlagSet("sync", flag.ContinueOnError)
	dry := fs.Bool("dry-run", false, "show current planned work")
	due := fs.Bool("due", false, "run due work")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *dry == *due {
		fmt.Fprintln(os.Stderr, "choose exactly one of --dry-run or --due")
		return 2
	}
	if c.Mode == "replay" {
		fmt.Fprintln(os.Stderr, "sync is unavailable in replay mode")
		return 2
	}
	if *due && c.CollectionPaused {
		fmt.Fprintln(os.Stderr, "live collection is paused by MARKET_COLLECTION_PAUSED")
		return 2
	}
	root, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	dbPath := config.ResolvePath(root, c.DBPath)
	st, err := store.Open(dbPath, c.Mode, filepath.Join(root, "storage", "001_init.sql"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer st.DB.Close()
	calendar, err := live.LoadCalendar(filepath.Join(config.ResolvePath(root, c.ConfigDir), "calendar.json"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "invalid live calendar")
		return 2
	}
	runner := live.NewRunner(st.DB, c, calendar)
	now := time.Now().UTC()
	if *dry {
		jobs, dueErr := runner.Due(now)
		if dueErr != nil {
			fmt.Fprintln(os.Stderr, "could not read live collection state")
			return 1
		}
		out := make([]map[string]any, 0, len(jobs))
		for _, job := range jobs {
			out = append(out, map[string]any{"provider": job.Provider, "dataset": job.Dataset, "symbol": job.Symbol, "units": job.Units, "slot": job.Slot.UTC().Format(time.RFC3339)})
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		budgets := map[string]int{"eodhd": remainingBudget(st.DB, "eodhd", c.EODUnitsDay, now), "jquants": remainingBudget(st.DB, "jquants", c.JQRequestsDay, now)}
		if err = enc.Encode(map[string]any{"mode": "live", "schedule": c.Schedule, "planned": out, "budget_remaining": budgets}); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		return 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	jobs, err := runner.SyncOnce(ctx, now)
	if err != nil {
		fmt.Fprintf(os.Stderr, "sync completed with provider failures across %d jobs\n", len(jobs))
		return 3
	}
	fmt.Printf("completed %d jobs\n", len(jobs))
	return 0
}

func remainingBudget(db *sql.DB, provider string, limit int, now time.Time) int {
	var used int
	if err := db.QueryRow("SELECT COALESCE(used,0) FROM budget WHERE provider=? AND day_utc=?", provider, now.UTC().Format("2006-01-02")).Scan(&used); err != nil && err != sql.ErrNoRows {
		return 0
	}
	remaining := limit - used
	if remaining < 0 {
		return 0
	}
	return remaining
}

func runPlanner(ctx context.Context, runner *live.Runner) {
	for {
		now := time.Now().UTC()
		next := now.Truncate(time.Minute).Add(time.Minute)
		timer := time.NewTimer(time.Until(next))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			syncCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
			jobs, err := runner.SyncOnce(syncCtx, next)
			cancel()
			if err != nil {
				fmt.Fprintf(os.Stderr, "scheduled sync had provider failures across %d jobs\n", len(jobs))
			}
		}
	}
}

func statusCommand(args []string, c config.Config, dbPath, migration, root string) int {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "print JSON")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	st, err := store.Open(dbPath, c.Mode, migration)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer st.DB.Close()
	var version int
	if err = st.DB.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	var devices int
	if err = st.DB.QueryRow("SELECT count(*) FROM devices WHERE revoked_s IS NULL").Scan(&devices); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	day := time.Now().UTC().Format("2006-01-02")
	budgetRows, err := st.DB.Query("SELECT provider,used FROM budget WHERE day_utc=? ORDER BY provider", day)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	usedBudgets := map[string]int{}
	for budgetRows.Next() {
		var provider string
		var used int
		if err = budgetRows.Scan(&provider, &used); err != nil {
			budgetRows.Close()
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		usedBudgets[provider] = used
	}
	if err = budgetRows.Err(); err != nil {
		budgetRows.Close()
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	budgetRows.Close()
	ingestRows, err := st.DB.Query("SELECT provider,dataset,symbol,last_try_s,last_ok_s,next_try_s,failures,error_code FROM ingest_state ORDER BY provider,dataset,symbol")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	ingest := make([]map[string]any, 0)
	for ingestRows.Next() {
		var provider, dataset, symbol string
		var tried int64
		var succeeded, next sql.NullInt64
		var failures int
		var reason sql.NullString
		if err = ingestRows.Scan(&provider, &dataset, &symbol, &tried, &succeeded, &next, &failures, &reason); err != nil {
			ingestRows.Close()
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		item := map[string]any{"provider": provider, "dataset": dataset, "symbol": symbol, "last_try_utc": time.Unix(tried, 0).UTC().Format(time.RFC3339), "failures": failures}
		if succeeded.Valid {
			item["last_success_utc"] = time.Unix(succeeded.Int64, 0).UTC().Format(time.RFC3339)
		} else {
			item["last_success_utc"] = nil
		}
		if next.Valid {
			item["next_try_utc"] = time.Unix(next.Int64, 0).UTC().Format(time.RFC3339)
		} else {
			item["next_try_utc"] = nil
		}
		if reason.Valid {
			item["error_code"] = reason.String
		}
		ingest = append(ingest, item)
	}
	if err = ingestRows.Err(); err != nil {
		ingestRows.Close()
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	ingestRows.Close()
	budgets := map[string]map[string]int{}
	for provider, limit := range map[string]int{"eodhd": c.EODUnitsDay, "jquants": c.JQRequestsDay} {
		used := usedBudgets[provider]
		remaining := limit - used
		if remaining < 0 {
			remaining = 0
		}
		budgets[provider] = map[string]int{"used": used, "limit": limit, "remaining": remaining}
	}
	calendar, calendarErr := live.LoadCalendar(filepath.Join(config.ResolvePath(root, c.ConfigDir), "calendar.json"))
	if calendarErr != nil {
		fmt.Fprintln(os.Stderr, "invalid live calendar")
		return 2
	}
	out := map[string]any{"mode": c.Mode, "db_version": version, "active_devices": devices, "schedule": c.Schedule, "collection_paused": c.CollectionPaused, "budgets_utc_today": budgets, "ingestion": ingest, "calendar_edition": calendar.Edition, "calendar_years": calendar.Years}
	if *asJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		if err = enc.Encode(out); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
	} else {
		for k, v := range out {
			fmt.Printf("%s: %v\n", k, v)
		}
	}
	return 0
}

func backupCommand(args []string, dbPath, mode, migration string) int {
	fs := flag.NewFlagSet("backup", flag.ContinueOnError)
	out := fs.String("out", "", "new backup path")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *out == "" {
		fmt.Fprintln(os.Stderr, "backup requires --out PATH")
		return 2
	}
	st, err := store.Open(dbPath, mode, migration)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer st.DB.Close()
	sum, err := st.Backup(*out)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Printf("sha256=%s\n", sum)
	return 0
}
