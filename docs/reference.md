# Reference

## Installer

```text
./install.sh --skills-dir <path> [--adapter <name>] [--provider <name>]...
./install.sh --help
bash adapters/sync-hosts.sh [--target <adapter>:<skills-dir>]... [--provider <name>]... [--dry-run]
```

`bash adapters/sync-hosts.sh` upgrades every configured host from the same
checkout so all targets share the same constitution hash, then verifies each
target's adapter manifest, constitution digest, and mutation-guard hooks. Without
`--target` it also discovers an installed local plugin, a writable cloud agent
store, and the desktop skills directory in `DELIVERY_DESKTOP_SKILLS_DIR`, and
skips any directory that has no installed runtime manifest.

`bash adapters/claude-desktop/install.sh` installs for Claude Desktop with no
daemon restart or preload. It runs the `read-only` profile when
`CLAUDE_DESKTOP_HOOKS_FILE` does not exist and the `full-lifecycle` profile once
that local Code hook file carries a verified denial hook; see
`adapters/claude-desktop/README.md`.

`bash adapters/cursor/install-plugin.sh` runs the same install inside a local
Cursor plugin and adds the agents, with the judging ones declared read-only;
see `adapters/cursor/README.md`.

Environment:

| Variable | Role |
|----------|------|
| `DELIVERY_ADAPTERS_DIR` | Override `adapters/` |
| `DELIVERY_PROVIDERS_DIR` | Override `providers/` |
| `DELIVERY_BIN_DIR` | Where provider tools are installed (`~/.local/bin`) |
| `DELIVERY_INSTALL_SKIP_BUN` | Skip `bun install` (tests) |
| `DELIVERY_FACTORY_ROOT` | Installed `_factory` for doctor and gates |
| `DELIVERY_SKILLS_DIR` | Installed skills directory |
| `CURSOR_SKILLS_DIR` | Cursor wrapper destination |
| `CURSOR_AGENT_STORE` | Cloud store install destination, also how doctor finds the mounted store and how multi-host sync discovers it when writable and already installed |
| `CURSOR_PLUGIN_DIR` | Local Cursor plugin directory (`~/.cursor/plugins/local/delivery`), also discovered by multi-host sync when already installed |
| `DELIVERY_DESKTOP_SKILLS_DIR` | Desktop skills directory: the Claude Desktop wrapper's install destination (`~/.claude/skills`), and the directory multi-host sync updates when it already holds an installed runtime manifest |
| `CLAUDE_SKILLS_DIR` | Claude wrapper destination |
| `CLAUDE_SETTINGS_FILE` | Claude settings for the mutation hook and agent-summary preload |
| `CLAUDE_AGENTS_DIR` | Where the Claude Code adapter installs the factory agents as native subagents (`~/.claude/agents`) |
| `CLAUDE_DESKTOP_HOOKS_FILE` | Local Code hook file the Claude Desktop adapter reads, updates, and verifies (`~/.claude/settings.json`). When it does not exist the install runs the read-only profile |
| `CLAUDE_DESKTOP_AGENTS_DIR` | Where the Claude Desktop adapter installs the factory agents as native subagents when a local Code hook file exists (`~/.claude/agents`) |
| `CURSOR_HOOKS_FILE` | Cursor `hooks.json` for the mutation hook |
| `CODEX_SKILLS_DIR` | Codex wrapper destination (`~/.agents/skills`) |
| `CODEX_HOME` | Codex home directory (`~/.codex`), used as the base for default Codex hooks and agents paths |
| `CODEX_HOOKS_FILE` | Codex `hooks.json` for the `PreToolUse` mutation hook (`${CODEX_HOME:-~/.codex}/hooks.json`) |
| `CODEX_AGENTS_DIR` | Where the Codex adapter installs the factory agents as custom subagent TOML files (`${CODEX_HOME:-~/.codex}/agents`) |
| `DELIVERY_LEVEL` | The run's level, `min`, `standard`, or `max` (`scripts/config.ts`, default `standard`). Unknown values fail closed |
| `MAX_FIX_ATTEMPTS` | Bounded repair attempts (`scripts/config.ts`, default 2) |
| `MAX_PARALLEL_WORKTREES` | Concurrent isolated auto worktrees (`scripts/config.ts`, default 4) |
| `MAX_REVIEW_ROUNDS` | Review rounds auto runs without a ready verdict before it stops (`scripts/config.ts`, default 3) |
| `MODEL_ESCALATE_AFTER_ROUNDS` | Review / address-comments round at which `select-model.ts implement` moves to opus (`scripts/config.ts`, default 2) |
| `MODEL_ESCALATE_AFTER_FIX_ATTEMPTS` | Green-gate or comment fix attempt at which `select-model.ts implement` moves to opus (`scripts/config.ts`, default 2) |
| `WORKER_IDLE_MINUTES` | Minutes without a journal write before auto stops a parallel worker as idle (`scripts/config.ts`, default 20) |
| `MAX_AWAITING_REVIEW` | Open changes, plus workers still building one, that may wait on the operator before auto starts more work (`scripts/config.ts`, default 5) |
| `MR_COMMENT_WAIT_MINUTES` | Minutes Stage 3 waits after `/execute` opens a non-draft MR for external MR comments before running `/code-review-max` and `/mr-review`; carries on immediately once external comments arrive (`scripts/config.ts`, `scripts/mr-comment-wait.ts`, default 30) |
| `REVIEW_SETTLE_MINUTES` | Reviewing minutes a change waits after it leaves draft, is pushed, or is commented on before it may be queued, unless every commenting reviewer already approved (`scripts/config.ts`, default 30) |
| `REVIEW_QUIET_HOURS` | Daily range such as `19:00-08:45` whose minutes do not count toward the settle window, so overnight changes wait for the morning review pass. Unset by default |
| `REVIEW_TIMEZONE` | Time zone for `REVIEW_QUIET_HOURS` (`scripts/config.ts`, default `UTC`). An unknown zone fails closed |
| `DELIVERY_FACTORY_AUTHORS` | Comma-separated forge usernames whose replies count as the operator's: the factory's own account and the operator's (default `factory,delivery-bot`). The change author always counts |
| `ROUTING_PROFILING` | Diagnostic shadow-routing evidence. Defaults to `off`. Set `always` to collect evaluation evidence. Does not change live model selection, holdout review of new or changed code, or quality gates |
| `BUDGET_MODE` | Run spend gate: `off`, `report` (default), or `enforce`. `enforce` needs a positive `BUDGET_LIMIT` |
| `BUDGET_LIMIT` | Positive spend ceiling for the run. Required when `BUDGET_MODE=enforce`. Optional in `report` |
| `BUDGET_UNIT` | Ceiling unit: `usd`, `tokens`, or `dispatches` (default when a record is created) |
| `BUDGET_SOFT_FRACTION` | Soft pause fraction of the ceiling (`scripts/config.ts`, default `0.5`). Must be greater than 0 and at most 1 |
| `DELIVERY_FRONTIER_MODEL` | Optional exact advertised model identifier to pin for the `frontier` tier. Must appear in the recorded runtime inventory and cannot target an `evaluation-only` model (`scripts/config.ts`, `scripts/model-catalogue.ts`) |
| `DELIVERY_STANDARD_MODEL` | Optional exact advertised model identifier to pin for the `standard` tier. Must appear in the recorded runtime inventory and cannot target an `evaluation-only` model (`scripts/config.ts`, `scripts/model-catalogue.ts`) |
| `PREFERRED_MODEL_FAMILY` | Optional same-tier model family preference (e.g. `gemini`, `claude`, `gpt`, `deepseek`). Reorders only `live` candidates inside the requested tier and never lowers safety floors (`scripts/config.ts`, `scripts/model-catalogue.ts`) |
| `DELIVERY_HOST` | Optional host adapter id override (e.g. `cursor`, `claude-code`, `claude-desktop`, `codex`) for host-scoped MCP and model inventories (`scripts/config.ts`, `scripts/mcp-inventory.ts`, `scripts/model-catalogue.ts`) |

## Cost-control scripts

```text
bun "$FACTORY_ROOT/scripts/config.ts"
bun "$FACTORY_ROOT/scripts/config.ts" ready-wave <keys-json> [<dispatch.json> [<ledger.md>]]
bun "$FACTORY_ROOT/scripts/run-spend.ts" check <repo-root> <run-id>
bun "$FACTORY_ROOT/scripts/run-spend.ts" preflight-batch <repo-root> <run-id> <tiers-json>
bun "$FACTORY_ROOT/scripts/run-spend.ts" record <repo-root> <run-id> <tier> [usage-json]
bun "$FACTORY_ROOT/scripts/run-spend.ts" raise-ceiling <repo-root> <run-id> <new-ceiling>
bun "$FACTORY_ROOT/scripts/run-spend.ts" confirm <repo-root> <run-id>
bun "$FACTORY_ROOT/scripts/run-spend.ts" recover <repo-root> <run-id>
bun "$FACTORY_ROOT/scripts/run-spend.ts" estimate <ticket-count> <level> [stages]
bun "$FACTORY_ROOT/scripts/review-fanout.ts" <input.json>
bun "$FACTORY_ROOT/scripts/review-fanout.ts" readiness <input.json>
bun "$FACTORY_ROOT/scripts/review-fanout.ts" paths <base-or-since> <head> [--earlier <lens-coverage.json>]
bun "$FACTORY_ROOT/scripts/review-fanout.ts" coverage <base-or-since> <head> <input.json> <lens-coverage.json> [--earlier <lens-coverage.json>]
bun "$FACTORY_ROOT/scripts/diff-scan.ts" <base> <head>
bun "$FACTORY_ROOT/scripts/forge-comments.ts" scope <comments.json> <head-files.json>
bun "$FACTORY_ROOT/scripts/forge-comments.ts" apply-suggestion <comment.json> <repo-root>
bun "$FACTORY_ROOT/scripts/ticket-structure.ts" <work-item.json> [blocker-evidence...]
bun "$FACTORY_ROOT/scripts/blocker-status.ts" extract <run-ledger> [blocker-ref...]
bun "$FACTORY_ROOT/scripts/papercut.ts" file|list|group <repo-root> <run-id> [flags]
bun "$FACTORY_ROOT/scripts/conductor-bootstrap.ts" <repo-root> <run-id> <args> <status|-> [context.json]
bun "$FACTORY_ROOT/scripts/stage-preflight.ts" <stage> <repo-root> <runtime-manifest.json> [--contract <run-contract.json> | --run-id <run-id>] [--ticket <work-item-key>]
bun "$FACTORY_ROOT/scripts/step-gate.ts" <stage> [--repo <root>] [--run-id <id>] [--ticket <key>] [--contract <path>] [--level <min|standard|max>] [--args <raw>] [--status <status>] [--start-session --subagent <name> --tier <tier>]
delivery <doctor|init|status|sessions|monitor|mcp|step|upgrade|version> [args...]
bun "$FACTORY_ROOT/scripts/worker-result-bounds.ts" check [--root <path>]... <result.json>
bun "$FACTORY_ROOT/scripts/skill-quality.ts" check
bun "$FACTORY_ROOT/scripts/brief-lint.ts" check <brief.md>
bun "$FACTORY_ROOT/scripts/sample-worker-journals.ts" sample <repo-root> <run-id> [--limit <n>]
bun "$FACTORY_ROOT/scripts/trajectory-check.ts" list
bun "$FACTORY_ROOT/scripts/trajectory-check.ts" check <fixture-id> <trace.json>
bun "$FACTORY_ROOT/scripts/improve-intake.ts" seeds <repo-root> [threshold]
bun "$FACTORY_ROOT/scripts/ticket-feasibility.ts" <work-item.json> [approvals.md]
bun "$FACTORY_ROOT/scripts/feasibility-approval.ts" extract <run-ledger> <KEY>
bun "$FACTORY_ROOT/scripts/apply-mechanical-edit.ts" <input.json> <repo-root>
bun "$FACTORY_ROOT/scripts/generate-tasks.ts" <change-dir>
bun "$FACTORY_ROOT/scripts/record-skip.ts" persist <routing-root> <run-id> <skips.json>
bun "$FACTORY_ROOT/scripts/routing-scorecard.ts" <routing-root> <run-id>
bun "$FACTORY_ROOT/scripts/review-packet.ts" --ticket <file> --spec <change-dir> [--diff <file>] [--evidence <file>]... [--context <file>]... --out <file>
bun "$FACTORY_ROOT/scripts/look-away-metrics.ts" <state-root> <run-id>
bun "$FACTORY_ROOT/scripts/cost-review.ts" <repoRoot> <ledger.md>
bun "$FACTORY_ROOT/scripts/cost-review.ts" trends <repoRoot>
bun "$FACTORY_ROOT/scripts/sessions.ts" inspect [repo-root] [run-id-or-key] [--stage <stage>] [--all] [--json]
bun "$FACTORY_ROOT/scripts/sessions.ts" evaluate [repo-root] [run-id-or-key] [--stage <stage>] [--all] [--json]
bun "$FACTORY_ROOT/scripts/sessions.ts" start <repo-root> <run-id> --stage <stage> --subagent <name> --model <model-id> [--tier <fast|standard|frontier>] [--key <KEY>] [--id <dispatch-id>] [--session <session-id>] [--host <host>] [--manifest <runtime-manifest.json>] [--note <text>]
bun "$FACTORY_ROOT/scripts/sessions.ts" finish <repo-root> <run-id> <dispatch-id> [--status <completed|failed|stopped>] [--usage <usage.json>] [--input-tokens <n>] [--output-tokens <n>] [--cost-usd <n>] [--wall-time-ms <n>] [--note <text>]
bun "$FACTORY_ROOT/scripts/sessions.ts" record <repo-root> <run-id> <record.json>
bun "$FACTORY_ROOT/scripts/transcript-cost.ts" <transcript.json>... [--json]
bun "$FACTORY_ROOT/scripts/quiet-run.ts" <log-file> -- <command> [args...]
bun "$FACTORY_ROOT/scripts/ste-check.ts" <file.md | ->
bun "$FACTORY_ROOT/scripts/test-gate.ts" <command.json> <red|green> [--out <report.json>]
bun "$FACTORY_ROOT/scripts/mcp-inventory.ts" fresh <repoRoot> [--host <id>] [--max-age-hours <n>]
bun "$FACTORY_ROOT/scripts/walkthrough.ts" topics <repoRoot> <changeDir> <base> <head>
bun "$FACTORY_ROOT/scripts/walkthrough.ts" record <repoRoot> <record.json>
bun "$FACTORY_ROOT/scripts/walkthrough.ts" summary <repoRoot> <ref> <head>
```

