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

Use the project-pinned `cf` CLI for remote operations. The commands below use the upstream project's API hostname as an example. For a self-hosted deployment, set the allowed API hostname in [the Cloudflare configuration](../server/cloudflare.config.ts) to a hostname in a zone you control. Use that same hostname in `MIRUBA_CUSTOM_DOMAIN` and in the Tab5 provisioning command. Select your own Cloudflare account and dedicated D1 database, and review each remote operation against those targets.

After approval for the real account, prepare the live configuration from `server/`:

1. Confirm the Cloudflare account with `npx cf auth whoami --profile "$CF_PROFILE"`. Confirm your zone and API hostname. Create or select the dedicated D1 database after reviewing `npx cf d1 create --name miruba-live --profile "$CF_PROFILE" --dry-run`.
2. Export `MIRUBA_LIVE_D1_ID` with that database's UUID. Review `npx cf d1 migrations apply "$MIRUBA_LIVE_D1_ID" --mode live --profile "$CF_PROFILE" --dir migrations --dry-run` before applying migrations.
3. Set `MIRUBA_CUSTOM_DOMAIN` to the API hostname allowed by your configuration. Keep `MARKET_COLLECTION_PAUSED=true` and both quotas at zero for the initial version. The paused deployment requires no provider secrets. Review `npx cf deploy --mode live --profile "$CF_PROFILE" --dry-run --no-provision` before deploying.
4. Verify health, authentication, and identity-encoded fixed-length responses through the API hostname. An empty database serves a board with missing prices until the first successful collection.
5. After verifying the provider accounts and usage limits, prepare a private JSON secrets file. Include the EODHD token and the J-Quants key if enabling its quota. Configure the positive quotas and schedule, set `MARKET_COLLECTION_PAUSED=false`, and pass the private file with `--secrets-file` for dry run and deployment. Verify board freshness, provider budget consumption, and Tab5 acceptance on a registered device.

