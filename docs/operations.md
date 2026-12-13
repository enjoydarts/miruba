# Operations

Miruba runs as one TypeScript Cloudflare Worker with a Miruba-only D1 database. `fetch()` serves the device API and `scheduled()` runs market collection. The Worker does not need an external VM or always-on process. The `replay` environment is the default; it uses synthetic fixtures, local D1, no provider credentials, and no Cron trigger.

## Local development and administration

Use Node.js 24 or later. Install dependencies and start the local Worker from the repository root:

```sh
cd server
npm ci
npx cf d1 migrations apply 00000000-0000-4000-8000-000000000001 --local --mode replay --dir migrations
npm run dev
```

The local server uses the `replay` mode and local D1. Apply local migrations before first use as shown above. Run `npm run admin -- check-config` to inspect settings. Admin operations default to local replay; they do not expose a public management API. Never point a local replay token or database at a live environment.

Create a device registration and securely retain the one-time token printed by the command:

```sh
npm run admin -- devices add --label desk
npm run admin -- devices list
npm run admin -- devices revoke --id DEVICE_ID
```

The token is displayed only at creation. Provision it only on its designated Tab5. For an integration fixture, create a temporary local registration with `devices add --label integration` and pass the returned token to the local test process through its environment; revoke the registration after the test. Do not commit tokens or paste them into shell history.

### Prepare a live device credential offline

To prepare a credential for a future live database without connecting to Cloudflare, run:

```sh
npm run admin -- devices prepare --label desk --output /private/tmp/miruba-device.sql
```

The command creates the SQL file exclusively with mode `0600`; it refuses to overwrite an existing path. The file contains a single device insert with the UUID, label, UTC issue time, and SHA-256 token hash. The raw random token is printed once to stdout and is never written to the SQL file. Save that token in the approved device provisioning channel. Treat the SQL file as private too, and inspect it before any later use.

When a live account operation is separately approved, verify the selected Cloudflare profile and exact D1 UUID first. Set `CF_PROFILE` to the intended profile name and `MIRUBA_LIVE_D1_ID` to the dedicated live database UUID. Confirm the identity with `npx cf auth whoami --profile "$CF_PROFILE"`. Apply the prepared insert only to that authenticated live D1 target using its SQL console. Check the database UUID displayed in the console against `MIRUBA_LIVE_D1_ID`, review the statement, and verify the new device ID. Keep the SQL and token out of shell arguments, logs, tickets, and source control.

To revoke a live device in a separately approved operation, first review the account and target, then use the idempotent D1 update below. It preserves the original revocation time if repeated. `--dry-run` only validates the request and does not change the database:

```sh
npx cf auth whoami --profile "$CF_PROFILE"
npx cf d1 query "$MIRUBA_LIVE_D1_ID" --mode live --profile "$CF_PROFILE" --sql "UPDATE devices SET revoked_s=COALESCE(revoked_s,strftime('%s','now')) WHERE device_id='DEVICE_UUID'" --dry-run
```

After reviewing the selected profile, UUID, and dry-run output, an operator may repeat the same command without `--dry-run`.

Administrative commands also include:

```sh
npm run admin -- sync --dry-run
npm run admin -- sync --due --mode live
npm run admin -- status
```

`sync --dry-run` prints planned work without contacting a provider. `sync --due --mode live` targets the local live database and requires `MARKET_COLLECTION_PAUSED=false`, a positive quota, and provider credentials in the process environment. It passes through the same D1 budget reservation as Cron. This admin script has no remote mode. Any future remote operation must name its target explicitly. Keep upstream URL query strings, credentials, and tokens out of logs and traces.

## Live configuration

Live and replay must use separate Workers, D1 databases, and device tokens. Configure EODHD and J-Quants credentials as Cloudflare Workers Secrets. Keep calendar and symbol configuration in the build. Confirm provider account permissions, eligible instruments, quota costs, latency, and redistribution terms before enabling collection. The UTC Cron Trigger evaluates collection once per minute. Market calendars, session state, due schedules, retry state, and remaining provider budget determine whether a request is sent.

