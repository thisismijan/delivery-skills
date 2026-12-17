# Design: Delivery Mission Control UI, human-in-the-loop inbox, and cross-run Improvement Digest

## Architecture

1. **Run & inbox read model (`factory/scripts/monitor-runs.ts`, new):**
   - Reads `<stateRoot>/runs/*.md`, matching `.run-contract.json`, `.spend.json`, and open `.review/<change>/` artifacts strictly read-only.
   - Extracts per-run: `runId`, `generation`, `level`, `continuousDelivery`, ticket nodes (`key`, `title`, `stage`, `mr`, `blockedBy[]`, `status`), computed `spend` vs. `ceiling` gauge, and actionable `inboxItems[]` (pending red-zone stops, open `needs-validation` items with id/fact/owner check, and `[paused: budget]` stops).
   - Reads `.review/<change>/holdout-verdict.json` and bounded `.review/<change>/diff.patch` excerpts (capped + scrubbed through `output-scrub.ts`) for the read-only inspector drawer.
2. **Cross-run Improvement Digest (`factory/scripts/improvement-digest.ts`, new):**
   - CLI: `bun "$FACTORY_ROOT/scripts/improvement-digest.ts" <repoRoot> [--limit <n>] [--json]` and wired to `GET /api/digest`.
   - Composes existing read-only helpers: `papercut.ts` grouping, `cost-review.ts` cross-run trends, and `sessions.ts` stage evaluation.
   - Outputs top recurring friction clusters (`scriptOrSkill`, count, affected runs, sample expected/actual), stage repair rates, token/cost trend deltas, and exact operator commands (`/delivery improve ...`) without mutating any file or fabricating token figures.
3. **Hardened Human-in-the-Loop Inbox (`factory/scripts/monitor-server.ts`):**
   - Generates a cryptographically random 32-byte per-boot CSRF token (`crypto.randomBytes(32).toString("hex")`) embedded into the loopback HTML page and required in `X-Delivery-CSRF` on every `POST` route (`/api/kill`, `/api/kill-all`, and new `/api/runs/:runId/approve`).
   - Enforces `Host` === `127.0.0.1[:port]` AND `Origin` === `http://127.0.0.1[:port]` on every `POST`.
   - `POST /api/runs/:runId/approve` accepts `{ kind: "red-zone" | "needs-validation" | "budget-raise", expectedGeneration: number, targetId: string, operatorWords: string, newCeiling?: number }`:
     - Validates `operatorWords` is non-empty human prose naming the exact required token (`red-zone <changeName>` or `acknowledged needs-validation <id>`), rejecting empty/canned strings.
     - Persists strictly via `ledger-store.ts` compare-and-swap with `expectedGeneration` (HTTP `409 Conflict` if the ledger moved underneath) or `run-spend.ts raise-ceiling` for budget raises.
     - Explicitly refuses `"merge"`, `"land"`, `"skill-install"`, or any action outside the 3 narrow inbox kinds.
4. **Upgraded compact UI (`factory/scripts/monitor-ui.ts`):**
   - Keeps zero bundler / zero external CDN dependencies (strict CSP `default-src 'self'`).
   - Adds tabbed views (`Sessions`, `Runs & Inbox`, `Digest`), lightweight inline SVG dependency DAG for run tickets, spend progress bar, safe `textContent` rendering for all untrusted diff/ledger strings, and optional Browser `Notification` opt-in when a polled run enters `[waiting: ...]` or `[paused: budget]`.

## Dependencies & Ordering

- Builds on `ROAD-1` (canonical archived `agent-session-monitor` spec) and `ROAD-7` (real `usage.read` token data makes the live budget gauge and digest accurate).

## Test Seams

1. **Run aggregator & inbox CAS seam (`monitor-runs.test.ts` + `monitor-server.test.ts`):**
   - *Catches:* Accurate DAG extraction (`blockedBy` edges), inbox detection of red-zone / `needs-validation` / budget pauses, CSRF + Origin + Host enforcement (`403` when missing/invalid), valid CAS approval writing exact `Approvals` line, `409` on stale generation, and refusal of forbidden approval kinds (`merge`, `skill-install`).
2. **Improvement Digest seam (`improvement-digest.test.ts`):**
   - *Catches:* Grouping papercuts across multiple runs, summarizing cost/repair trends without fabricating tokens, read-only guarantee (zero file mutations), and empty-history graceful handling.

## Rejected Alternatives

- **Pre-filling a one-click "Approve" button with auto-generated confirmation words:** Rejected because `SDLC-CONSTITUTION.md` requires red-zone and `needs-validation` approvals in the operator's own words; requiring the operator to type their confirmation keeps human accountability genuine.
- **Requiring React/Vite build steps for Mission Control UI:** Rejected to preserve `install.sh`'s zero-build, offline, single-file `monitor-ui.ts` architecture and strict CSP.
