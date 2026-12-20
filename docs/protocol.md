# Board protocol

## Device favorites

The favorites routes use the same device bearer token and rolling request limit as `/v1/board`. The authenticated device owns its list.

| Method and path | Operation |
| --- | --- |
| `GET /v1/tickers?q=AAPL` | Search the ticker catalog. Returns `{"items":[{"ticker":"AAPL.US","name":"Apple Inc."}]}` for a matching listing. |
| `GET /v1/favorites` | Read the saved list in the same `items` format. |
| `GET /v1/favorites/summary` | Read price, previous-close change, and observation time for every saved ticker in one response. |
| `PUT /v1/favorites/AAPL.US` | Save a ticker returned by search. Returns the updated list. Repeating a successful add has the same effect as adding once. |
| `GET /v1/favorites/AAPL.US` | Read `{ticker,name,quote}`. |
| `DELETE /v1/favorites/AAPL.US` | Remove a ticker and return the updated list. |

Send mutation requests without a body. The favorite `quote` uses the same price scaling, timestamps, daily series and freshness fields as a board quote. The `quote.id` matches the returned ticker. Miruba represents a Tokyo security code such as `7203` as `7203.TSE`. A newly saved ticker can return `kind: "missing"` while collection is pending. A ticker outside the requesting device's list returns 404 on a quote read.

The summary returns `{items:[{ticker,name,price_e4,change_bp,kind,quality,day,as_of}]}` in saved-list order, with up to 32 items. It uses the same close selection and quote timestamps as the individual quote endpoint. The Worker reads stored quotes to serve both endpoints.

## Weather

`GET /v1/weather` uses the same device authentication, request limits, and HTTP framing as the market board. Send an empty GET with no query parameters. The response contains Open-Meteo current conditions, up to eight hourly forecasts and five daily forecasts, and a textual Japan Meteorological Agency forecast when a matching area is available. Hourly times are local to the forecast location. The location observation and JMA issue timestamps include a UTC offset.

The status is `ok` when both weather sources are available, `partial` when one is available, or `unavailable` when neither is available. Missing sections are null or empty arrays. A live installation supplies a location to one configured device. Responses include the time of the location observation and may include a Japanese prefecture and municipality resolved by HeartRails Geo API. Replay supplies synthetic data.

`GET /v1/weather/detailed` adds a `metrics` object to the weather response. Its current fields include apparent temperature in Celsius, mean sea-level pressure in hPa, wind direction in degrees, wind and gust speeds in tenths of a meter per second, and precipitation in tenths of a millimeter over the provider's current time interval. Its hourly fields include humidity and wind speed. Its daily fields include maximum wind speed. Match detail rows by their local time or date. An unavailable metric has a null value. [Open-Meteo variable definitions](https://open-meteo.com/en/docs)

The JMA routes use the same device authentication and live weather access setting. Send an empty GET without query parameters.

| Route | Successful response |
| --- | --- |
| `GET /v1/weather/jma` | `{version:1,overview:{area,issued_at,text}}`. The overview can be null if no report is available for the location. |
| `GET /v1/weather/jma/chart` | The latest observed surface chart as `image/png`, at most 256 KiB, with explicit `Content-Length` and an `X-JMA-Observed-At` UTC timestamp. Returns 503 when the chart is unavailable. |

The overview text preserves line breaks. Both timestamps use ISO 8601 UTC. Replay provides a synthetic overview and chart.

## Built-in market board

Devices retrieve `GET /v1/board` with `Authorization: Bearer <token>`. The token encodes 32 random bytes using unpadded Base64URL. An optional `X-Tab5-Firmware` header contains 1–40 ASCII letters, digits, or characters from `._+-`. The endpoint accepts a GET with an empty body and no query string. A successful response is compact UTF-8 JSON with an explicit `Content-Length`, a 32,768-byte limit, and `Cache-Control: private, no-store, no-transform`. Send `Accept-Encoding: identity`. The [OpenAPI schema](../contracts/openapi.json) specifies wire types.

Board data comes as a single snapshot. Symbols use the order in [the symbol configuration](../config/symbols.json). The standard board has seven symbols and the extended board has ten. `focus` refers to a symbol in the response. Market dates belong to their exchange time zones. A known transition occurs after the board's generation time. An unknown transition has a null time.

Prices are scaled decimal integers in ten-thousandths. Changes are in basis points, rounded half away from zero. A delayed quote has an observation instant, ingestion instant, and exchange date, with observation at or before ingestion. A daily close has a trading date and ingestion instant, with a null observation instant. Its last series point has the same date and close value. A missing quote retains its symbol and carries null values and an empty series. Series contain up to 60 unique dates in ascending order.

Replay uses synthetic values and fixed scenario times. Live values identify their upstream source, timing, and freshness. A receiver keeps the last complete valid snapshot when a later response is malformed. Authentication failure requires replacing or reinstating the configured credentials and hides old prices.

