# Datadog observability provider

Selected with `./install.sh --skills-dir <path> --provider datadog`.

This package advertises the strictly read-only `observability.signals`
capability using the declarative `provider.json` v2 contract. It can be paired
with any forge and work-item provider:

```bash
./install.sh --skills-dir /path/to/skills --provider github --provider datadog
```

Setup installs `datadog-signals` into `${DELIVERY_BIN_DIR:-$HOME/.local/bin}`.
Add that directory to `PATH`.

## Protocol

`datadog-signals` takes `issue`, `baseline`, or `compare` and a version-1 JSON
envelope on stdin. It uses HTTP `GET` for error-tracking issue lookups and
read-only `POST /api/v2/query/timeseries` for metric queries, with zero
third-party dependencies.

- `issue`: fetches an Error Tracking issue and scrubs bearer tokens, API keys,
  and secrets from error messages and stack frames before emitting JSON.
- `baseline`: queries pre-deploy error rate, error count, and p95 latency via
  Datadog Metrics Query v2.
- `compare`: compares a post-deploy window against a recorded baseline. Returns
  `inconclusive` (never `ok`) when zero metric points are returned or the
  Datadog endpoint is unreachable.
- Mutating operations (`resolve`, `mute`, `delete`, `downtime`, `update`) are
  refused immediately with a non-zero exit code and zero HTTP calls.

## Configuration

Credentials (machine-wide, both required, never printed):

- `DD_API_KEY` (or `DD_API_KEY_FILE`)
- `DD_APP_KEY` (or `DD_APP_KEY_FILE`)

Non-secret settings (passed via `.delivery/observability.json`, input
`settings`, or environment fallback `DD_SITE` / `DD_SERVICE` / `DD_ENV`):

- Required: `site` (e.g. `datadoghq.com`, `datadoghq.eu`), `service`
- Optional: `env`, `metricPrefix` (defaults to `trace.http.request`)