`walkthrough.ts` supports `/delivery walkthrough`. `topics` lists up to 12
grounded topics for the questions: hard-to-undo changes and risky surfaces
from the diff, acceptance scenarios, alternatives the design turned down, and
the source files that changed most, each with its file. `record` validates the
outcome of each question asked, between 1 and 5, and saves it as
`.review/mr-<ref>/<head>/walkthrough.json`. `summary` prints the plain-language
lines release readiness shows. None of them changes a verdict.

`config.ts` prints the validated knobs, including `level`,
`maxParallelWorktrees`, `maxReviewRounds`, `overrides`,
`routingProfiling`, `budgetMode` (defaults to `report`), optional
`budgetLimit` and `budgetUnit`, and `budgetSoftFraction` (defaults to `0.5`).
Unknown `ROUTING_PROFILING` or `BUDGET_MODE` values fail closed.
`BUDGET_MODE=enforce` without a positive `BUDGET_LIMIT` fails closed.

`run-spend.ts` is the run spend gate. In `report` or `enforce` mode it keeps
one labelled spend record per run under the ledger state root. `check` runs
before the next stage; `preflight-batch` runs before a fan-out batch in
`enforce` mode. Soft pauses fire once per ceiling; hard and pre-fan-out pauses
need a raised limit or a stop. After each worker finishes, `record` appends
usage (optional host usage JSON, else a labelled dispatch estimate). With
`BUDGET_UNIT=usd` or `tokens`, an unmeasured dispatch adds nothing to the
total; `enforce` then pauses, because it cannot enforce that unit without host
usage, and `report` names the unmeasured count. `confirm` accepts the
unmeasured dispatches so far; a later unmeasured dispatch pauses again. That
capture does not require `ROUTING_PROFILING=always`. After a budget Approval,
`raise-ceiling` or `confirm` (soft or unmeasured pause only) applies it before
resume. A spend write fails with exit code 4 while another writer holds the
spend lock. `recover` clears that lock only when its owner is a stopped process
on this host.
`estimate` prints a labelled dry-run range from the plan and level; it writes
no spend file.

`cost-review.ts` is the retro's token-cost step. For every key in the ledger
it reports measured tokens and cost when the run recorded them (only with
`ROUTING_PROFILING=always` or host usage files), ranked by kind of work, and
always the cost drivers: review rounds, review lens runs, focused passes,
green gate attempts, the largest subagent packet, and workers scripts avoided.
It flags three or more review rounds, three or more green gate runs, a packet
of 60,000 characters or more, one kind of work holding half the measured
tokens, cheaper shadow recommendations, and an unmeasured run. It never
estimates a token figure and changes nothing. The run spend gate is separate:
it pauses at labelled checkpoints and does not replace this retro step.
`cost-review.ts trends <repoRoot>` reads every run ledger under
`<state-root>/runs/` oldest first by `Created:` date and reports per-run and
per-ticket averages for keys, review rounds, green gate repairs, papercuts,
and measured tokens/cost alongside their cross-run trends (when at least two
runs are comparable). It labels unmeasured runs without estimating tokens,
names unreadable or non-ledger `.md` files with the reason without counting
them, and mutates nothing.

`transcript-cost.ts` reads exported session transcripts after a run, so it
costs the run nothing. It reports where the main session's tool output went:
file reads by area, searches, git, test and lint output, provider commands,
and host tool listings, each as a share of all characters and as a share once
every result counts again on each later step that re-sends it. It also counts
re-reads of a file already read, reads of a factory script's source, whole-file
reads over 350 lines, and host tool listings per session. It counts characters
of tool output, not billed tokens, because a transcript does not record the
system prompt, thinking, or the model's own output.

With `--required-file <path>` (repeatable, or `--required-files <json-or-csv>`)
it also reports which required skill or reference files each session opened,
and with `--arm <name> [--own-root <path>] [--forbidden-root <path>]` which
reads touched another evaluation arm's artifacts. `--strict-adherence` and any
cross-arm read exit 1. Without these flags the output is unchanged.

`sessions.ts` supports `/delivery sessions [KEY | all]`. `start`, `finish`, and
`record` persist one atomic JSON file per subagent dispatch under
`<state-root>/runs/<run-id>/sessions/` (recording SDLC stage, subagent role,
exact model id, optional tier/key/host/session, wall time, and host-reported
token or cost usage without depending on `ROUTING_PROFILING=always`). `inspect`
is read-only and aggregates those records alongside active parallel workers
(`workers/<run-id>/dispatch.json`), run spend (`.spend.json`), routing
observations (`.delivery/routing/`), avoided workers (`skips/`), ledger
verdicts, and review lens artifacts (`.review/mr-<iid>/<head>/max.md`). It
breaks down spawned subagents, models, wall time, cost, and measured tokens by
SDLC stage, by model, and by subagent, labelling unmeasured dispatches as
`not measured` and never estimating missing token counts. Pass `--json` for
structured output, `--stage <stage>` to filter to one SDLC stage, or `--all` to
include completed runs. `evaluate` runs during retro (step 11b) and evaluates
each stage's models against expected subagent tiers, capability floors, routing
outcomes, review family diversity, token concentration, and stage rework
signals without editing configuration or estimating unmeasured tokens.

Three habits keep that output small:

- `forge-provider.ts`, `work-item-provider.ts`, `review-fanout.ts`, and
  `forge-comments.ts` print every operation's input shape with `--help`, so
  no session reads their source to learn how to call them.
- `test-gate.ts --out <report.json>` keeps the full gate report, test output
  included, in that file and prints a short summary. `quiet-run.ts` does the
  same for lint, typecheck, and other long commands: it keeps the whole output
  in a log, exits with the command's code, and prints only the lines that name
  a failure and the end of the run.
- `mcp-inventory.ts fresh` exits 0 when the recorded host-tool inventory is
  under 12 hours old and not empty, so a run reuses it instead of listing every
  host tool again.

## Text for people

Every text that a person reads uses Simplified Technical English rules,
adapted from ASD-STE100: stage replies, questions, notes, merge-request
descriptions, review findings, and reports. `factory/reference/ste100.md`
holds the rules and the compact block that subagent prompts copy.

`ste-check.ts` checks the rules that a script can decide and prints
`{"ok", "issues"}`. It exits 1 when it finds an issue. Each issue names the
rule, the line, and a plain alternative. Text in backticks or short quotes,
code blocks, headings, and tables are not checked.

## Red gate verdicts

A red gate report's `evaluation.kind` says why the gate passed or refused, so
a skill can route on it without parsing the reason. The gate is satisfied only
when the new tests load, run, and fail on an assertion.

| Kind | Meaning |
|---|---|
| `satisfied` | The named new tests ran and an assertion failed |
| `did-not-load` | A test file failed to import or compile, so no assertion ran. The gate detects this for pytest, javac with Maven or Gradle, bun, jest, vitest, go, and cargo |
| `passed-without-implementation` | The new tests passed before any implementation exists |
| `unexpected-exit` | The command exited with something other than 0 or 1 |
| `unnamed` | The output never named an expected test file |
| `no-assertion` | Nothing in the output shows an assertion failing |
| `timed-out` | The command ran past its timeout |
| `no-expected-tests` | The command listed no expected test paths |

An expected test counts as named when the output holds its relative path, its
absolute path under the gate's working directory, or, for a file under
`src/test/java` or `src/test/kotlin`, its fully qualified class name.

`/execute` answers `did-not-load` once. The test writer declares the
interface the tests call, each body only raising not-implemented, and the gate
runs again. Every other refusal stops the run.

## Review rounds

```text
bun "$FACTORY_ROOT/scripts/review-rounds.ts" record <review-rounds.json> <classification.json> <head-sha>
bun "$FACTORY_ROOT/scripts/review-rounds.ts" premise <review-rounds.json> <assumption> <outcome.md>
bun "$FACTORY_ROOT/scripts/review-rounds.ts" allow <review-rounds.json> <round> <approval.json>
```

`/address-comments` records each round in
`.review/<changeName>/review-rounds.json`. The comment assessor labels every
bug with the design assumption it breaks, reusing an earlier round's label
for the same idea. `record` exits 0 when no label repeats, 3 when one does
(a premise check comes before any patch), and 1 when a label repeats after
its premise check was recorded (stop and ask). It also exits 1, writing
nothing, for a round past the level's `maxReviewRounds` unless `allow`
recorded the operator's approval (`who`, `words`, `at`) for that exact next
round. Recording the same head again replaces that round. Each actioned comment is one fix commit, after a
test-only commit for a bug; formatting and spec updates go in the fix commit.

