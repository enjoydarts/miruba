# Contributing to Miruba

Use a local replay scene or a synthetic upstream when developing. A useful bug report includes the relevant commit, reproduction steps, expected behavior, and observed output. For hardware reports, include the Tab5 revision, firmware variant, and board core version. Redact provisioning lines, device tokens, provider credentials, Wi-Fi settings, and device dumps.

## Local checks

Requirements include Go 1.24 or later, Python 3.11 or later, a C++17 compiler, and Arduino CLI for firmware targets.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-dev.txt
make check-kit
make test integration
python tools/arduino.py setup --locked --keyboard
make verify
make release
```

`check-kit` tests the schemas, replay assets, calendar reference and shared C++ logic. `test` adds Go race testing and vet. `integration` runs the actual Go HTTP server with isolated replay and paused live databases. `verify` also tests the configuration store and compiles the probe and product firmware, each with and without the optional A164 keyboard. `release` checks application partition capacity and assembles metadata and checksums under `dist/`.

CI runs on synthetic data and builds firmware for the Tab5 P4. Submit contract changes with producer, consumer, and fixture updates. Add a new API version for breaking wire changes.

See [build dependencies](docs/dependencies.md) for upstream projects and license information.