Ticker search and collection for US listings use the EODHD daily budget. Security-code lookup and daily close collection for Tokyo listings use the J-Quants daily budget. Favorite quote reads serve stored data. A deployment operator supplies provider credentials and access appropriate for their use. [EODHD search](https://eodhd.com/financial-apis/search-api-for-stocks-etfs-mutual-funds) · [EODHD personal use](https://eodhd.com/help/personal-use) · [J-Quants listing lookup](https://jpx-jquants.com/en/spec/eq-master) · [J-Quants daily prices](https://jpx-jquants.com/en/spec/eq-bars-daily)

Apply the favorites migration (`0003_favorites.sql`) to the target D1 database before deploying the Worker version with favorites support. Update device firmware after the Worker can serve the new endpoints.

Check the selected account's per-invocation D1 and Workers limits against the planned initial backfill, including pagination and the optional additional US symbols. Measure the first live runs while collection is supervised. [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

No production resource is created or changed by the local development steps. Before an eventual deployment, an operator must explicitly choose the Cloudflare account, verify the existing `miruba.app` zone and DNS records, and attach only the API hostname (`api.miruba.app`). Do not change the root domain. Follow the current project configuration and official `cf` CLI help for resource operations; do not use Wrangler for this project. Review the planned resource and target before each remote operation.

After approval for the real account, prepare the live configuration from `server/`:

1. Confirm the Cloudflare account with `npx cf auth whoami --profile "$CF_PROFILE"`. Confirm the existing `miruba.app` zone and the API hostname. Create or select the dedicated D1 database after reviewing `npx cf d1 create --name miruba-live --profile "$CF_PROFILE" --dry-run`.
2. Export `MIRUBA_LIVE_D1_ID` with that database's UUID. Review `npx cf d1 migrations apply "$MIRUBA_LIVE_D1_ID" --mode live --profile "$CF_PROFILE" --dir migrations --dry-run` before applying migrations.
3. Export `MIRUBA_CUSTOM_DOMAIN=api.miruba.app`. Keep `MARKET_COLLECTION_PAUSED=true` and both quotas at zero for the initial version. The paused deployment requires no provider secrets. Review `npx cf deploy --mode live --profile "$CF_PROFILE" --dry-run --no-provision` before deploying.
4. Verify health, authentication, and identity-encoded fixed-length responses through the API hostname. An empty database serves a board with missing prices until the first successful collection.
5. After verifying the provider accounts and usage limits, prepare a private JSON secrets file. Include the EODHD token and the J-Quants key if enabling its quota. Configure the positive quotas and schedule, set `MARKET_COLLECTION_PAUSED=false`, and pass the private file with `--secrets-file` for dry run and deployment. Verify board freshness, provider budget consumption, and Tab5 acceptance on a registered device.

The configuration declares one live Cron at `* * * * *`, the dedicated D1 binding, and an optional Custom Domain for the API hostname. The local replay mode declares neither a Cron nor a Custom Domain. [Cloudflare project configuration](https://developers.cloudflare.com/cf/projects/cloudflare-config/) · [Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)


## Live weather configuration

Weather replay uses synthetic data. For live weather, set `WEATHER_DEVICE_ID` to the Miruba device ID that should receive the forecast and `VISTINK_LOCATION_ORIGIN` to the HTTPS origin of your Vistink installation. Vistink must provide its authenticated `GET /v1/location` endpoint. Configure a dedicated read credential on Vistink and supply its matching bearer token to Miruba as the `VISTINK_LOCATION_READ_TOKEN` Workers Secret. Use a dedicated credential distinct from your Vistink device and location-write tokens.

The Worker uses a position observed within the last 24 hours. It rounds latitude and longitude to two decimal places for Open-Meteo and uses three decimal places for HeartRails Geo API in Japan to look up the prefecture and municipality. It resolves the municipality against JMA's forecast area hierarchy. Operators with a fixed Japanese forecast region can set both `JMA_OFFICE_CODE` and `JMA_AREA_CODE` to explicitly select its JMA forecast. Leave these unset for a location that moves between regions. The authenticated weather response carries weather data, an optional locality, and the location observation time. Enable this integration only for a device authorized to display that location.

The default Open-Meteo API is for non-commercial use. Display attribution to Open-Meteo and the Japan Meteorological Agency on the weather view. Miruba selects and formats the JMA regional forecast text for display. [Open-Meteo API terms](https://open-meteo.com/en/terms) · [JMA regional forecasts](https://www.jma.go.jp/bosai/forecast/) · [JMA data terms](https://www.jma.go.jp/jma/kishou/info/coment.html)

Japanese locality names use HeartRails Geo API. The source is the Location Reference Information Download Service of Japan's Ministry of Land, Infrastructure, Transport and Tourism, as adapted by HeartRails. [HeartRails Geo API](https://geoapi.heartrails.com/api.html) · [MLIT Location Reference Information](https://nlftp.mlit.go.jp/isj/)

The overview uses JMA's forecast report for the resolved forecast office. The chart uses JMA's latest monochrome observed surface analysis for Japan and nearby waters. The device scales the original chart to fit the display. [JMA forecast reports](https://www.jma.go.jp/bosai/forecast/) · [JMA weather charts](https://www.jma.go.jp/bosai/weather_map/) · [JMA data terms](https://www.jma.go.jp/jma/kishou/info/coment.html)

## Secrets, migration, and database care

Use Workers Secrets for `EODHD_API_TOKEN` and `JQUANTS_API_KEY`; do not store keys in source, ordinary variables, command-line arguments, fixtures, or diagnostics. Remote secrets and database commands must target a named live resource explicitly. Never run a local admin command against live mode by accident.

`server/migrations/0001_init.sql` is the initial D1 schema. Do not edit an already-applied migration; add a new numbered migration. Use D1's batch API for related multi-statement writes. Keep the former SQLite schema's meanings and retention policy when migrating data. If the repository contains legacy data, generate migration SQL from a copy only; compare per-symbol counts, recent closes, revoked devices, and current-day provider reservations in a separate verification database before planning a cutover. Stop the old collector before applying a final delta to avoid double collection. For a new installation, start with an empty D1 database.

For a copied legacy SQLite database, prepare an offline import with `python3 tools/migrate_legacy.py /path/to/legacy-copy.sqlite3 --output /private/path/miruba-import.sql.private`. Use a migrated, empty verification D1 as the target, keep collection paused, and compare symbols, bars, quotes, revoked devices, and provider usage before considering cutover. The generated import SQL includes the bounded board cache, so verify its cache generation and timestamps alongside source rows. Do not point the importer or its output at a live database.

Do not run operational SQL directly on a production database without an explicit target and reviewed change. D1 migrations, remote export, restore, and account actions are not part of ordinary local checks.

## Monitoring and recovery

For later live operation, review Worker CPU time and failures, D1 read/write counts, provider-specific actual reservations, and last successful collection. Keep secrets and provider details out of logs. Retry state is durable in D1; budget reservations count even when the upstream outcome is unknown.

Plan scheduled D1 exports to a private R2 bucket and retain seven daily and four weekly generations. Rehearse recovery by importing an export into a separate D1 database and verifying source data, the board cache, device revocations, and provider usage. For an approved live Time Travel operation, pause collection and capture the current bookmark with `npx cf d1 time-travel get-bookmark "$MIRUBA_LIVE_D1_ID" --profile "$CF_PROFILE"`. Time Travel restores the selected database in place. Review the exact database and historical bookmark with `npx cf d1 time-travel restore "$MIRUBA_LIVE_D1_ID" --bookmark "$RECOVERY_BOOKMARK" --profile "$CF_PROFILE" --dry-run`. After restoring, reconcile revocations and current-day provider usage before resuming collection. Use Worker version rollback separately to revert application code. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

## Legacy output comparison

When comparing with a previous marketd/SQLite build, use an isolated copy of its database and compare the same fixed clock, market calendar, provider fixtures, and symbol configuration. Compare normalized upstream observations, daily close series, session/focus state, rounded `price_e4` and `change_bp`, API JSON, authentication/expiry behavior, and provider-call budgets. Keep the legacy build read-only and stop its collector during cutover. Never use a production database as the comparison copy.
