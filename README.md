# Miruba

Miruba turns an M5Stack Tab5 into a touch-operated desk display for Japanese and US markets and local weather. The repository contains the Tab5 firmware, a Cloudflare Workers backend, and a credential-free local replay environment.

## What it displays

- **Markets** with major indices, USD/JPY, previous-close changes, observation times, and 5-, 20-, or 60-session daily chart views. Switch manually, follow the active market, or pin a symbol.
- **Favorites** with ticker or Tokyo security code search, a per-device watchlist, and the same comparison and detail views used for the built-in indices.
- **Weather** with current conditions, hourly and five-day forecasts, JMA regional reports, and a zoomable JMA surface chart. The location can come from a configured Vistink installation.
- **Device controls** with touchscreen Wi-Fi setup, a JST clock synchronized over NTP, and a battery charging indicator. The firmware also builds for the optional A164 keyboard.

| Market board | Current weather |
| --- | --- |
| ![Miruba market board with synthetic quotes](docs/screenshots/market-board.png) | ![Miruba current weather and hourly preview with sample data](docs/screenshots/weather-current.png) |

The images show the Japanese firmware interface with synthetic values. Live market observations are delayed quotes or daily closes where available. Update times depend on the selected provider plans and collection schedule.

## Get started

Start with local replay on a computer. It runs six synthetic scenarios without a Cloudflare account, Tab5, or provider credentials. Use the quick start to check the Worker, then follow the firmware guide to build and provision a device. Live mode requires a separate deployment and provider configuration. [Quick start](START_HERE.md) · [Firmware guide](docs/firmware.md) · [Operations guide](docs/operations.md)

## Architecture

One TypeScript Worker handles HTTP and scheduled work. Cron evaluates whether a market job is due, and D1 stores provider budget reservations, market observations, board generations, device registrations, and favorites. The Tab5 polls compact responses over HTTPS. Weather requests have a separate path and reuse cached upstream results when available. [Architecture and data flows](docs/architecture.md)

## Documentation

- [Quick start](START_HERE.md)
- [Operations, local administration, and live Cloudflare setup](docs/operations.md)
- [Tab5 firmware, setup, and recovery](docs/firmware.md)
- [Board protocol and validation](docs/protocol.md) and [OpenAPI contract](contracts/openapi.json)
- [Development and verification](CONTRIBUTING.md)
- [Build dependencies](docs/dependencies.md)

## Contribute

Use synthetic data when reporting an issue or submitting a pull request. [Contribution guide](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security policy](SECURITY.md)

## License and data

Miruba's own source and documentation are distributed under the MIT License. Third-party software and live data retain their respective terms. Bundled quotes are synthetic. [MIT License](LICENSE) · [Build dependencies](docs/dependencies.md) · [Weather data credits](docs/operations.md#weather-data-credits)
