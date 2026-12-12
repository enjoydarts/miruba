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

The local Worker uses the `replay` configuration and local D1. The device-add command prints a one-time Bearer token; copy it directly into the local device or test process and keep it private. Use one of the six bundled scenes (`morning`, `tokyo`, `lunch`, `partial`, `us`, `weekend`) through the development configuration. The synthetic Tokyo scene shows Nikkei 225 at 52,364.00, up 0.30%.

## Check the implementation

From `server/`:

```sh
npm run typecheck
npm test
npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full local workflow, test coverage, and firmware checks. The device firmware continues to use the existing version 1 API contract.

## Next

Read [operations](docs/operations.md) before configuring live data or preparing Cloudflare resources. Live mode uses distinct resources and secrets. Production deployment, account changes, DNS changes, and billing changes are outside this local development procedure.
