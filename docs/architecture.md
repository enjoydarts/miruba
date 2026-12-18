# Architecture

Miruba has two entry points. The Tab5 firmware renders the desk display and handles local input. A Cloudflare Worker handles both device HTTP requests and scheduled market collection.

```mermaid
flowchart LR
    Tab5[Tab5 firmware] <-->|HTTPS API v1| API[Worker fetch handler]
    Cron[Cron Trigger] --> Jobs[Worker scheduled handler]
    Jobs <--> Markets[EODHD and J-Quants]
    Jobs --> D1[(D1)]
    API <--> D1
    API --> Weather[Vistink and weather providers]
    API <--> Cache[Workers Cache API]
```

## Market collection and display

1. The live Cron Trigger invokes the Worker every minute in UTC. The scheduler uses trading calendars, the collection mode, retry state, and provider budgets to decide which work is due. The tick frequency is independent of the upstream quote delay. [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
2. D1 records collection attempts and budget reservations before an upstream request. Ingestion normalizes successful observations into quotes and daily closes and prepares a board generation. D1 also stores device registrations, per-device favorites, and request limits. [Worker entry point](../server/src/index.ts) · [Scheduler](../server/src/scheduler.ts) · [D1 migrations](../server/migrations/) · [D1 binding](https://developers.cloudflare.com/d1/worker-api/)
3. The Tab5 polls the authenticated API for one compact board snapshot. Favorite summaries and details also use stored market data. Live catalog searches can call an upstream provider. Price integers, observation times, and data quality indicators are defined by the versioned protocol. [Device protocol](protocol.md) · [OpenAPI](../contracts/openapi.json)

## Weather

In live mode, the Worker maps a recent Vistink position to point forecasts from Open-Meteo. For Japanese locations it uses HeartRails Geo API for Japanese locality names and selects a JMA forecast area. JMA regional forecast text, the overview, and the surface chart have separate presentation paths. The chart endpoint returns the original PNG with its observation timestamp, and the Tab5 scales it for the screen.

The Worker uses the Workers Cache API for selected weather results. Its cache is local to the Cloudflare data center handling the request. Weather is enabled for one configured device, which authenticates before the Worker looks up live weather data. [Weather implementation](../server/src/weather.ts) · [JMA chart implementation](../server/src/jma-weather.ts) · [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) · [Operator setup and data credits](operations.md#live-weather-configuration)

## Firmware

The M5Stack Tab5 application is C++ on the Arduino ESP32 core. It keeps network work off the touch and display loop, validates responses before replacing displayed snapshots, and uses shared layout and decoding code with host-side checks. Its standard and A164 builds use the same device protocol. [Application](../firmware/MirubaTab5/src/App.hpp) · [Shared firmware logic](../firmware/shared/) · [Build and provisioning guide](firmware.md)

## Environments and source layout

- **Replay** uses synthetic scenarios and a local D1 database. It runs without provider credentials or a remote Cron Trigger. [Quick start](../START_HERE.md)
- **Live** uses separate credentials and a dedicated D1 database. The checked-in Cloudflare configuration declares its Worker, binding, optional hostname, and live Cron Trigger. [Cloudflare configuration](../server/cloudflare.config.ts) · [Live setup](operations.md#live-configuration)
- **Verification** runs schema, host, Worker, and integration checks with synthetic data. Firmware builds use the pinned toolchain, and `make release` packages the binaries and checksums for the checked-out commit. [Contributing](../CONTRIBUTING.md) · [Build dependencies](dependencies.md)

## Traffic

Traffic is separate from the scheduled market collector. The authenticated Worker route handles an authorized device's on-demand requests for a configured directional route or incident area. The synthetic traffic scenes are independent of the six board replay scenes. Live requests pass the device, license, profile verification, attribution, request interval, display lifetime and quota gates before any provider request.

The routing adapter uses Orbis Routing v3, with verified directional corridor geometry and motorway coverage as conservative route-match evidence. The incident adapter uses Orbis Traffic Incident Details v2 in a bounded Japanese area. The default nearby profile reads the latest saved Vistink observation, ranks verified registered corridors by distance and derives a coarse incident box. The current location stays in request memory and is neither stored nor included in the device wire contract. The Worker normalizes bounded responses in memory and immediately returns the compact snapshot. Neither provider payloads nor normalized traffic values are persisted. D1 stores only dispatch IDs/times, separate per-API daily and UTC-month reservation counts, and provider cooldown state. The reservation insert and accounting trigger form one transaction, with a conservative 31-day window covering the unknown provider renewal boundary. No traffic Cron, shared cache or background collection is used.

The Tab5 requests one nearby incident dashboard snapshot on its visible traffic screen using the network task. The nearby highway cards group all matched road reports, and every matched incident is included in the same response with its road memberships. The full snapshot is bounded to 4 MiB and decoded into PSRAM-backed containers. The device keeps only a bounded volatile snapshot and changes tabs locally without an extra provider call. An operator-authorized snapshot can remain visible with its original acquisition time until a successful replacement. Both editions use the same decoder and server contract. Authorization and response generation prevent obsolete responses from changing the display.
