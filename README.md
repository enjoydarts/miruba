# Miruba

Miruba turns an M5Stack Tab5 into a desk display for Japanese and US markets. A self-hosted Go service serves compact market snapshots, and the device displays prices, observation times, and daily charts. The touch interface supports automatic market selection, manual selection, and pinning.

![Miruba display design with synthetic data](docs/display.svg)

## Run the replay server

Replay mode uses six synthetic scenarios and needs no market data account. The default Tokyo scene displays a synthetic Nikkei 225 of **52,364.00 (+0.30%)**.

You need Go 1.24 or later. Run the following commands from the repository root.

```sh
make server
build/marketd check-config
build/marketd migrate
build/marketd device add --label desk
build/marketd serve
```

Store the device token printed by `device add` securely. In another terminal, run the following in Bash. The token is read silently and passed to curl through standard input.

```bash
read -r -s -p 'Device token: ' TOKEN
printf '\n'
printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
  curl --fail --silent --show-error --config - http://127.0.0.1:8080/v1/board
unset TOKEN
```

Set `MARKET_REPLAY` to `morning`, `tokyo`, `lunch`, `partial`, `us`, or `weekend` before starting the server. The loopback HTTP endpoint is for host development. The Tab5 uses HTTPS.

## Documentation

- [Tab5 firmware, setup, and recovery](docs/firmware.md)
- [Service configuration, deployment, and SQLite recovery](docs/operations.md)
- [Board protocol and validation](docs/protocol.md) and [OpenAPI contract](contracts/openapi.json)
- [Development and verification](CONTRIBUTING.md)

The software is distributed under the [MIT License](LICENSE). Live data access and redistribution depend on the terms of the selected data providers. The bundled quotes are synthetic.
