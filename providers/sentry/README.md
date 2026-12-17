# Sentry observability provider

Selected with `./install.sh --skills-dir <path> --provider sentry`.

This package advertises the strictly read-only `observability.signals`
capability using the declarative `provider.json` v2 contract. It can be paired
with any forge and work-item provider:

```bash
./install.sh --skills-dir /path/to/skills --provider github --provider sentry
```

Setup installs `sentry-signals` into `${DELIVERY_BIN_DIR:-$HOME/.local/bin}`.
Add that directory to `PATH`.

## Protocol

`sentry-signals` takes `issue`, `baseline`, or `compare` and a version-1 JSON
envelope on stdin. It uses HTTP `GET` requests only against Sentry's REST API
with zero third-party dependencies.

- `issue`: fetches issue metadata and the latest event stack trace and
  breadcrumbs, redacting bearer tokens, credentials, and secret patterns before
  emitting JSON.
- `baseline`: queries session error rate, error count, and p95 duration over a
  requested pre-deploy window.
- `compare`: compares a post-deploy window against a recorded baseline. Returns
  `inconclusive` (never `ok`) when zero metric points are returned or the
  Sentry endpoint is unreachable.
- Mutating operations (`resolve`, `mute`, `delete`, `ignore`, `update`) are
  refused immediately with a non-zero exit code and zero HTTP calls.

## Configuration

Credentials (machine-wide, never printed):

- `SENTRY_AUTH_TOKEN`, or
- `SENTRY_TOKEN_FILE` pointing to a file containing the auth token, or
- `~/sentry-token` (`chmod 600`)

Non-secret settings (passed via `.delivery/observability.json`, input
`settings`, or environment fallback `SENTRY_ORG` / `SENTRY_PROJECT` /
`SENTRY_URL` / `SENTRY_ENVIRONMENT`):

- Required: `org`, `project`
- Optional: `baseUrl` (defaults to `https://sentry.io`), `environment`
