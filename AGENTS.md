# Miruba development

The server entry point is `server/src/index.ts`. Use the project-pinned `cf` CLI with `server/cloudflare.config.ts`. Keep replay, production, and test databases separate. Routine tests use simulation and synthetic providers. Keep credentials outside Git and preserve the public API v1 and Tab5 firmware contract.

Discover Cloudflare commands with `cf cli search`, verify parameters with `cf schema` or command help, and consult official guidance with `cf docs search`. Run a dry run before a resource mutation where supported. Obtain explicit approval for production deployments, resource deletion, and production DNS changes.

The SQL under `server/migrations/` defines the current D1 schema. Preserve applied migrations and add subsequent migrations in order. `make legacy-compare` uses the retained Go and SQLite reference.

Run `make test integration` for server changes. `make verify` includes the firmware builds. See [CONTRIBUTING.md](CONTRIBUTING.md) for prerequisites.
