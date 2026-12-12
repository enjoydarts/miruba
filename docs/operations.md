# Operating Miruba

Start with `replay` and a private network. The service stores device registrations and market state in SQLite. The [environment example](../config/server.env.example) documents local defaults.

## Run with Docker Compose

From the checkout root, build and start a fresh replay instance. The example binds Caddy to loopback. The app container has a separate internal HTTP listener.

```sh
export COMPOSE_FILE=deploy/compose.yaml
export COMPOSE_PROJECT_NAME=miruba-replay
export MARKET_HOST=localhost

docker compose config --quiet
docker compose build app
docker compose run --rm app check-config
docker compose run --rm app migrate
docker compose run --rm app device add --label desk
docker compose up -d
docker compose exec app /app/marketd status --json
```

For a device, use a reachable origin with DNS and a certificate trusted by its firmware. Set `MARKET_HOST` to the provisioned hostname and `MARKET_HTTP_BIND` to the desired local interface. For local certificate testing use a test CA and a hostname matching the certificate's subject alternative name. Caddy's example forwards only `/v1/board` and removes request fields from runtime logs. [Caddy logging reference](https://caddyserver.com/docs/caddyfile/options#log)

## Device credentials

`marketd device add --label desk` writes the new ID to standard error and the token to standard output. Save the token when it is created. Provision that token only on its designated device. `marketd device list` shows existing registrations. Use `marketd device revoke --id ID` when decommissioning or replacing a device.

## Live collection

Use an isolated Compose project and database for live operation. Set `MARKET_MODE=live`, configure the provider credential files and daily budgets, and start with the `daily` schedule. Keep credentials in a private Compose override and expose them as read-only files readable by UID 10001. The file environment variables inside the container must point to the corresponding mount destinations.

```sh
marketd check-config
marketd sync --dry-run
marketd sync --due
marketd status --json
```

Check the provider's permitted symbols, observation delay, daily quota, permitted use, and redistribution terms for your account. Provision only the credentials and quotas you intend to use. Keep the exchange calendars current. Markets without calendar coverage have an unknown session.

## Backup and recovery

`marketd backup --out PATH` creates a new checked SQLite copy and reports its SHA-256 digest. Store backups privately and periodically rehearse recovery in a separate directory. With Compose, use a new path under `/backup` and preserve the digest separately.

For recovery, stop the public proxy and collection, save the current state directory including SQLite sidecars, and restore a verified backup to a fresh directory. Inspect the schema and integrity before repointing the service. Apply all revocations made after the backup. If you cannot reconstruct that history, revoke all restored registrations and issue replacement tokens. Set `MARKET_COLLECTION_PAUSED=true` on the restored live instance while checking status and reconciling actual provider usage and remaining daily budget. Verify health, authentication, and display before resuming live collection.
