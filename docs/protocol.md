# Board protocol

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
