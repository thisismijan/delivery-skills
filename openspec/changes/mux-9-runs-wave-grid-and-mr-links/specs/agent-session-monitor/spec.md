# Spec Delta

## Purpose

Upgrade the `Runs & Inbox` run cards in the Agent Session Monitor to organize parallel wave tickets in a deduplicated responsive multi-column CSS grid and render merge request references on tickets and inbox items as validated `https://` GitLab or GitHub links with safe plain-text fallback.

## ADDED Requirements

### Requirement: Runs and Inbox parallel wave grid without duplicate ticket lists
When rendering a delivery run in the `Runs & Inbox` tab (`factory/scripts/monitor-ui.ts`), `renderRunCard` SHALL group tickets by wave (using `run.waves` when present and placing any ungrouped tickets in a fallback group so no ticket is dropped), render each wave with a heading and a responsive multi-column CSS grid (`.wave-ticket-grid`), and SHALL NOT duplicate tickets in a second flat vertical ticket list. Each ticket card SHALL retain `key`, `title`, `stage`, `status`, `mr`, `blockedBy`, and the `Inspect verdict / diff` button when verdict or diff data exists, while preserving the dependency DAG SVG, budget gauge, and CAS inbox forms.

#### Scenario: Multi-wave run renders parallel tickets in a responsive grid without duplication
- **GIVEN** a delivery run with multiple waves where at least one wave contains multiple parallel tickets and another wave contains dependent tickets
- **WHEN** `monitor-ui.ts` renders the run card in `Runs & Inbox`
- **THEN** each wave renders a dedicated wave section with its wave heading and a `.wave-ticket-grid` containing its `.wave-ticket-card` items, every ticket appears exactly once across the wave grid with its metadata (`key`, `title`, `stage`, `status`, `mr`, `blockedBy`, and `Inspect verdict / diff` button when applicable), no redundant flat `.ticket-list` is rendered, and the dependency DAG SVG remains intact

#### Scenario: Ungrouped tickets remain visible in a fallback wave group
- **GIVEN** a delivery run where `run.waves` omits one or more tickets present in `run.tickets` (or `run.waves` is empty)
- **WHEN** `monitor-ui.ts` renders the run card
- **THEN** every ticket from `run.tickets` is rendered once inside a wave section grid and no ticket is dropped

### Requirement: Validated HTTPS GitLab and GitHub clickable MR links with plain-text fallback
`factory/scripts/monitor-runs.ts` SHALL expose the optional `Target repo:` ledger header as `targetRepo: string | null` on `MonitorRun` without altering DAG calculation, run discovery, or CAS approval behavior. In `factory/scripts/monitor-ui.ts`, `renderRunCard` SHALL resolve `ticket.mr` and `inboxItem.mr` through a strict `https://` GitLab/GitHub URL validator (`resolveMrHttpsUrl`) and render `<a href="..." target="_blank" rel="noopener noreferrer">` with `textContent` ONLY when the resolved URL is a validated `https://` GitLab (`/-/merge_requests/<id>`) or GitHub (`/pull/<id>`) URL without embedded credentials, query strings, hashes, or path traversal. For local paths, non-HTTPS schemes (`http:`, `ssh:`, `javascript:`, `data:`), `git@` remotes, credentials-in-URL, unknown hosts, or malformed MR references, it SHALL render a plain non-link `<span>` with `textContent` and zero `href`, using strictly `textContent`-based DOM construction with zero HTML-injecting APIs.

#### Scenario: Valid HTTPS GitLab and GitHub target repos produce safe external MR/PR links
- **GIVEN** delivery runs with valid `https://` GitLab (`https://gitlab.com/...` or `https://gitlab.*`) or GitHub (`https://github.com/...` or `https://github.*`) `targetRepo` URLs and tickets plus inbox items carrying MR/PR references (`!123`, `#45`, `PR #45`, bare digits, or direct validated `https://` MR/PR URLs)
- **WHEN** `renderRunCard` renders the run card
- **THEN** each valid ticket MR and inbox item MR renders as an `<a>` element with the resolved `https://` GitLab (`/-/merge_requests/<id>`) or GitHub (`/pull/<id>`) `href`, `target="_blank"`, `rel="noopener noreferrer"`, and plain `textContent`

#### Scenario: Local paths, non-HTTPS URLs, credentials, unknown hosts, and malformed MR refs fall back to plain text
- **GIVEN** tickets or inbox items whose `targetRepo` or MR reference is a local filesystem path (`/Users/...`), `http://` URL, `ssh://` URL, `git@` remote, `javascript:` or `data:` URI, URL containing embedded credentials or query/hash fragments, unknown host, or malformed MR number (`!0`, `!12abc`, `not-an-mr`)
- **WHEN** `renderRunCard` renders the run card
- **THEN** every such MR reference renders as a plain non-link `<span>` with `textContent`, zero `href` attribute is emitted, and the rendered dashboard script contains no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`
