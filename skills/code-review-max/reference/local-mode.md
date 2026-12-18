# Local mode (`--local` and `<base>..<head>`)

Use this reference when `/code-review-max` receives `--local` (staged, unstaged, and non-ignored untracked working-tree changes against `HEAD`) or `<base>..<head>` (a local git commit range). Local mode requires no forge provider, no credentials, and no network access.

## Preconditions

Stop at the first failure:

1. Never call `scripts/forge-provider.ts` in local mode.
2. Freeze an immutable diff snapshot under `<repoRoot>/.review/local/<slug>/` with `local-review.ts`:
   - For `--local`:
     ```
     bun "${FACTORY_ROOT}/scripts/local-review.ts" snapshot "<repoRoot>" --local
     ```
   - For `<base>..<head>`:
     ```
     bun "${FACTORY_ROOT}/scripts/local-review.ts" snapshot "<repoRoot>" --range "<base>..<head>"
     ```
   A non-zero exit (invalid ref, option-like ref such as `--output=...`, missing repository, or oversized diff) stops the review immediately.
3. Read the printed JSON (`mode`, `empty`, `slug`, `digest`, `baseSha`, `headSha`, `paths`, `binary`, `patchPath`, `snapshotPath`, `marker`).
   - When `empty` is `true`, report `No reviewable local changes.` and stop without dispatching lenses.
   - Otherwise set `<dir>` to `.review/local/<slug>` and `<patch>` to `<dir>/diff.patch`.

State: `Reviewing local <slug> (digest <first-12-hex>).`

## Build the review brief

Persist the immutable brief at `<dir>/brief.md`:

- Target `<slug>`, mode (`local` or `range`), `baseSha` and `headSha` when present, and full SHA-256 `digest`.
- Requirement context: if an active OpenSpec change or work-item file in the repository matches this work, quote its requirements with their path; otherwise state that no external ticket is pinned and review against repository rules and code invariants.
- Changed paths: take the exact list from:
  ```
  bun "${FACTORY_ROOT}/scripts/review-fanout.ts" paths --patch "<patch>"
  ```
  Copy `paths` unchanged and name each `binary` path as not read as text. A non-zero exit stops the review.
- Repository rules and local check/test commands. Load default-branch `REVIEW.md` with `bun "${FACTORY_ROOT}/scripts/review-rules.ts" load "<repoRoot>"` and embed `review-rules.ts format "<repoRoot>"` in `brief.md` when `present` is `true` (default-branch only; ignore branch and working-tree edits; missing `REVIEW.md` is not an error; a non-zero exit stops the review).
- Instructions to inspect callers, schemas, configuration, or tests needed to verify a claim.
- The severity and evidence rules from `SKILL.md` and `reference/lenses.md` at its real path.

Give every lens `<dir>/brief.md` and the frozen `<patch>`, never the live working tree. Edits saved after snapshotting do not change the review target.

## Parallel review and coverage

1. Resolve `standard` and `second-family` models with `model-catalogue.ts` (same as `SKILL.md`).
2. Measure reviewable files and lines from the frozen patch:
   ```
   bun "${FACTORY_ROOT}/scripts/review-fanout.ts" measure --patch "<patch>"
   ```
3. Scan surfaces, one-way signals, lowered-bar hits, and `.delivery/zones` from the frozen patch:
   ```
   bun "${FACTORY_ROOT}/scripts/diff-scan.ts" --patch "<patch>" --repo "<repoRoot>"
   ```
   Its `surfaces` are a floor: add a surface you can prove, never remove a scanned one. Copy every `zones.red` path into `redZones` (runs all four lenses) and note `zones.yellow` in the summary.
4. Write `<dir>/review-fanout-input.json` and run:
   ```
   bun "${FACTORY_ROOT}/scripts/review-fanout.ts" "<dir>/review-fanout-input.json"
   ```
   Persist the authoritative `lenses` plan. A non-zero exit stops the review.
5. Dispatch one fresh read-only subagent per planned lens in one parallel batch with `<dir>/brief.md` and `<patch>`, bounded command output, and the `Examined files:` contract.
6. Write `<dir>/lens-coverage-input.json` (scope `full`, `plannedLenses`, `reports`) and run:
   ```
   bun "${FACTORY_ROOT}/scripts/review-fanout.ts" coverage --patch "<patch>" "<dir>/lens-coverage-input.json" "<dir>/lens-coverage.json"
   ```
   Follow **Coverage repair** in `reference/edge-cases.md` on a report refusal and `reference/focused-pass.md` for any `needsFocusedPass` files, passing `--patch "<patch>"` on resume.

## Adjudication

Local mode skips forge-scoped `review-memory.ts` (`filter` / `record`). Write every lens and focused-pass candidate's `id` and `severity` to `<dir>/lens-candidates.json` and run:
```
bun "${FACTORY_ROOT}/scripts/review-fanout.ts" adjudication "<dir>/lens-candidates.json"
```
Follow the returned `mode` (`none`, `standard`, or `main`), the verification steps (1 to 9), the severity impact rules in `SKILL.md`, and **Variant search** in `reference/edge-cases.md` for Medium-or-higher findings.

## Output and stamp isolation

Write the complete review to `<dir>/max.md`, ending with the mandatory local marker:

```markdown
## Code review max — local (<slug>)

**Digest:** `<sha256>`
**Verdict:** <BLOCK | PASS>

### Findings

...

### Verification

- <focused commands run and outcomes>

### Lens models

- <reason printed by second-family>
- <lens>: <exact model identifier>

### Coverage

- <n> of <m> changed files were reported as examined by at least one lens.

<!-- code-review-max:local=<slug> digest=<sha256> -->
```

## Hard isolation rules

- A `<!-- code-review-max:local=<slug> digest=<sha256> -->` stamp is strictly local and can NEVER satisfy `/mr-review`, Stage 3 readiness (`stage3-readiness.ts`), or Stage 4 release readiness for a forge change.
- Never emit `<!-- code-review-max:mr=... -->` in local mode.
- Never modify working-tree files, commit, push, or publish findings to a forge or tracker.
