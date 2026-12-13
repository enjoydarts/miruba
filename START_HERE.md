# Miruba quick start

This repository is the source for the Miruba Tab5 firmware and a Cloudflare Worker + D1 market-data service. Start with local replay; it requires no Cloudflare account, market-data key, or network access to upstream providers.

## Requirements

- Node.js 24 or later
- npm
- Python 3 for repository checks

## Start the local replay Worker

From the repository root:

```sh
cd server
npm ci
npx cf d1 migrations apply 00000000-0000-4000-8000-000000000001 --local --mode replay --dir migrations
npm run types
npm run typecheck
npm test
npm run admin -- check-config
npm run admin -- devices add --label desk
npm run dev
```

The local Worker uses the `replay` configuration and local D1. Open `/healthz` and `/readyz` on the local URL printed by the CLI. These endpoints can be checked in a browser without a Tab5. The device-add command prints a one-time bearer token. Keep it private and copy it directly into the local API client. Authenticated board requests use the `/v1/board` endpoint described in the [API protocol](docs/protocol.md).

Set `MARKET_REPLAY` when starting the Worker to choose a scene. For example, `MARKET_REPLAY=lunch npm run dev` displays the synthetic midday break. The six scenes are `morning`, `tokyo`, `lunch`, `partial`, `us`, and `weekend`. The default `tokyo` scene shows a synthetic Nikkei 225 at 52,364.00, up 0.30%.

## Check the implementation

From `server/`:

```sh
npm run typecheck
npm test
npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full local workflow, test coverage, and firmware checks. The device firmware continues to use the existing version 1 API contract.

## Next

See the [firmware guide](docs/firmware.md) to build and provision a Tab5. The device needs a reachable HTTPS origin, so plan its TLS and network setup separately from the browser-based local checks. Read [operations](docs/operations.md) before configuring live data or preparing Cloudflare resources. Live mode uses distinct resources and secrets.
