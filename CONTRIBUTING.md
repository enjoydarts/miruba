# Contributing to Miruba

Use a local replay scene or a synthetic upstream when developing. A useful bug report includes the relevant commit, reproduction steps, expected behavior, and observed output. For hardware reports, include the Tab5 revision, firmware variant, and board core version. Redact provisioning lines, device tokens, provider credentials, Wi-Fi settings, and device dumps.

## Local checks

Requirements include Node.js 24 or later, Python 3.11 or later, a C++17 compiler, and Arduino CLI for firmware targets.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-dev.txt
npm --prefix server ci
make check-kit
make test integration
python tools/arduino.py setup --locked --keyboard
make verify
make release
```

`check-kit` tests the schemas, replay assets, calendar reference and shared C++ logic. `test` adds TypeScript type checking and Workers Vitest. `integration` runs the local Worker over loopback HTTP with an isolated D1 database. `verify` also tests the configuration store and compiles the probe and product firmware, each with and without the optional A164 keyboard. `release` checks application partition capacity and assembles metadata and checksums under `dist/`.

The Workers compatibility date is `2026-12-08`. After changing bindings or the compatibility date, run `npm --prefix server run types` to regenerate the local binding declarations under `server/.cloudflare/types/`, then run `npm --prefix server run typecheck`.

Use `make legacy-compare` with Go 1.24 or later to compare the retained reference server.

CI runs on synthetic data and builds firmware for the Tab5 P4. Submit contract changes with producer, consumer, and fixture updates. Add a new API version for breaking wire changes.

See [build dependencies](docs/dependencies.md) for upstream projects and license information.