When the recorded round number reaches `MODEL_ESCALATE_AFTER_ROUNDS`
(default 2), or a green-gate / comment repair attempt reaches
`MODEL_ESCALATE_AFTER_FIX_ATTEMPTS` (default 2), `select-model.ts implement`
prints `opus` even when complexity stayed low. Pass the counts as
`--rounds <n>` and `--fix-attempt <n>`. That raises the implementer before
the hard review-round stop, so a stuck loop does not keep paying for the
cheaper model.

## Comments that ask only for a test

```text
bun "$FACTORY_ROOT/scripts/mutation-proof.ts" <repoRoot> <gate-command.json> <mutation.patch>
```

A comment that asks only for a test of behaviour that is already correct is
classified `test-gap`. It cannot go red, so it has no red gate and no operator
stop. `/address-comments` adds the test, runs the green gate, and proves the
test bites. `mutation-proof.ts` applies a minimal patch that breaks the
behaviour (never a test) to the clean worktree, requires the new test to fail
the way a red gate does, and restores the source byte for byte. It exits 0
when the test bites and 1 when it does not, and refuses a dirty worktree, an
empty patch, or a patch that touches a test. A comment that reports a real
defect is a `bug` and keeps the red gate.

## Review lens model families

```text
bun "$FACTORY_ROOT/scripts/model-catalogue.ts" resolve <fast|standard|frontier> <inventory.json> [--host <id>] [--prefer-family <family>]
bun "$FACTORY_ROOT/scripts/model-catalogue.ts" second-family standard <inventory.json> [--host <id>] [--prefer-family <family>]
bun "$FACTORY_ROOT/scripts/model-catalogue.ts" map <frontier|standard> <model-id> [repo-root] [--host <id>]
bun "$FACTORY_ROOT/scripts/model-catalogue.ts" unmap <frontier|standard> <model-id> [repo-root] [--host <id>]
```

Each catalogue entry in `factory/model-catalogue.json` records its `family`.
For `frontier` and `standard`, resolution checks explicit overrides first
(`DELIVERY_FRONTIER_MODEL` / `DELIVERY_STANDARD_MODEL`, then
`.delivery/routing/model-overrides[.<host>].json` written by `map`), then
bundled catalogue entries (matching both exact IDs and provider-prefixed or
dated wrappers such as `openai/...`, `anthropic/...`, Bedrock `us.anthropic.*-v1:0`,
and Vertex `@YYYYMMDD`), and finally version-agnostic family pattern rules
(covering GPT/o-series, Claude, Gemini, Grok, DeepSeek, Kimi, GLM, Qwen,
Mistral, Llama, and Muse). Resolution always returns the exact string from the
recorded inventory, never promotes weak/medium/mini/fast/evaluation-only slugs
to `frontier`, and keeps `fast` strictly allowlist-gated by
`fast-dispatch.ts promote --approve`. Setting `PREFERRED_MODEL_FAMILY` or
passing `--prefer-family <family>` ranks live candidates from that family first
within the requested tier without moving candidates across tiers or promoting
`evaluation-only` models. When a host adapter is active (`--host`,
`DELIVERY_HOST`, or `runtime-manifest.json`'s `adapter`),
`.delivery/routing/model-inventory.<host>.json` is preferred and falls back to
un-scoped `.delivery/routing/model-inventory.json` when absent.
A host that advertises exactly one model (one distinct id) is handled
without extra setup. When that model is a live frontier model it resolves both
`frontier` and `standard`, and `/delivery doctor` reports model tier coverage as
ready with a `single-model inventory: <id> covers frontier and standard` note.
When it is a standard model (a catalogue entry or a family pattern match) or a
fast catalogue model, `frontier` (and `standard` for a fast model) fails closed.
The error and the doctor check name the model and its tier, state that the
frontier safety floor is never lowered, and tell the operator to advertise a
frontier model on the host and record it in the host model inventory, instead
of suggesting `map` or `DELIVERY_FRONTIER_MODEL`.
Explicit overrides stay an operator-owned choice: when an override covers the
frontier tier on a single standard or fast model, the doctor keeps its earlier
generic text and adds no single-model note. Multi-model inventories and
failures for single ids the catalogue cannot classify keep their existing
messages.
`/code-review-max` asks for the first live, advertised standard model from a
different family than the usual one. When there is one, exactly one lens runs on
it instead of the usual model, so the lens count and cost stay the same. When
there is none, every lens uses the usual model. The review output lists the
model each lens used under `### Lens models`.

## Characterization pass

```text
bun "$FACTORY_ROOT/scripts/characterize.ts" check <repoRoot> <changeDir>
```

`/execute` runs this before writing the change's tests. It takes the
proposal's Impact paths and the recorded affected areas, expands them to
tracked source files, and lists in `pinned` those no test references and,
when the owner drew a zone map, referenced ones in a yellow zone, each with its
reason. A test references a
file when its own name carries the file's stem, or it names the stem as a
module. It exits 3 when anything is pinned, 0 when every planned file is
referenced and none is in a yellow zone, and 1 when the repository cannot be
read. On exit 3 the test
writer pins the listed files' current behaviour in characterization mode; those
tests must pass the green gate on the current code and are committed alone
first. The check is a file-level heuristic, not coverage.

```text
bun "$FACTORY_ROOT/scripts/characterize-measure.ts" <repoRoot> <lcov.info>
```

Measures that heuristic on a repository's archived changes. Produce the lcov
file with the test runner's coverage report first (for this pack,
`bun test --coverage --coverage-reporter=lcov` in `factory/`). For each
planned file it finds the lines the change wrote that survive today with
`git blame`, and reports false covers (called covered, none of those lines
ran), needless passes (called uncovered, some ran), and the share of those
lines that ran in files called covered. Code a test runs in a separate process
is invisible to line coverage, so such files read as unexercised. It changes no
rule.

## Branch update

```text
bun "$FACTORY_ROOT/scripts/branch-update.ts" update <worktree> <branch> <target> <expected-head>
bun "$FACTORY_ROOT/scripts/branch-update.ts" push <worktree> <branch> <expected-head>
```

Auto runs `update` when "The change has conflicts." is the only stop reason.
It needs a clean worktree with the branch checked out at the expected head,
squashes the change into one commit with its oldest message, rebases onto the
target, and force-pushes with that head as the lease. Exit 0 is updated, 3
leaves the rebase stopped with the conflicted files listed, 4 means the remote
branch moved and nothing was pushed, and 1 is any other failure. After the
`conflict-resolver` agent finishes, `push` completes with the same lease.

## Paired evaluation

```text
bun "$FACTORY_ROOT/scripts/generate-paired-evidence.ts" <paired-plan.json> <paired-evidence.json>
bun "$FACTORY_ROOT/scripts/paired-evaluation.ts" <paired-evidence.json> [paired-result.json]
```

A version 2 plan lists one entry per run in `pairs`, each with its `order`
(`baseline-first` for runs 1, 3, and 5, `candidate-first` for runs 2 and 4).
The evaluator accepts 3 or 5 runs per arm with identical controls and managed
trees, applies every quality gate to every run, and passes when the ratio of
the arms' median utilities and most runs clear 90 percent. Exit 0 passes, 1
fails or refuses (including one run per arm), and 3 is a close call: the
median ratio is within 0.05 of the bar or disagrees with the run count, so run
two more per arm. The sign-test probability in the result is diagnostic only.
A judge-scored run must carry a passing judge self-test.

A pair may carry an optional `ablation` arm in every run: the candidate with
sections removed. It faces the same gates and run counts. The result's
`ablation` entry marks it preferred when it ties or beats the candidate within
0.05 and the candidate passes. A pair may also carry an optional `heldOut`
arm in every run to prevent overfitting: every held-out run must clear the
90 percent bar, have zero Critical misses, and pass all checks, or the
candidate fails even when the targeted arm passes. Plans and evidence may
declare `evalCases` (`{ id, rationale }`, unique non-empty ids and non-empty
trimmed rationales) and `groundTruthVersion` per arm; whenever any arm sets
`groundTruthVersion` or `evalCases` is present, every arm must carry a
matching `groundTruthVersion` or evaluation fails closed.
`improve-intake.ts seeds <repo-root>` lists
papercut groups (2 or more, or any `bug`) that may seed an improve candidate;
a seed never installs anything.

```text
bun "$FACTORY_ROOT/scripts/paired-spread.ts" record <paired-evidence.json> <task-class> <paired-runs.jsonl>
bun "$FACTORY_ROOT/scripts/paired-spread.ts" report <paired-runs.jsonl>
```

`record` appends each run's baseline and candidate utilities and the decision.
`report` shows, per task class, how far one run's ratio strayed from its
evaluation's median ratio, how many evaluations the 0.05 margin extended, and
the smallest margin, rounded up to 0.01, that a single run's observed
deviation could not carry across the bar. It reports `none` without records
and never changes the margin.

## Skill efficiency scripts

```text
bun "$FACTORY_ROOT/scripts/papercut.ts" file <repo-root> <run-id> --stage <stage> --script <script-or-skill> --tried <text> --expected <text> --actual <text> --fix <text> --severity <friction|bug|docs> [--evidence <path>] [--id <id>]
bun "$FACTORY_ROOT/scripts/papercut.ts" list|group <repo-root> <run-id>
bun "$FACTORY_ROOT/scripts/conductor-bootstrap.ts" <repo-root> <run-id> <args> <status|-> [context.json]
bun "$FACTORY_ROOT/scripts/stage-preflight.ts" <stage> <repo-root> <runtime-manifest.json> [--contract <run-contract.json> | --run-id <run-id>] [--ticket <work-item-key>]
bun "$FACTORY_ROOT/scripts/step-gate.ts" <stage> [--repo <root>] [--run-id <id>] [--ticket <key>] [--contract <path>] [--level <min|standard|max>] [--args <raw>] [--status <status>] [--start-session --subagent <name> --tier <tier>]
delivery <doctor|init|status|sessions|monitor|mcp|step|upgrade|version> [args...]
bun "$FACTORY_ROOT/scripts/worker-result-bounds.ts" check [--root <path>]... <result.json>
bun "$FACTORY_ROOT/scripts/skill-quality.ts" check
bun "$FACTORY_ROOT/scripts/brief-lint.ts" check <brief.md>
bun "$FACTORY_ROOT/scripts/sample-worker-journals.ts" sample <repo-root> <run-id> [--limit <n>]
bun "$FACTORY_ROOT/scripts/trajectory-check.ts" list
bun "$FACTORY_ROOT/scripts/trajectory-check.ts" check <fixture-id> <trace.json>
bun "$FACTORY_ROOT/scripts/improve-intake.ts" seeds <repo-root> [threshold]
```

`papercut.ts` appends structured friction reports under
`<state-root>/runs/<run-id>/papercuts/`. It never writes beside the installed
skill and never opens a work item or forge note. `list` and `group` read those
reports.

`conductor-bootstrap.ts` prints one JSON object with `runId`, `nextAction`,
`spend` (null when the budget is off), and `contract` (`path` and `hash`, or
null). The conductor runs it once after ledger reconcile in Phase 1. A
non-zero exit stops before the mutating stage.

