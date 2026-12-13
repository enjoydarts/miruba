# Miruba

Miruba turns an M5Stack Tab5 into a desk display for Japanese and US markets and local weather. A Cloudflare Worker serves compact market snapshots and runs scheduled market-data collection. Cloudflare D1 stores device registrations, collection state, and the prepared board. The device displays prices, observation times, and daily charts. Its touch interface supports automatic market selection, manual selection, pinning, and a per-device ticker watchlist. The weather view combines point forecasts from Open-Meteo with forecasts from the Japan Meteorological Agency.

![Miruba display design with synthetic data](docs/display.svg)

## Local replay

Replay is the default development mode. It uses six synthetic scenarios, needs no provider credentials, and does not make upstream market-data requests. See [the quick start](START_HERE.md) for setup and commands. The default Tokyo scene displays a synthetic Nikkei 225 of **52,364.00 (+0.30%)**.

## Architecture

- One TypeScript Worker handles HTTP requests and scheduled collection.
- Cron Triggers wake the Worker; D1 persists schedule, budget reservations, authentication state, and board generations.
- The Worker reads market data directly from EODHD and J-Quants in live mode.
- The Tab5 API remains version 1. Board and favorite quote polling read stored data. A live ticker search can query the provider catalog.

Each environment uses a Miruba-specific Worker, D1 database, secrets, and hostname. No VM or always-on process is needed. Live mode requires provider credentials and explicit configuration; local replay is the default.

## Documentation

- [Quick start](START_HERE.md)
- [Operations, local admin, and eventual Cloudflare setup](docs/operations.md)
- [Tab5 firmware, setup, and recovery](docs/firmware.md)
- [Board protocol and validation](docs/protocol.md) and [OpenAPI contract](contracts/openapi.json)
- [Development and verification](CONTRIBUTING.md)

The software is distributed under the [MIT License](LICENSE). Live data access and redistribution depend on the terms of the selected data providers. Bundled quotes are synthetic.