The configuration declares one live Cron at `* * * * *`, the dedicated D1 binding, and an optional Custom Domain for the API hostname. The local replay mode declares neither a Cron nor a Custom Domain. [Cloudflare project configuration](https://developers.cloudflare.com/cf/projects/cloudflare-config/) · [Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)


## Live weather configuration

Weather replay uses synthetic data. For live weather, set `WEATHER_DEVICE_ID` to the Miruba device ID that should receive the forecast. Add other authorized IDs using a comma-separated `WEATHER_DEVICE_IDS` binding. These devices share the same configured Vistink location and its cached forecasts. Set `VISTINK_LOCATION_ORIGIN` to the HTTPS origin of your Vistink installation. Vistink must provide its authenticated `GET /v1/location` endpoint. Configure a dedicated read credential on Vistink and supply its matching bearer token to Miruba as the `VISTINK_LOCATION_READ_TOKEN` Workers Secret. Use a dedicated credential distinct from your Vistink device and location-write tokens.

The Worker uses a position observed within the last 24 hours. It rounds latitude and longitude to two decimal places for Open-Meteo and uses three decimal places for HeartRails Geo API in Japan to look up the prefecture and municipality. It resolves the municipality against JMA's forecast area hierarchy. Operators with a fixed Japanese forecast region can set both `JMA_OFFICE_CODE` and `JMA_AREA_CODE` to explicitly select its JMA forecast. Leave these unset for a location that moves between regions. The authenticated weather response carries weather data, an optional locality, and the location observation time. Enable this integration only for a device authorized to display that location.

### Weather data credits

- Weather data by Open-Meteo.com under CC BY 4.0. Miruba rounds and formats values for the display. The default hosted API is for non-commercial use. [Open-Meteo](https://open-meteo.com/) · [Data license](https://open-meteo.com/en/license) · [API terms](https://open-meteo.com/en/terms)
- The Japan Meteorological Agency supplies the regional forecasts, forecast reports, and observed surface charts. Miruba selects and formats forecast text and scales the original charts to fit the display. [JMA forecasts and reports](https://www.jma.go.jp/bosai/forecast/) · [JMA weather charts](https://www.jma.go.jp/bosai/weather_map/) · [JMA website terms](https://www.jma.go.jp/jma/en/copyright.html)
- Japanese locality names come from HeartRails Geo API, which adapts data from the Location Reference Information Download Service of Japan's Ministry of Land, Infrastructure, Transport and Tourism. The **Device information** (端末情報) screen carries the credit required by HeartRails. [HeartRails Geo API](https://geoapi.heartrails.com/api.html) · [MLIT Location Reference Information](https://nlftp.mlit.go.jp/isj/)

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

## TomTom traffic

Traffic is opt-in for live operation and uses an independent replay fixture by default on local replay Workers. The nearby dashboard does not need registered routes. The legacy route configuration contains a verified E6 corridor and four illustrative candidates. Set `TRAFFIC_REPLAY=mixed|clear|unavailable|changed` to select synthetic conditions independently of `MARKET_REPLAY`. Use the real local Worker, rather than the legacy reference server, for this feature. The local admin `check-config` and `status` report configuration and reservation metadata without revealing credentials.

The default traffic profile is **Nearby** (現在地周辺). It reads Vistink's latest location through the existing authenticated `/v1/location` integration. The Worker ranks verified registered routes by distance to their directed corridor and constructs a bounded box around the coarsened current location for incidents. It does not track or save the location, and the exact coordinate is never sent to the traffic provider or the device. A missing or invalid Vistink observation makes the nearby result unavailable without a TomTom call. The saved observation remains usable regardless of age unless an operator configures a positive maximum age. The incident allowance and interval are shared across fixed and dynamic areas. The national expressway number filter is based on the [MLIT route number list](https://www.mlit.go.jp/road/sign/numbering/en/list/) and [Shuto C1 designation](https://www.shutoko.jp/driving/route/).

The Tab5 nearby dashboard requests `/v1/traffic/nearby/full`. It groups the full set of matched incident reports by highway number and returns all matched details in the same response, so no manual corridor registration or Routing API calls are required. Retained-display responses may omit a display expiry after operator approval; the device keeps the last successful snapshot in RAM until replacement, still showing its acquisition time. The legacy registered-route endpoints remain available for compatible clients when configured by the operator.

### Live prerequisites

Before enabling traffic, verify the contract permits an always-on personal, mapless desk display, Worker relay, the planned display lifetime and the exact required credits. Confirm whether an official copyright/attribution service is required and account for any additional requests. The implementation displays operator-confirmed text; a contract requiring a logo or additional attribution calls needs the appropriate licensed assets or integration first. The contract terms and the individual plan remain operator verification items. [TomTom terms](https://docs.tomtom.com/legal/terms-and-conditions) · [TomTom copyrights](https://www.tomtom.com/legal/copyrights/)

Use an independent source or operator survey to fill each verified route's origin/destination, ordered waypoints and directional motorway corridor (GeoJSON longitude, latitude coordinate order), road number, direction and verification source/date. Only mark `verified` after confirmation. A fixed incident area needs its own evidence and a valid Japan bounding box in west, south, east, north order, with an area no greater than 10,000 km². The default examples must remain disabled until verified. Limit verified profiles to six directional routes total, preferably five. Nearby incidents may operate independently of verified route configuration using the authorized Vistink location. The adapter requires matching motorway sections and closely aligned directed geometry (25 m), and suppresses values otherwise. No public traffic data is stored or committed.

The E6 Nagareyama IC to Misato JCT inbound corridor is verified using an ordered chain of one-way E6 motorway ways from OpenStreetMap and the directional route in NEXCO East's December 27, 2024 notice. The configured geometry is derived from OpenStreetMap data, © OpenStreetMap contributors, under the [Open Database License (ODbL)](https://www.openstreetmap.org/copyright). The source and way IDs are recorded in `config/traffic.json`. The actual Routing API returned a matched route with travel time in a separate diagnostic. The other candidate corridors remain unverified. [NEXCO East notice](https://www.e-nexco.co.jp/pressroom/cms_assets/pressroom/2024/12/27/pdf.pdf#page=5)

| Setting | Default / required value |
| --- | --- |
| `TRAFFIC_ENABLED` | `false` |
| `TRAFFIC_DEVICE_ID` | Empty; legacy single-device allowlist entry |
| `TRAFFIC_DEVICE_IDS` | Optional comma-separated device IDs; may authorize additional devices under the same traffic license and global provider budget |
| `TOMTOM_API_KEY` | Workers Secret, required only when live traffic is enabled |
| `TRAFFIC_LICENSE_CONFIRMED` | `false`; confirm agreement and display conditions |
| `TRAFFIC_ATTRIBUTION` | Empty; approved exact credit text (up to 256 UTF-8 bytes) |
| `TRAFFIC_PROFILE` | `kanto`; configured fallback/explicit fixed profile |
| `TRAFFIC_LOCATION_MODE` | `nearby`; choose `fixed` for the original profile behavior |
| `TRAFFIC_NEARBY_RADIUS_KM` | 30 km, bounded to 1–40, approximate box half-width and maximum route distance |
| `TRAFFIC_LOCATION_MAX_AGE_S` | 0; uses the most recently saved Vistink observation without an age limit. A positive value optionally sets a maximum age in seconds. |
| `VISTINK_LOCATION_ORIGIN` / `VISTINK_LOCATION_READ_TOKEN` | Existing location origin and Workers read secret; needed by nearby mode |
| `TRAFFIC_DISPLAY_MAX_AGE_S` | Unset; explicit positive approved lifetime, at most 86400 |
| `TRAFFIC_KEEP_LAST_DISPLAY` | `false`; when true, an operator-authorized direct response can remain on the device display for the configured lifetime while HTTP caching remains disabled |
| `TRAFFIC_ROUTE_INTERVAL_S` | 900 seconds or longer |
| `TRAFFIC_INCIDENTS_ENABLED` | `false` |
| `TRAFFIC_INCIDENT_INTERVAL_S` | 1800 seconds or longer; 900 only with explicit confirmation |
| `TRAFFIC_INCIDENT_15M_CONFIRMED` | `false`; check the smaller remaining allowance first |
| `TRAFFIC_ROUTING_MONTHLY_LIMIT` | 0; suggested maximum 18000 |
| `TRAFFIC_INCIDENT_MONTHLY_LIMIT` | 0; suggested maximum 2200 |

Apply the new migration only to the selected database using the existing D1 migration workflow and keep local/replay separate from production. For local diagnostics, put the key in the ignored, mode-0600 `server/.dev.vars.live` file. Register the Workers Secret only in the separately approved production environment. Disable with `TRAFFIC_ENABLED=false`; disable incidents independently with `TRAFFIC_INCIDENTS_ENABLED=false`. To roll back, disable traffic and roll back Worker and firmware versions using the existing tooling. Leave the migration and its reservation ledger intact. A provider 401 or 403 persistently pauses that API. After correcting the credential and checking the plan, an operator must explicitly clear that API's disabled cooldown entry in the selected database. For local simulation use `npm --prefix server run admin -- traffic resume --api routing --mode live` (or `incidents`). Never reset quota accounting as part of a retry.

By default, the display lifetime is limited by explicit HTTP freshness and the configured operator cap. The operator can enable `TRAFFIC_KEEP_LAST_DISPLAY` after confirming the permitted display use. This keeps a directly fetched snapshot with its fetch timestamp in device RAM for the configured display lifetime, including responses carrying no-cache. HTTP cache reuse remains disabled. Missing, invalid or no-store directives, and responses already past an explicit freshness lifetime on arrival, remain unavailable. Cache API, KV, D1, R2, logs, backups and firmware persistent storage must never contain live traffic content. [Routing v3](https://docs.tomtom.com/routing-api/documentation/tomtom-orbis-maps/v3/calculate-route) · [Incident Details v2](https://docs.tomtom.com/traffic-api/documentation/tomtom-orbis-maps/v2/traffic-incidents/incident-details)

The authorized one-request-per-API diagnostic on December 18, 2026 received HTTP 200 for both endpoints. Routing returned `no-cache, no-transform`; Incident Details returned `max-age=60`. Under the default conservative policy these would prevent route display and limit incident display to 60 seconds. The operator-authorized last display policy allows the configured display lifetime while the 30-minute incident request interval still applies. Both APIs list Japan on their coverage tables. [Routing coverage](https://docs.tomtom.com/routing-api/documentation/tomtom-orbis-maps/v3/product-information/market-coverage) · [Incident coverage](https://docs.tomtom.com/traffic-api/documentation/tomtom-orbis-maps/v2/product-information/market-coverage)

The isolated local D1 diagnostic reported 5 rows read, 7 rows written and 0 ms duration for each initial atomic reservation statement (additional usage and authorization queries are separate). The query-plan test verifies indexed budget and dispatch lookups. A nearby route request makes at most one Vistink HTTP request and six Routing HTTP requests; a nearby incident request makes at most one Vistink HTTP request and one Incident Details HTTP request. These are application HTTP request bounds. Production Worker CPU time and billed subrequests have not been measured.

A representative 30 km Tokyo-area Incident Details diagnostic returned an HTTP 200 response of 686,673 bytes. Incident responses are bounded at 4 MiB and at most 4,096 events are parsed; at most 20 matching items are sent to the device. Routing responses retain their 256 KiB bound. Provider diagnostics log only the API, outcome and failure category.

### Allowances

Public pricing checked December 18, 2026 lists 20,000 monthly Routing requests and 2,500 monthly Incident Details requests. On a Freemium plan each API stops at its allowance. Review other account usage and keep the locally configured limit lower. There is no assumed daily allowance or automatic paid upgrade. [Pricing](https://docs.tomtom.com/pricing) · [Plans and top-ups](https://docs.tomtom.com/platform/documentation/my-tomtom/plans-balance-and-top-ups) · [QPS](https://docs.tomtom.com/platform/documentation/api-best-practices/qps-limits)

| 31 days, screen continuously open | Planned requests |
| --- | ---: |
| 5 routes × 15 minutes | 14,880 |
| 6 routes × 15 minutes | 17,856 |
| 1 incident area × 30 minutes | 1,488 |
| 1 incident area × 15 minutes | 2,976 |

Actual allowance renewal time was not specified in the checked public plan description, so both UTC-month usage and a conservative 31-day rolling window are enforced; the entire oldest boundary day is included. An accepted reservation consumes one request even if sending is interrupted or the provider returns an error. Per-target interval checks prevent calls on adjacent slot boundaries; an API-wide dispatch limit and provider cooldown protect concurrent isolates. Threshold logs contain only the API name and usage metadata at 70/85/95 percent. Admin status reports both UTC-month and rolling counts. Metadata is pruned in bounded batches; no traffic payload is stored.

A 15-minute incident interval can exhaust the 2,200-request local limit before month end. It requires explicit authorization and is never the live default. Live verification should start with a small authorized test using verified coordinates and documented contract permission. Confirm market coverage, returned motorway geometry and incident categories, cache directives, and actual account usage before increasing frequency.