`stage-preflight.ts` is the stage preflight check that `address-comments` and `groom` call directly (and that `step-gate.ts` runs internally for `delivery step`). It
verifies the live SDLC constitution, runs `canStartStage` against the runtime
manifest, validates the run contract given by `--contract` (or found by
`--run-id` under the state root, skipped when absent), and for `draft`,
`execute`, and `address-comments` requires a confirmed work-item provider. It
prints one JSON object with `ok`, `stage`, `checks`, and `failures`. When a
read-only host refuses a stage, the object also carries a `handoff` field with
the resume command and the brief, and the brief is printed on standard error.
Exit 0
means every check passed, exit 1 means a check failed and the stage must stop,
and exit 2 means invalid arguments. It does not replace
`conductor-bootstrap.ts`.

`step-gate.ts` (invoked via the installed `delivery step <stage>` CLI shim, or
directly as `bun "$FACTORY_ROOT/scripts/step-gate.ts" <stage>`) runs
`stage-preflight.ts`, frozen contract level enforcement, `config.ts`,
`conductor-bootstrap.ts` (next-action + spend/budget gate), host-scoped model
tier resolution (`standard`, `frontier`, optional `secondFamily`), and optional
`sessions.ts start` registration in one fail-closed JSON call. It exits `0`
when every invariant passes, `3` when `BUDGET_MODE=enforce` pauses at
`[paused: budget]` (`spend.gate === "pause"`), `1` on any terminal failure with
zero side effects, and `2` on invalid arguments. The `delivery` CLI shim
installed in `${DELIVERY_BIN_DIR:-$HOME/.local/bin}` resolves its own
`_factory` directory automatically without requiring `FACTORY_ROOT`.

`worker-result-bounds.ts check` validates an advisory worker envelope
(`summary` ≤ 2 KiB, full JSON ≤ 8 KiB). Pass `--root` for each allowed
state-root or journal directory so truncated `evidencePaths` cannot point
outside those trees.

`skill-quality.ts check` fails when an allowlisted stage workflow lacks
numbered soft-verified steps or an error-recovery table with concrete fixes.

`brief-lint.ts check` fails when a fan-out or research brief omits RULED-OUT,
GOAL, SCOPE, or CONTEXT, or when CONTEXT pastes log bodies. A failing brief
is not emitted. Pair it with query-before-brief: the conductor reads
`resume-packet.ts where` and accepted Lessons before dispatch.

`sample-worker-journals.ts sample` ranks failed then expensive worker journals
for mid-run papercut or Lessons seeds. The plan always sets `install: false`.

`trajectory-check.ts` lists or checks CI fixtures for freeze-before-mutate,
spend-before-fan-out, holdout-before-publish, execute-gates-before-publish,
land-through-gate, and
query-before-dispatch. Trajectory checks run in the contract suite only; they
never block a live run.

`improve-intake.ts seeds` lists papercut groups that may seed an improve
candidate. A seed never installs the live skill.

## Skill size ceilings

```text
bun "$FACTORY_ROOT/scripts/skill-size.ts" check
bun "$FACTORY_ROOT/scripts/skill-size.ts" raise <target>
```

Every `SKILL.md`, delivery workflow (`skills/delivery/workflows/*.md`),
subagent prompt (`factory/agents/*.md`), cold-start load budget
(`cold-start:single-step`, `cold-start:auto`, `cold-start:draft`,
`cold-start:execute`, `cold-start:review`), and the aggregate frontmatter
description budget (`frontmatter:descriptions`) has a recorded byte ceiling in
`factory/skill-size-ceilings.json`. `check` exits non-zero and names each
offending file or budget when one grows past its ceiling, lacks a ceiling, or
has a stale ceiling. Raise a ceiling with `raise <target>` in the same change
that grows the file or budget, so the growth is reviewed. Running `raise` after
slimming lowers the ceiling to the new size.