| Status | Meaning |
| --- | --- |
| 200 | Snapshot, including any missing symbols |
| 400 | Invalid request |
| 401 | Invalid or revoked credentials |
| 404 | Unknown path |
| 405 | Unsupported method |
| 429 | Rate limit, with an integer `Retry-After` |
| 500 | Internal error |
| 503 | Service unavailable |

The unauthenticated `/healthz` and `/readyz` routes return generic health or readiness status. The Worker serves the board from a cached D1 generation and recalculates the clock, session, and freshness for each response.

## Traffic v1

The authenticated GET endpoints `/v1/traffic`, `/v1/traffic/incidents`, `/v1/traffic/nearby`, `/v1/traffic/nearby/full` and `/v1/traffic/profiles` use the existing device request limits and bounded JSON transport. `/v1/traffic` and `/v1/traffic/incidents` accept an optional single `profile` query parameter, a configured ASCII ID of up to 32 characters. The nearby endpoints and profile list accept no query parameters. Unknown profiles are 404, invalid queries are 400, and a live device outside the traffic allowlist is 403. Authorized devices share the configured provider intervals and allowances. The device never supplies coordinates, endpoints or a provider key.

The profile list includes the server default and the allowed profile IDs and display names. The virtual `nearby` profile ranks verified routes around Vistink’s latest location and constructs a bounded incident area. The device receives no current coordinates. Route and incident snapshots identify the selected profile, whether the response is live or replay, and an overall status. An empty successful incident list with zero counts has a different meaning from an unavailable or disabled snapshot with null counts. Route values are nullable and use seconds, metres and kilometres per hour. Numeric zero is a valid value. A route that cannot be matched to the verified directed motorway corridor carries null metrics. The incident length is the reported event length, including possible portions outside the monitoring box. A closed-road event has an unknown delay even if the provider returns zero. Incident counts refer to the monitored area and configured road numbers. The legacy incident endpoint returns the first 20 sorted items; `truncated` reports omitted matches.

`fetched_at` is the acquisition time in UTC, not an observation time. `display_until` is the earliest approved expiry among displayed values, and `next_fetch_at` is the next permitted request time. Both are UTC seconds-resolution ISO 8601 timestamps or null. The device converts them to JST for display and removes expired content from RAM, even if disconnected. A 429 response has the existing error shape and a `Retry-After` in seconds; the device may retain only previously received, still-valid data. Disabled and unavailable data without a display deadline is not reusable. `attribution` is an operator-confirmed display credit; replay visibly identifies synthetic data.

`/v1/traffic/nearby` always reads the latest Vistink location and requests the bounded surrounding incident area without routing calls or manual corridor registration. Its `roads` rows summarize only highways that have reported matching events; an absent road row does not imply that the highway is clear. Road aggregates are calculated across the full provider response before either the road list or incident list is capped at 20. Each event is counted once per road even when TomTom associates it with multiple road numbers; `restriction_count` counts each matching roadworks, lane closure or road closure once overall. Maximum delay and affected length are individual reported maxima, never sums. Each road's `item_mask` maps bits 0–19 to the corresponding returned `items` entries, allowing the device to filter incident details by road even when an incident's primary road number differs. The nearby item list includes at least one highest-severity representative for every displayed road before filling remaining slots. A successful empty response has `status: "ok"`, zero counts, an empty `roads` list and `restriction_count: 0`. When the operator enables `TRAFFIC_KEEP_LAST_DISPLAY`, a successful live nearby response may have `display_until: null`; this tells the device to retain that last snapshot in volatile RAM until a later successful nearby response replaces it. The device retains the previous successful snapshot if a request fails, is unavailable or is rate limited. An explicit disabled response or a credential change clears it. The retained-display policy applies to both nearby endpoints.

`/v1/traffic/nearby/full` uses the same single Vistink read, TomTom request and shared authorized-area incident budget as `/nearby`; it does not make additional upstream calls. It returns every matched unique event (up to the provider's 4096 event bound) and every matching allowed road (up to 128), with `truncated: false` and `roads_truncated: false`. Each event's `road_indices` lists all memberships by index in the returned severity-sorted `roads` array. The response is capped at 4 MiB; if it cannot fit, the endpoint returns an unavailable snapshot rather than cutting off details. Use it to fetch a complete snapshot once and open local details on touch. The compact `/nearby` endpoint and its 20-row `item_mask` contract remain available.

See the schemas `TrafficSnapshot`, `TrafficIncidents`, `TrafficNearby`, `TrafficNearbyFull`, `TrafficNearbyFullItem`, `TrafficNearbyFullRoad` and `TrafficProfiles` in [OpenAPI](../contracts/openapi.json). Provider responses and geometry never cross the device wire.