Each body is kept under the recommended 5,000 tokens. Detail that only some
runs need sits in `skills/<name>/reference/`, and the skill reads a file there
only when its pointer's condition holds. A skill whose run hits none of those
conditions loads nothing extra. [`CONTRIBUTING.md`](../CONTRIBUTING.md#skill-size)
explains how to slim a skill.

## Code map for workers

```text
bun "$FACTORY_ROOT/scripts/code-map.ts" <repoRoot> <changeDir>
```

`/execute` builds this before it dispatches the test writer and the
implementer, and passes it with `review-packet.ts --context`. It lists the
exported top-level symbols of the tracked files in the change's affected areas
(the recorded feasibility `affectedAreas` and the proposal's Impact paths),
leaving out tests, for TypeScript and JavaScript, Python, Go, Java, and Kotlin.
It is built without a model and capped at a fixed size, naming how many files
it left out. A `--context` file goes into the packet whole, under its own
heading, unlike evidence, which keeps only its tail. The holdout review packet
gets no code map.

## Comprehension memo

```text
bun "$FACTORY_ROOT/scripts/comprehension-memo.ts" write <repoRoot> <changeDir> <feasibility.json>
```

For medium or high complexity, the feasibility analyst returns a `comprehension`
memo in its verdict: entry points, callers, existing tests, and open questions,
each claim naming a repository file. `/draft` saves it as `comprehension.md` in
the change folder, keeping only claims whose file exists in the repository, and
`/execute` passes it to the test writer and implementer with `--context`. Low
complexity, or a scripted verdict with no analyst behind it, gets no memo. The
memo is never part of the spec sections a review packet carries, so the holdout
reviewer does not see it.

## Plan drift check

```text
bun "$FACTORY_ROOT/scripts/plan-drift.ts" <changeDir> <base> <head>
```

`/execute` runs this after the green gate and before opening the MR. It
compares the files the build changed (outside `openspec/`, `.delivery/`, and
`.review/`) with the paths the proposal's Impact section names in backticks and
the feasibility `affectedAreas` that `/draft` records in the change metadata
with `change-meta.ts write ... --areas '<json>'`. A changed file counts as
planned when it equals a planned path or sits under a planned folder. Test
files are expected and never drift. A low-complexity change larger than the
contained-diff limits is a size overrun. It prints the planned paths, the
unplanned files, and the reasons, and exits 0 whatever it finds; drift is
reported in the change description for Stage 3 review, not used to
stop the run. It exits 1 only when the metadata, proposal, or diff cannot be
read.

## Risk zones

```text
bun "$FACTORY_ROOT/scripts/risk-zones.ts" check <repoRoot> <changeDir> [ledger]
bun "$FACTORY_ROOT/scripts/risk-zones.ts" check-diff <repoRoot> <changeDir> <base> <head> [ledger]
```

The repository owner may draw an optional map at `.delivery/zones` in the main
checkout, one zone per line: `red <path or glob>` or `yellow <path or glob>`.
Lines starting with `#` are comments. A path without glob characters covers
itself and everything under it. A path in both kinds of zone counts as red.
Any other line makes the map unreadable, and every reader exits 1.

With no map, nothing changes. With a map, `diff-scan.ts` adds `zones` with the
changed paths in each kind. `/code-review-max` passes the red ones to the
fan-out as `redZones`, which runs every lens at any level. Yellow paths do not
change the review; planned files in a yellow zone get a characterization pass
(see below). `check` compares the proposal's Impact paths and the recorded
affected areas, expanded to tracked files, with the map. It exits 3 when they
reach a red zone, or name no path while a red zone exists, unless the ledger's
Approvals hold a line naming `red-zone <changeName>`; `/execute` and auto stop
there for a person. Without a ledger argument an auto worker reads the run
ledger beside its journal.

`check-diff` applies the same rule to the build's real diff after the green
gate, so a change that strays into a red zone its plan did not name stops
before opening the MR. `/delivery doctor` reports the number of zones in
each kind when a map exists, and a setup item naming the line when it cannot
be read.

## Explorer context for feasibility

```text
bun "$FACTORY_ROOT/scripts/explorer-context.ts" head <repoRoot>
bun "$FACTORY_ROOT/scripts/explorer-context.ts" find <repoRoot> <work-item.json>
```

`/groom` records `Repository head: <sha>` under each explorer session it
appends to `explorer-report.md`, using `head`. `/draft` runs `find` before it
dispatches the feasibility analyst. It looks for the one grooming folder whose
ticket draft has the work item's exact title. No match, or more than one, means
no report. A report written at the current head is fresh; one with files changed
since is stale and lists them; one with no recorded head, or a head not in
history, is stale with an unknown list. The analyst uses the report as its
starting map and re-explores what changed. The explain-back reader and the
readiness reviewer never receive it.

## Change description check

```text
bun "$FACTORY_ROOT/scripts/change-description.ts" check <create-input.json>
```

`/execute` runs this before it opens a change. The description must have one
"Decisions made for you" section and one "What the checks do not prove"
section, each with content. Decisions may say `None.` when the spec made every
choice. The second section may not, because every check leaves something
unproven. It exits 0 when both hold and 1 with the problems otherwise. The
release-readiness brief always carries the same two sections.

## Review scope

```text
bun "$FACTORY_ROOT/scripts/review-scope.ts" <repoRoot> <iid> <base-sha> <head-sha>
```

`/code-review-max` runs this before each review. It finds the last reviewed
commit from `.review/mr-<iid>/<sha>/max.md` and returns `full` or `delta`
with `since` and plain reasons. `delta` means review only
`git diff <since> <head>`, confirm each earlier finding is fixed, and judge
the approach of that change alone. Any of these makes it `full`: no earlier
review, an earlier review outside this branch's history, a missing verdict, a
merge commit since then, a sensitive surface, dependency, one-way step, or
weakened test in the change, more than 6 files or 400 lines, a file the
earlier review did not cover, or the `max` level. Release readiness always
reads the whole change.

## Review memory

```text
bun "$FACTORY_ROOT/scripts/review-memory.ts" filter <repoRoot> <iid> <head-sha> <candidates.json>
bun "$FACTORY_ROOT/scripts/review-memory.ts" record <repoRoot> <iid> <head-sha> <outcome.json>
```

`/code-review-max` remembers each candidate it disproved by reading the code,
in `.review/mr-<iid>/rejected.json`, with the reason and the code it cited.
`filter` reports, and never removes, a candidate whose cited place still holds
that code unchanged, with the remembered title and reason; the adjudicator
drops it without re-investigating only when it is the same claim, and lists it
under `### Previously disproved`. Changed code, a removed guard, or a candidate
with no line is judged afresh. `record` stores new rejections and exits 3 with
one message naming every refused item. The memory is for one merge request, lives under the
worktree-local `.review/` so a fresh clone or another runtime starts without
it, and does not track fixed findings. Deleting `rejected.json` forgets every
rejection.

## Needs validation

```text
bun "$FACTORY_ROOT/scripts/needs-validation.ts" <iid> <head> <max-pass> <ledger> <previous-max-pass>
```

A candidate whose harm depends on one fact the repository cannot show is kept
as a needs-validation item instead of being dropped. The item names that fact
and one safe check the owner can run. It carries no severity and does not block
the review, and its id comes from the file path and the fact, so it stays the
same across rounds while the fact is unchanged.

`needs-validation.ts` reads the code review pinned to the live head, the run
ledger, and the earlier review that `review-scope.json` names as `previous`
(`-` when there is none). It writes nothing. Exit 0 means no item is open. Exit
1 prints each open item. Exit 2 means the review is incomplete or unreadable,
so the command fails closed and the stage stops.

Release readiness is NO-GO while an item has no acknowledgement. Only an
Approvals line scoped to the merge request clears it, in the form the ledger
gives:

```text
- <yyyy-mm-ddThh:mm:ssZ> !<iid> — acknowledged needs-validation <id> — <who> — "<operator's words>"
```

The coordinator writes that line only from the operator's own words. A risk
acceptance and `continuous-delivery: yes` do not clear an item. An acknowledgement
records that the owner saw the fact and the check, not that the risk is gone. A
worker never reads the run ledger for this gate; it stops and reports each open
item's id, missing fact, and check.

## Approach challenge

```text
bun "$FACTORY_ROOT/scripts/draft-route.ts" approach <verdict.json> <attempt>
```

`/draft` dispatches the read-only `approach-challenger` once the spec is
written, unless feasibility rated the change low complexity. Its verdict is
`sound`, `gaps` (each becomes a scenario or a stated non-goal), or `rethink`.
A first `rethink` revises the design and challenges once more; a second
stops (exit 3) for a person to choose.

## First-pass readiness

```text
bun "$FACTORY_ROOT/scripts/draft-route.ts" readiness <verdict.json> <attempt>
```

The readiness check runs after explain-back proceeds and before artifact
verification: `/draft` dispatches the read-only `first-pass-reviewer` on the
frontier tier. It judges
the change alone, never the ticket, and answers one question: could an
implementer succeed on the first pass? An untestable scenario, a referenced
file that is neither present nor marked new, an unnamed interface, or a
contradiction with the task list each make the change not ready. A first not
ready verdict revises the change and regenerates the task list, then checks
once more; a second stops (exit 3) with the `unready-change` stop for a person.
`draft-route.ts readiness` routes the verdict and fails closed on a malformed
one. Work rated low complexity by feasibility skips the check and records the skip.

## Levels

```text
bun "$FACTORY_ROOT/scripts/levels.ts" [level]
bun "$FACTORY_ROOT/scripts/sdlc-constitution.ts" level <run-contract.json> [requested-level]
```

A level is the word after the verb or the first word: `/delivery auto max
ABC-1234`, `/delivery min ABC-5678`. It is frozen in the run contract as
`level`; a contract without one runs as `standard`. `sdlc-constitution.ts
level` prints the approved level and exits 1 when the requested one differs,
so a run changes level only through a superseding plan with a new approval.

`levels.ts` prints the presets. A level sets `maxParallelWorktrees`,
`maxFixAttempts`, `maxReviewRounds`, the review breadth that
`review-fanout.ts` applies, and the implementer tier that `select-model.ts`
applies. An explicit variable for one of the first three wins and is listed
under `overrides`. No level changes holdout, the review chain, the frontier
reviewer, every lens on a sensitive, dependency, one-way, or partly
classified change, release-readiness lenses, the land gate, fast-model
evaluation, or any human-owned decision.

`review-fanout.ts` decides which `/code-review-max` lenses to start from
measured file and line counts, reversibility, classification completeness, and
surfaces. A measured diff with no reviewable code returns no lenses. A proven small reversible change, or a contained one (reversible, at
most 6 files and fewer than 400 lines, no sensitive surface or dependency
change), returns the two essential lenses; every other input, including
incomplete classification, returns all four. The returned `lenses` array is
authoritative. `review-fanout.ts measure <base> <head>` produces the counts
from code paths only. `review-fanout.ts adjudication <candidates.json>`
returns `none` when no lens raised a candidate, `standard` when every
candidate is Low, and `main` when any is Medium or above.

The coverage check runs between the lenses and adjudication. Each lens ends
its report with the files it examined, `review-fanout.ts paths <base-or-since>
<head> [--earlier <lens-coverage.json>]` gives the brief the changed files, and
`review-fanout.ts coverage <base-or-since> <head> <input.json>
<lens-coverage.json> [--earlier <lens-coverage.json>]` finds any changed file
no lens listed. Each such file gets exactly one focused pass on the standard
model, a failed pass is named and adjudication continues, and a delta review
carries forward files an earlier review left unexamined. The lists are the
lenses' own reports, so the check shows a file was reported as examined, not
that it was read. The result is described by `review-fanout.ts`.

Release-readiness lens subagents resolve the same `standard` capability and
pass that exact identifier. `review-fanout.ts readiness` skips those
subagents on an empty or proven small reversible measured diff. The main
conversation still decides GO or NO-GO. Fast-tier models do not run those
lenses.

`diff-scan.ts` marks sensitive surfaces (Data, Contract, Config, Auth, Crypto,
Infra, Dependencies, and User-facing), one-way signals, and lowered quality
bars in a `base...head` diff from paths and changed lines, for TypeScript,
Python, and Java. The `Crypto` surface covers segment-bounded cryptography,
TLS, SSL, PKI, X.509, certificate, KMS, cipher, keygen, and key-exchange paths,
key/certificate file extensions, and cryptographic or post-quantum (ML-KEM,
ML-DSA, SLH-DSA) APIs and algorithm identifiers; it forces full review and
readiness lenses and blocks fast-tier dispatch. Its marks are a floor for
review and release readiness: they can be added to, never removed. `--diff <file>` scans a saved diff.

`forge-comments.ts scope` records resolved, empty, acknowledgement-only,
mention-only, URL-only, and emoji-only notes, and already-applied
suggestions, as outdated. `apply-suggestion` replaces the named span of a
whole-body suggestion fence, including a `:-N+M` range, or writes nothing
and reports `model`.

`generate-tasks.ts` writes `tasks.md` from delta spec scenarios. A spec
without scenarios fails closed.

`record-skip.ts persist` stores each scripted skipped worker under the run id
and refreshes that run's `scorecard.json` and `scorecard.md` in the same call,
printing both the `paths` and the `scorecard` path. The scorecard counts those
skips beside measured usage and never estimates tokens saved. Skip recording
and the scorecard refresh do not depend on `ROUTING_PROFILING`.

`ticket-structure.ts` and `ticket-feasibility.ts` skip the draft assessor and
analyst when the ticket is complete, blocked by an unmerged blocker, oversized, or names
authentication, authorization, secrets, credentials, OAuth, OIDC, JWT, a
data, schema, or database migration, or cryptography, TLS, PKI, X.509, KMS,
cipher, encryption, key exchange, or post-quantum.
When `blockedBy` is non-empty, `ticket-structure.ts` accepts one or more blocker
evidence files: a reconciled run ledger (or coordinator extract from
`blocker-status.ts extract` for isolated workers, whose `## Keys` rows mark
merged blockers `[merged !N]`, `[verified !N]`, or `[retro done]`) or a JSON
map from blocker ref to normalized `ForgeChange` with `state: "merged"`. Any
blocker not proven merged still skips the assessor as `needs_clarification`.
A named sensitive term gives a `needs_human` verdict unless the approvals file
holds an Approvals line for the exact key whose approved text contains
`approach confirmed`; then the verdict is feasible at high complexity and
carries the confirmed approach. `feasibility-approval.ts extract` copies a
key's confirmation lines out of the run ledger for an isolated worker, which
never reads the run ledger itself.

`apply-mechanical-edit.ts` applies a proven TypeScript, JavaScript, Python, Java,
Go, C#, or Kotlin rename, import-only, or format-only unit without a model. Rename
covers a unique Python parameter or local and a unique Java field, and it
moves `From.java` when a unique type matches the listed file name.
Import-only also adds a unique TypeScript, Python, Java, Go, C#, or Kotlin
missing import. Format-only uses
`node_modules/.bin/prettier`, `.venv/bin/ruff` or `venv/bin/ruff`, or
`bin/google-java-format`, `bin/csharpier`, `bin/ktfmt`, `bin/rustfmt`, `bin/php-format`, or `bin/swift-format` when that binary is
inside the repository and names and literals stay identical. A missing binary
keeps a built-in formatter where one exists; C#, Kotlin, Rust, PHP, and Swift stay on the worker
without their wrappers. Go uses its standard-library parser and formatter
helper. Rust is format-only; rename and import-only remain on the worker. PHP is
format-only too: `bin/php-format <file>` reads stdin and writes stdout, and
heredoc or nowdoc stays on the worker. Swift is format-only through
`bin/swift-format format --assume-filename <file>`.
Overloads, attributes, `exec`/`eval`, `serialVersionUID`, extract method, and
a formatter that changes names keep the worker.

`review-packet.ts` writes one Markdown packet holding the work item, every
spec file under the change directory, the diff when given, and the last 6000
characters of each evidence file. Without `--diff` it builds the test writer's
packet; an empty diff file fails, because a review needs the complete diff.

## Runtime capabilities

`runtime-manifest.json`: `process.run`, `agent.dispatch`, `model.inventory`,
`forge.change`, `tracker.item`, `review.publish`, `mutation.guard`,
`usage.read`. The optional `worker.dispatch` capability is listed apart,
because a manifest that omits it stays valid.

The optional `adapter` field names the adapter chosen with
`install.sh --adapter <name>` and is left out when none was chosen.

The optional `profile` field accepts only `read-only`. It marks a host as
read-only even when its mutation guard is enforced. No value can raise a host
to full lifecycle; only a verified mutation guard does that. A reinstall with
`install.sh` or `adapters/sync-hosts.sh` keeps the declaration.

`usage.read` is optional. Cursor, Claude Code, and Codex advertise it with
`available: true`, `mode: "native"`, and `invocation: "scripts/host-usage-reader.ts"`,
reading local session stores read-only and degrading to `source: "unavailable"`
when no unambiguous session token record exists. When it is unavailable, spend
recording falls back to a labelled dispatch estimate, and an `enforce` budget
in `usd` or `tokens` pauses at the next check.

## Worker dispatch

`worker.dispatch` is optional. It tells `auto` how parallel workers are placed.
An available entry carries one `dispatch` mode: `local-worktree` (the host
starts workers in worktrees on the same machine, with no container sandbox) or
`remote-worker` (workers run on other machines). A `remote-worker` entry may
carry `reconciliation: { adapter: <host id> }`. A `worker.dispatch` entry that
is not available counts as absent. `auto` still requires `agent.dispatch`,
because the stage subagents need it on every host.

A host declares the capability in its adapter file, for example
`{ "id": "worker.dispatch", "available": true, "mode": "native", "dispatch": "local-worktree" }`.
A reinstall regenerates `runtime-manifest.json` from the adapter file, so a hand
edit of the installed manifest does not survive it.

```text
bun "$FACTORY_ROOT/scripts/worker-dispatch.ts" check <repoRoot> [<runtime-manifest.json>]
```

The gate prints one JSON decision with `mode` `container-sandbox`,
`local-worktree`, or `remote-worker`. A confirmed usable sandbox wins over a
`local-worktree` declaration. Exit codes: `0` ok, `3` capability refusal, `1`
confirmed sandbox that cannot run (an unreadable manifest also exits `1`, with
a message on stderr only), `2` usage. Exit `3` of the gate is separate from
`sandbox-run.ts check`, where `3` means no sandbox was confirmed.

A reconciliation adapter is verified only when its id is in
`VERIFIED_RECONCILIATION_ADAPTERS` in `scripts/worker-dispatch.ts`. A manifest,
an overlay, or an adapter file can name one and cannot verify it. The set is
empty, so a `remote-worker` declaration always stops the fan-out with
`remote-worker dispatch has no verified remote reconciliation adapter` and
never falls back to serial or local execution.

For host-dispatched workers, `brief-lint.ts check <brief.md> --host-dispatch
[--workers-dir <dir>] [--repo-root <dir>]` also requires a `WORKTREE` and a
`JOURNAL` field (see `skills/delivery/reference/fan-out-brief.md`).

## Forge command

```text
bun "$FACTORY_ROOT/scripts/forge-provider.ts" <operation> \
  [<repoRoot> "$FACTORY_ROOT/runtime-manifest.json"] <input.json>
```

Omit `<repoRoot>` and `"$FACTORY_ROOT/runtime-manifest.json"` when running
inside the target git repository with `FACTORY_ROOT` set (resolving the current
git top-level directory and `FACTORY_ROOT/runtime-manifest.json`, falling back
to `DELIVERY_FACTORY_ROOT` or the script root). Pass both explicit positional
arguments when running outside the target repository. Run `--help [operation]`
for every operation's input shape.

Operations: `find`, `read`, `pipeline`, `files`, `diff`, `commits`, `discussions`,
`anchors`, `approvals`, `create`, `set-draft`, `note`, `reply`, `land`, `failures`, `retry`,
`resolve-thread`, `recent-merged`, `branch-protection`. Also `plan` and `normalize` for session-tool transport. `land`, `retry`, and `resolve-thread` are adapter-only: `plan`
refuses them when no executable adapter is advertised, and `normalize` never accepts them.

`recent-merged` is strictly read-only, takes `{ "limit": 50 }` (default `50`,
max `100`), and returns normalized merged-change records (`ref`, `title`,
`url`, `mergedAt`, `isRevert`, `labels`, `notes`) for cold-start retro mining.

`branch-protection` is strictly read-only, takes `{ "branch"?: "<name>" }`
(defaulting to the repository's default branch), and returns normalized
advisory protection status (`branch`, `accessible`, `protected`,
`directPushRestricted`, `forcePushBlocked`, `requiresReview`, `requiresChecks`,
and optional `note`), degrading gracefully to `accessible: false` when token
scope or repository plan prevents reading protection rules.

`approvals` takes `{ "ref": "<change>" }` and returns who approved the change
and whether every approval rule is met, at the head it read. `land` takes
`ref`, `headRevision`, `kind` (`change` or `archive`), `ticketKey`,
`ledgerPath`, `runContractPath`, `readNoteIds` (the comment ids readiness saw),
and `approved: true`. It returns `decision` `landed`, `wait`, or `stop` with
plain reasons, and exits 0, 3, or 1 to match.

`failures` takes `{ "ref": "<change>", "headRevision": "<sha>" }` and returns
the newest pipeline at that head: its id, status, kind (`merge-train`,
`merge-request`, or `branch`), and each failed job with its forge failure
reason, how many times it has run, and the end of its log. A train pipeline's
`attempt` counts the train pipelines in a row that failed for the head. When
the newest pipeline is not at the head, `pipeline` is `{ "available": false }`.

`retry` takes `ref`, `headRevision`, `ticketKey`, `runContractPath`, and
`approved: true`. It reads `failures` itself and retries only when the run
contract's `ciRetry.infrastructure` is 1, the pipeline failed, every failed job
is known infrastructure and none is a deploy job, and no job (or train) has
already been retried. Train jobs cannot be retried, so a failed train is
re-added to the merge train instead. It returns `decision` `retried` or `stop`
with plain reasons, and exits 0 or 1 to match. An adapter that does not offer
`failures` or `retry` makes the run stop for the operator.

`resolve-thread` takes `ref`, `discussionId`, `headRevision`, `ticketKey`,
`runContractPath`, `evidencePath`, and `approved: true`. It resolves one review
thread only when the frozen run contract sets `autonomy: "permissive"` and
permits `thread-resolve`, the thread was fixed or answered at that head, later
`code-review-max` and `mr-review` passes at that head are ready with no
blocking finding or safety-floor violation, and no person disputed it since.
It returns `decision` `resolved` or `stop` with plain reasons, and exits 0 or 1
to match. Strict runs, the default, always stop. See
`skills/delivery/reference/permissive-autonomy.md`.

`pipeline` takes `{ "revision": "<sha>" }` and returns evidence bound to that
exact revision. Delivery uses normalized pipeline evidence from `read` for the
open change head, then calls `pipeline` for `revisions.merged` after merge.
Evidence for a branch's latest commit or a different revision is not accepted.

## Change publication

```text
bun "$FACTORY_ROOT/scripts/change-publication.ts" reconcile <reconcile-input.json>
```

Execute and its re-entry path run this on every host before they create a
change, so a retry updates the one open change for a ticket branch and never
opens a second. The input holds `sourceBranch`, `find`, the fresh result of the
forge `find` operation, and `registered`. `registered` lists the change refs or
URLs the host already recorded for the branch. A host that opens changes through
its own tool records them; any other host lists none. A leading `#` or `!`, a
trailing slash, and surrounding spaces are ignored when an entry is matched.
Run `--help` for the exact shape.

| Decision | Meaning | Exit |
|----------|---------|------|
| `create` | No open change and no registered change exists for the branch | 0 |
| `update` | One open change exists; push and refresh it, never create. Carries its `ref` and `draft` | 0 |
| `escalate` | More than one open change, or a registered change that is not the open one | 3 |

Input it cannot read or validate exits 1, and a usage error exits 2. The
command never creates a change itself.

## Native pull request tools

Some hosts expose a native pull request tool beside shell and MCP tools. The
mutation guard decides a call to the `ManagePullRequest` tool from its
structured payload, on every protocol, whatever host or server prefix its name
carries. It denies, with the human-owned merge and close reason, a status or
state key other than `open` at any depth, a `set_pr_status` call without a
string status, a merge or close key that is set, an unknown action, an input
that is not an object, and an auto-merge request. It
allows `create_pr`, `update_pr`, `get_ci_status`, and `set_pr_status` with
`open`. A create or update whose title or description credits an AI or tool is
refused as an attribution violation. Words in a description are never read as a
command.

## Pipeline route

```text
bun "$FACTORY_ROOT/scripts/pipeline-route.ts" '<input-json>'
```

The input identifies the change or default-branch phase, exact-revision
pipeline evidence, failure attribution, current fix attempt, maximum attempts,
and whether the repair remains inside the approved scope. The result is one of:

| Action | Meaning |
|--------|---------|
| `proceed` | The exact revision passed |
| `wait` | Evidence is not terminal or is not available yet; subscribe or resume later |
| `fix-forward` | The failure is attributable, in scope, and within budget |
| `escalate` | A human decision or provider action is required |

For an open change, fix-forward updates the existing branch and invalidates
affected gates. For a merged revision, it creates a new reviewed recovery
change. It never retries provider jobs, reverts, or writes to the default
branch.

## Entry routing and workspace resolution

Two scripts run before the conductor's repository checks. They are read-only,
they write no file, and they never clone a repository.

```
scripts/workspace-repos.ts discover <cwd>
scripts/workspace-repos.ts resolve <cwd> [<pick> [<listId>]]
scripts/entry-route.ts "<args>"
```

`discover` prints `state` `repo` (exit 0) when `<cwd>` is a work tree root, or
a subdirectory of one that holds no other repository. It prints `choose` or
`none` (exit 3) with a candidate list (the enclosing work tree first), a
`listId`, and one question when `<cwd>` is not inside a work tree or is a
subdirectory that holds other repositories. It prints `stop` (exit 1) for a
linked work tree whose git directory is gone. It lists repositories up to two levels below `<cwd>`, skips
hidden folders, `node_modules`, `vendor`, `dist`, `build`, and `target`, never
follows symbolic links, and stops at 25. `resolve` takes the operator's number
(with the `listId` that was shown), name, or path, and prints `repo` (exit 0) or
`stop` (exit 1). A usage error exits 2.

`entry-route.ts` maps a short plain-language request onto the arguments of a
Phase 0 entry: `status`, `sessions`, `help`, `doctor`, `review <iid> [KEY]`, or
`ship <iid>`. It prints `route` `canonical`, `natural`, or `prose` (exit 0), or
`clarify` with one question and a list of commands (exit 3). A usage error exits 2
and any internal error exits 1. It never routes
plain language to a stage that changes work, merge, land, or close. Ambiguous
or incomplete input is a `clarify`.

## Structured view exports

```text
bun "$FACTORY_ROOT/scripts/view-export.ts" <status|review|readiness> <repo-root> [--run <id>] [--mr <iid>] [--head <sha>] [--format <json|tsv>]
```

`view-export.ts` prints one JSON snapshot for a visual artifact surface. It
reads the run ledger under `.delivery/runs/` and the pinned artifacts under
`.review/mr-<iid>/<full-head-sha>/`, validates the snapshot against its schema,
and writes no file. Equal files give byte-identical output. Disk files stay the
source of truth; the snapshot is a derived copy. `--format tsv` prints the same
snapshot as a `path` and `value` table. A cell that starts with `=`, `+`, `-`,
`@`, a tab, a carriage return, or a double quote gets a leading apostrophe, and
tabs and line breaks inside a cell are escaped.

| View | Reads | Needs |
|------|-------|-------|
| `status` | The run ledger: title, generation, Keys table, verdict rows, stops | `--run <id>` when more than one ledger exists |
| `review` | `max.md` and `summary.md` for the head, decided by `stage3-readiness.ts` | `--mr <iid>` |
| `readiness` | `readiness.md` for the head: the GO or NO-GO line and its sections. The operator or host saves the brief there, because no workflow writes it. | `--mr <iid>` |

Without `--head`, the expected head is `git rev-parse HEAD` in `<repo-root>`.
The `path` of each evidence item is its default location under the repository root, even when `DELIVERY_STATE_ROOT` moves the state root.
Each evidence item is `current`, `missing`, `stale` (pinned for another head or
stamped with another commit), or `malformed` (no valid marker or verdict line,
a symbolic link, or a file over 1 MiB). A verdict or decision is filled only
from current evidence and is `null` otherwise; the export never reads a
conductor-written ledger row as review evidence. Free text that looks like it
carries a secret is replaced by `[withheld: may carry a secret]`.

| Exit | Meaning |
|------|---------|
| 0 | A snapshot was printed and every evidence item is current |
| 3 | A snapshot was printed and at least one item is missing, stale, or malformed |
| 1 | Unusable input (no ledger, several ledgers, a bad head or merge request number): nothing on standard output, the reason on standard error |

How a surface should present the snapshot is in
`skills/delivery/reference/artifact-views.md`. The localhost session monitor is
a separate tool and is not changed by it.

## Decision-trail audit

```text
bun "$FACTORY_ROOT/scripts/decision-trail-audit.ts" check <ledger.md> <transcript.json> [--json]
bun "$FACTORY_ROOT/scripts/decision-trail-audit.ts" attention-plan <worker-model> <inventory.json> [--auditor <model>]
bun "$FACTORY_ROOT/scripts/decision-trail-audit.ts" attention <ledger.md> <transcript.json> <worker-model> <inventory.json> [--auditor <model>] [--tsv-pointer <text>]
bun "$FACTORY_ROOT/scripts/decision-trail-audit.ts" append-superseding <root> <id> <expected-generation> <transcript.json> [--host <host>] [--model <model>] [--manifest <runtime-manifest.json>]
```

`check` compares the ledger Decisions and Verdicts with the tool calls in an
exported transcript (exit 0 when they agree, 3 when they differ).
`append-superseding` records each new discrepancy as a `superseding audit:`
Decisions line and never edits an earlier line. `attention-plan` chooses a fast
or standard auditor model from a different family than the worker and fails
closed (exit 3) when it cannot. `attention` prints the `### Attention` section
for the handback. See `skills/delivery/reference/ledger-extensions.md`.

## Agent session monitor

```text
/delivery monitor [--port <port>]
bun "$FACTORY_ROOT/scripts/monitor-server.ts" [repo-root] [--state-root <path>] [--port <port>]
```

`/delivery monitor` is a read-only conductor entry that validates an optional
unprivileged port (`1024` to `65535`, default `4319`), rejects any `--host`
flag, and routes to `scripts/monitor-server.ts` bound strictly to `127.0.0.1`.
It runs without `/delivery init`, `.delivery/work-items.json`, a run ledger, or
an enforced `mutation.guard`, and never writes under `.delivery/runs/`,
`.delivery/workers/`, or `.delivery/packets/`.

HTTP endpoints and loopback security:

- `GET /` serves the dark dashboard HTML with strict CSP
  (`default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'`),
  `X-Content-Type-Options: nosniff`, and DOM-only `textContent` rendering.
- `GET /api/sessions` returns the normalized `MonitorSnapshot` JSON with
  `Cache-Control: no-store` and optional `?provider=`, `?runtime=`, and
  `?runId=` filters while preserving top-level provider statuses.
- `POST /api/sessions/:id/kill`, `POST /api/sessions/kill-all` (`{ targetIds }`),
  and `POST /api/emergency-stop` enforce `Content-Type: application/json` (HTTP
  `415` otherwise) and loopback `Origin` (`http://127.0.0.1[:<port>]`, HTTP
  `403` otherwise).
- Every route rejects non-`127.0.0.1` `Host` headers with HTTP `403` to block
  DNS rebinding, and `startMonitorServer` fails closed on any non-`127.0.0.1`
  bind host.

Built-in providers (`defaultProviders()`):

| Provider | Runtime | Data source / env overrides | Capabilities (`canKill`, `hasTokens`, `hasLiveActivity`) |
|----------|---------|-----------------------------|----------------------------------------------------------|
| `delivery` | `local` | `DELIVERY_STATE_ROOT` or `<repoRoot>/.delivery` (`workers/`, `runs/`, `.spend.json`) | `canKill` for active/idle workers with valid `.delivery/sandbox.json`; `hasTokens` on single-worker token-unit runs; `hasLiveActivity` when journal exists |
| `cursor-cloud` | `cloud` | Cursor Cloud Agents API (`CURSOR_API_KEY`; `absent` without network call when unset) | `canKill` for active/idle agents (remote API stop; keys scrubbed from all messages); `hasTokens` when reported; `hasLiveActivity: true` |
| `claude-code` | `local` | `<CLAUDE_CONFIG_DIR or ~/.claude>/sessions/*.json` and project JSONL transcripts (live PIDs only) | `canKill` for live stoppable PIDs (process-tree stop); `hasTokens` deduplicated by `message.id` across main + subagent transcripts; `hasLiveActivity` when transcript activity exists |
| `claude-desktop` | `desktop` | `CLAUDE_DESKTOP_DIR` or platform default (`claude-code-sessions`, `local-agent-mode-sessions`, `remote-session-spaces.json`) | `canKill: false` (read-only); `hasTokens` when audit/transcript usage exists; `hasLiveActivity: true` |
| `codex-cli` | `local` | Live `codex` processes matched to `<CODEX_HOME or ~/.codex>/sessions` rollout logs (incremental cached reads) | `canKill` for live matched safe PIDs (process-tree stop); `hasTokens` monotonic across compactions; `hasLiveActivity: true` |
| `cursor-cli` | `local` | Live `agent` / `cursor-agent` processes matched to read-only `~/.cursor/chats/` `store.db` and `~/.cursor/projects/` transcripts | `canKill` for live stoppable PIDs (refusing self, ancestors, monitor pgid); `hasTokens` when recorded; `hasLiveActivity` when store/transcript activity exists |
| `cursor-ide` | `ide` | `CURSOR_IDE_USER_DIR` or platform default `globalStorage/state.vscdb` and `workspaceStorage/*/state.vscdb` (zero-write ephemeral snapshot for WAL/locked DBs) | `canKill: false` (read-only); `hasTokens` when composer context tokens exist; `hasLiveActivity: true` |

## Local stdio MCP server

```text
delivery mcp [--repo <root>] [--manifest <runtime-manifest.json>]
bun "$FACTORY_ROOT/scripts/delivery-mcp.ts" [--repo <root>] [--manifest <runtime-manifest.json>]
```

`delivery mcp` starts a zero-network newline-delimited JSON-RPC 2.0 MCP server
over `stdin`/`stdout` supporting `initialize`, `notifications/initialized`,
`ping`, `tools/list`, and `tools/call`. It exposes seven strictly validated
tools: `delivery_doctor`, `delivery_step`, `delivery_test_gate`,
`delivery_diff_scan`, `delivery_forge_op`, `delivery_work_item_op`, and
`delivery_sessions`. Every mutating call checks `mutation.guard` enforcement
against `runtime-manifest.json` and requires `approved: true` (unless `dryRun:
true` on forge mutations); forbidden human-owned operations (`merge`, `close`,
`delete`, `approve`, `resolve`, `cancel`, `transition`) are rejected
fail-closed; `delivery_test_gate` enforces argv arrays and refuses shell
strings; note publication enforces the `.review/` note-jail; and every response
and error is scrubbed through `output-scrub.ts` with oversized payloads
persisted under `.review/mcp-outputs/`.

## Session tools

`/delivery doctor` writes `.delivery/runtime/mcp-inventory.<host>.json` (or
legacy `.delivery/runtime/mcp-inventory.json` when no host adapter is set) from
the host tools visible in the current session. Each host keeps its own cache so
switching between hosts never reuses another host's tools. A later run reuses it
while `mcp-inventory.ts fresh` exits 0, and records it again when a planned host
tool turns out to be missing or unauthenticated. `mcp-route.ts` maps those tools
onto the portable forge and work-item operations. Authenticated session tools do
not need the matching CLI binary or env token for the operations they cover.

Never call a host tool that merges, closes, approves, deletes, resolves a
thread, or transitions work-item status.

## Work-item command

```text
bun "$FACTORY_ROOT/scripts/work-item-provider.ts" \
  <list|read|create|link|note|statuses|transition> \
  [<repoRoot> "$FACTORY_ROOT/runtime-manifest.json"] [input.json]
```

Omit `<repoRoot>` and `"$FACTORY_ROOT/runtime-manifest.json"` inside the target
git repository to resolve both paths automatically using the same rules as
`forge-provider.ts`, or pass both positional arguments explicitly. Run
`--help [operation]` for every operation's input shape.

## Board status

```text
bun "$FACTORY_ROOT/scripts/board-status.ts" propose <repoRoot> "$FACTORY_ROOT/runtime-manifest.json" <work-item-key>
bun "$FACTORY_ROOT/scripts/board-status.ts" confirm <repoRoot> <board-map.json>
bun "$FACTORY_ROOT/scripts/board-status.ts" sync <repoRoot> "$FACTORY_ROOT/runtime-manifest.json" <work-item-key> <ready|in-progress|in-review|done>
```

`/delivery init` proposes a map from the board's columns to the four
delivery phases and confirms it with the operator. Draft syncs `ready`,
execute syncs `in-progress` and then `in-review`, and post-merge verify
syncs `done` after a verified deploy. A sync only moves a ticket forward, to
a column the confirmed map names. It skips, and the stage continues, when
there is no map, the board changed, or the ticket is already there or
further along. Closing, reopening, and backwards moves stay with people.

## Worker worktree files

```text
bun "$FACTORY_ROOT/scripts/worktree-files.ts" propose <repoRoot>
bun "$FACTORY_ROOT/scripts/worktree-files.ts" confirm <repoRoot> <worktree-files.json>
bun "$FACTORY_ROOT/scripts/worktree-files.ts" copy <repoRoot> <worktree-path>
bun "$FACTORY_ROOT/scripts/worktree-close.ts" <worktree-path> [--dry-run]
bun "$FACTORY_ROOT/scripts/worktree-fleet.ts" <repoRoot> [--apply] [--dispatch <dispatch.json>] [--sessions <sessions.json>] [--base <ref>]
bun "$FACTORY_ROOT/scripts/worker-watch.ts" <workers-dir> <dispatch.json>
bun "$FACTORY_ROOT/scripts/idle-recovery.ts" check <repoRoot> <runId> <KEY> <find-result.json> [--worktree <path>] [--dispatch <dispatch.json>]
bun "$FACTORY_ROOT/scripts/idle-recovery.ts" apply <repoRoot> <runId> <expected-generation> <KEY> <find-result.json> --who <who> --words <words> [--worktree <path>] [--dispatch <dispatch.json>]
```

`/delivery init` proposes the local files git ignores (for example `.env`)
and saves only the exact paths the operator confirms. Each must be a regular
file inside the repository that git ignores and does not track, no larger than
1 MiB, and not a symbolic link. When auto creates a worker's worktree, `copy`
places those files in it, and stops that key without writing anything if one
is missing or already present. `worktree-close.ts` removes a worker's
worktree only when nothing is uncommitted or untracked and its last commit is
on a remote branch; otherwise it keeps the folder and says why.
`worktree-fleet.ts` audits every linked worktree (dry run by default, `--apply`
to close) and hands only clean, merged worktrees with no active session or
live worker to `worktree-close.ts`. It is operator-run; the monitor never
invokes it.
`worker-watch.ts` reports each dispatched worker as active or idle from its
journal's last write and exits 3 when any is idle. For an idle worker,
`idle-reconcile.ts <KEY> <journal.md> <find-result.json> [green-gate.json...]`
exits 0 with the change to keep when exactly one open change exists for the
key and its head appears in the journal or under a passing green gate, and 3
otherwise. A worker is
finished when its journal row ends in a terminal status (`[go !N]`,
`[stopped: <reason>]`, or a later one) whatever its idle time; it exits 4
when none is idle but one is finished. When an idle worker stopped as
`[stopped: worker idle]` with no open change and preserved worktree or spec
artifacts, `idle-recovery.ts check` (also available as `delivery recover-idle check`)
verifies fail-closed that no worker is active, no open change exists, the kept
worktree belongs to the repository, and any saved red-gate test hashes still
match the worktree, then reports `resumeFrom` (`implement`, `red-gate`, or
`execute-fresh`). After explicit non-canned operator confirmation,
`idle-recovery.ts apply` (or `delivery recover-idle apply`) records the
Approvals line and atomically transitions `[stopped: worker idle]` to
`[executing]` via compare-and-swap (exit 4 on stale generation, exit 3 on
failed precondition or non-idle stop). Failed-stage `[stopped: <reason>]` keys
never unlock through this command.

## Worker sandbox

```text
bun "$FACTORY_ROOT/scripts/sandbox-run.ts" confirm <repoRoot> <sandbox.json>
bun "$FACTORY_ROOT/scripts/sandbox-run.ts" check <repoRoot>
bun "$FACTORY_ROOT/scripts/sandbox-run.ts" run <repoRoot> <worktree-path> <state-root> <run-id> <KEY> [--dry-run]
bun "$FACTORY_ROOT/scripts/sandbox-run.ts" stop <repoRoot> <run-id> <KEY>
bun "$FACTORY_ROOT/scripts/sandbox-run.ts" reap <repoRoot> <run-id>
```

The sandbox is optional. `/delivery init` saves `.delivery/sandbox.json` only
when the operator approves it: `engine` (`docker` or `podman`), a local
`image`, `network` (`none` or `open`), `env` (variable names passed through
from the coordinator, at most 50), `setup` (up to 20 argument lists run inside
the container before the worker), `worker` (an argument list that names the
ticket with `{key}`), and `approval`. `check` exits 0 when the engine is on
PATH and the image is present, 3 when no sandbox was confirmed, and 1 when a
confirmed sandbox cannot run; auto stops the fan-out on 1 rather than running
workers unsandboxed.

Every container carries the labels `delivery.run` and `delivery.key`. A
coordinator that dies leaves its workers' containers behind; `/delivery
doctor` lists any that remain, naming their run, and `reap` removes every
container labelled with that run. It exits 1 when the engine refuses to remove
one. Unlabelled containers are never touched.

`factory/scripts/sandbox-engine.test.ts` proves `reap` and the doctor listing
against a real engine when docker or podman and a local busybox or alpine image
are present, and is skipped with that reason otherwise. The `sandbox-engine` CI
job runs it against a Docker service with `DELIVERY_SANDBOX_ENGINE_TEST=required`,
so there a missing engine fails.

`run` starts one container per worker, named `delivery-<run-id>-<key>`. It
mounts the worktree and its git data read-write, the state root read-only, the
run's journal folder read-write, and the pack read-only. Inside the git data,
the shared `config`, `hooks`, and `info`, the worktree's `.git` pointer file,
and its own `commondir`, `gitdir`, and `config.worktree` are mounted read-only,
so a worker can commit but cannot plant an fsmonitor program, a hook, or a
redirect that git on the host would follow. Every git command the pack's
scripts run on a worker's worktree passes `-c core.fsmonitor=false -c
core.hooksPath=/dev/null`. `worktree-close.ts` keeps a worktree that has its
own non-empty `config.worktree` and refuses one whose git directory is outside
the repository's `worktrees` folder. It drops every Linux
capability, forbids privilege escalation, runs as the coordinator's user, and
turns networking off unless the config says `open`. The worker's commits stay
in its worktree; nothing else is copied back. The container is removed when
the worker ends, whatever its exit code. `--dry-run` prints the engine
commands instead. `stop` removes the container, which ends an idle worker's
processes. Limiting network access to listed hosts is not supported: a worker
that needs a model or forge API needs `open`.

## Provider credentials and overrides

| Provider | Credentials | Identity overrides |
|----------|-------------|--------------------|
| GitHub | `GITHUB_TOKEN`, `GH_TOKEN`, `GH_TOKEN_FILE`, `~/github-token`, or authenticated `gh auth status` | `GH_HOST` / `GITHUB_HOST`, `GH_REPO` / `GITHUB_REPOSITORY` |
| GitLab | `GITLAB_TOKEN`, `GL_TOKEN_FILE`, `~/gitlab-token`, or authenticated `glab auth status` | `GL_HOST`, `GL_PROJECT` |
| Jira | `JIRA_SITE`, email+token or token file | Project key per repository: `delivery-init.ts --work-items jira --setting project=<KEY>`; MCP transport also records `--setting site=<url>` for `cloudId`. Board moves need `--setting board=<board-id>`. Placement: `--setting assignee=<me, none, or account id>` and `--setting sprint=<active, next, none, or sprint id>` (see `providers/jira/README.md`) |

Legacy `~/token` is no longer shared by GitHub and GitLab. If `~/token` exists,
`doctor.ts` emits a non-secret migration notice pointing to `~/github-token` or
`~/gitlab-token`.

## Constitution and run contracts

[`skills/delivery/SDLC-CONSTITUTION.md`](../skills/delivery/SDLC-CONSTITUTION.md)
is the short policy kernel for the whole lifecycle. Its machine-readable
companion,
[`sdlc-constitution.json`](../skills/delivery/sdlc-constitution.json), maps
each commandment to a schema, gate, state-machine transition, contract test, or
explicit judgement boundary. Every stage loads the same version.

The constitution has highest precedence. The remaining order is the delivery
conductor, auto workflow, ledger contract, current stage spec, and stage skill.
Historical workflow notes are non-actionable.

Humans own approving each change and every merge outside the land gate in
`/delivery auto`, tracker close (closing, reopening, deleting, or moving a
ticket backwards), release-risk acceptance, failed-gate override, and every
live-skill install or rollback.

When the final groomed plan is approved, delivery writes
`.delivery/runs/<id>.run-contract.json`. To change scope, create a new plan
version that names the previous contract hash, explains the reason and affected
invariant, and records a new explicit approval. For the constitution-only
runtime and CI check, run:

```bash
bun "$FACTORY_ROOT/scripts/sdlc-constitution.ts" preflight
```

## Capability prerequisites

A host can run this pack when it can load skills from the installed directory,
read and write `.delivery/` and `.review/` in the target repository, run
subprocesses for deterministic gates, enforce a mutation boundary (`read-only`
or `full-lifecycle` profile), dispatch isolated mutating workers
(`worker.dispatch`), confirm a repository work-item provider, and call forge
operations through `scripts/forge-provider.ts` (or recorded session tools).

## Layout

```text
docs/                      # operator guides (start at docs/README.md)
skills/                    # generic skills any capable host can load
skills/<name>/reference/   # detail a skill reads only when its pointer's case applies
skills/delivery/SDLC-CONSTITUTION.md  # policy kernel loaded by every stage
factory/                   # gate scripts and subagent prompts
factory/model-catalogue.json  # capability tiers to exact advertised models
adapters/                  # optional runtime integrations and compatibility
providers/                 # optional forge, work-item, review, and spec tools
```

## Artifacts (gitignored in the target repo)

| Path | Holds |
|------|-------|
| `.delivery/work-items.json` | Confirmed work-item provider and its per-repository settings |
| `.delivery/work-items/` | Local-files items |
| `.delivery/board-status.json` | Operator-confirmed map from board columns to delivery phases |
| `.delivery/worktree-files.json` | Operator-confirmed local files copied into each worker worktree |
| `.delivery/sandbox.json` | Operator-confirmed container settings for parallel workers |
| `.delivery/runs/` | Ledgers, run contracts, retros |
| `.delivery/workers/` | Parallel worker journals |
| `.delivery/routing/` | Model inventory and scorecards |
| `.delivery/candidates/`, `.delivery/versions/` | Skill improvement |
| `.review/` | Gates, diffs, verdicts, draft notes, and held-out samples |

Version-controlled target-repo policy files (not gitignored) live at `REVIEW.md`,
`.delivery/zones`, and `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`.

## Doctor

`bun "$FACTORY_ROOT/scripts/doctor.ts"` exits 0 when **read-only lifecycle**
checks pass. An incompatible Bun version (`<1.4.2` or `>=2.0.0`), an unverified
mutation hook, and active run-contract constitution skew do not fail that exit.
Full lifecycle is a separate verdict: compatible Bun (`>=1.4.2 <2.0.0` on
operator machines; CI remains pinned to `1.4.2`), a verified denial hook, and
no constitution skew against active `.delivery/runs/*.run-contract.json` files.
Optional provider and OpenSpec gaps do not fail read-only readiness. Init
reprints only unresolved checks after it writes configuration; pass `--quick`
to `delivery-init.ts` for single-confirmation initialization that skips
optional placement, board-map, worktree-file, and sandbox prompts.

Doctor names one **host profile**. A host is `full-lifecycle` when its mutation
guard check passes and its manifest does not declare `read-only`. Every other
host is `read-only`. A `read-only` host is a ready host, not a broken install:
the `Host profile` check lists the read-only stages it can run, and the verdict
says that mutating stages need a full-lifecycle host. The mutation guard check
and its adapter remedies are unchanged. Doctor also verifies the live hook, but
stage gating reads only the manifest. When the manifest declares an enforced
guard and the live hook is missing, doctor reports `read-only`, the `Host
profile` item needs setup, and stage gating still allows mutating stages until
the `Mutation guard` item passes.

`bun "$FACTORY_ROOT/scripts/stage-gating.ts" <stage> <runtime-manifest.json>
[resume-arg...]` applies the same profile. It allows every read-only stage on a
`read-only` host. For a mutating stage it exits 1 with the usual JSON line on
standard output and prints a handoff brief on standard error: the exact resume
command (for example `/delivery execute ABC-1`) to paste on a full-lifecycle
host, the doctor command that confirms that host's profile, and the stages that
still run here. A resume argument is printed only when the stage's entry accepts it: one
key or id of letters, digits, `.`, `_`, and `-` for `draft`, `execute`, and
`address-comments`; letters, digits, and `-` for `archive`; lowercase letters,
digits, and `-` for `improve-apply` and `improve-rollback`; safe tokens for
`auto` and `land`; none for `init`. Any other argument is left out and the
brief shows the placeholder, and an allowed stage ignores resume arguments.

## Target-repo project skills (`scripts/project-skills.ts`)

Target repositories can carry three portable, version-controlled skills under
`.agents/skills/`:

- `.agents/skills/design-principles/SKILL.md`: Priority ladder, non-negotiable
  invariants, explicit anti-patterns, reversible vs. irreversible autonomous
  decision gate, and a 30-day calibration loop.
- `.agents/skills/project-goals/SKILL.md`: North-star metric, explicit
  non-goals, subsystem scorecards (`Subsystem | Target Metric | Pass Bar | Eval Command`),
  observable-done contract, zero-regression gate, and autonomy unlock threshold.
- `.agents/skills/empirical-research/SKILL.md`: Pre-commitment proof loop
  against standing skills using live primary sources, scratch-directory spikes,
  `[UNVERIFIED]` tagging, max-6-line `SHIP` / `REJECT` / `SPIKE MORE` decision
  memos, and 1-line patch proposals back to `/design-principles` or
  `/project-goals`.

Commands:

```bash
bun "$FACTORY_ROOT/scripts/project-skills.ts" discover [repo-root]
bun "$FACTORY_ROOT/scripts/project-skills.ts" scaffold [repo-root] --confirm [--skills <list>] [--force]
bun "$FACTORY_ROOT/scripts/project-skills.ts" check [repo-root]
bun "$FACTORY_ROOT/scripts/project-skills.ts" check-memo <memo-path>
bun "$FACTORY_ROOT/scripts/project-skills.ts" load-default <repo-root> [--default-branch <ref>] [--head <ref>] [--max-bytes <n>]
bun "$FACTORY_ROOT/scripts/project-skills.ts" format-default <repo-root> [--default-branch <ref>] [--head <ref>] [--max-bytes <n>]
```

`delivery-init.ts` reports target-repo project skill status automatically and
supports opt-in `--scaffold-project-skills [list] --confirm-project-skills`
(plus `--force-project-skills`). `check` exits `0` when all three skills are
present, valid, and calibrated (no unfilled template placeholders), `3` when
missing or still uncalibrated, and `1` fail-closed on symlinks or malformed
frontmatter/sections. `load-default` and `format-default` read
`/design-principles` and `/project-goals` strictly from the repository's default
branch (ignoring feature-branch and working-tree edits, refusing symlinked or
binary blobs) so downstream stages enforce tamper-resistant standing rules.
`/delivery research <idea>` runs the read-only `workflows/empirical-research.md`
loop without requiring `/delivery init` or an enforced mutation guard. Across
the SDLC, `discovery.md` and `groom/SKILL.md` consult calibrated project skills
during shaping; `draft`, `approach-challenger`, `execute`, `holdout-reviewer`,
`code-review-max`, `mr-review`, `release-readiness.md`, and
`post-merge-verify.md` load default-branch project skills via `load-default` /
`format-default`; and `retro.md` proposes 1-line calibration or pruning patches
as proposal text only.

