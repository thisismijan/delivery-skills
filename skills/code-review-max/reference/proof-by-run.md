# Proof-by-run adversarial pass

Read this when the fan-out plan carries `proofByRun` with `enabled: true`.

This pass is opt-in. It never replaces a lens and never runs by default. A
plan with no `proofByRun` field, or with `enabled: false`, runs the normal
review with no extra worktree.

## Opt in

Set `"proofByRunOptIn": true` in `review-fanout-input.json` only when the
operator asks for it. The pass is enabled only when the change also has one
high-risk trigger: the `max` level, a red zone, or a surface among Auth, Crypto,
Data, and Contract. Check a plan on its own with:
```
bun "${FACTORY_ROOT}/scripts/proof-by-run.ts" plan <input.json>
```
`--help` prints the input shape.

## Candidates

Every adversarial candidate from this pass carries a repro command that shows
the claimed failure. The command must be one bounded, repo-local line that
names a relative test, script, or source path, for example
`bun test tests/auth/session.test.ts -t 'expired token'`. Check it with:
```
bun "${FACTORY_ROOT}/scripts/proof-by-run.ts" validate-command "<command>"
```
Exit 0 accepts it; exit 3 refuses it and prints the reasons.

The validator refuses:

- Live probing: a URL to a host that is not loopback, a bare external host,
  remote shells, infrastructure and cloud command lines, database clients
  without an explicit loopback host, network git commands, publishing, and any
  flag or variable that selects a `prod` or `staging` environment.
- Destructive commands: `git push`, `git reset --hard`, `git clean`, a
  recursive `rm`, and commands that change the system.
- Escapes: absolute paths other than `/dev/null`, `~`, `..` segments,
  `git -C`, shell expansion, `sh -c`, and `eval`.
- Unbounded runs: background jobs, watch or follow modes.
- A command with no repo-local target.

## Run

Run each accepted command in a fresh detached worktree of the pinned head,
outside the primary checkout, never in it. Bound the output (for example
`| head -c 8000`) and record the exit code, the output, and whether the output
shows the claimed failure. Remove the worktree afterwards.

Never probe a live external environment, during this pass or for a
needs-validation item. A claim that only a live environment can settle stays a
needs-validation item under `reference/needs-validation.md`.

## Adjudicate

Write each candidate as JSON with `id`, `title`, `severity`, `path`,
`reproCommand`, `worktreePath`, `repoRoot`, `observedExitCode`,
`observedOutput`, `expectedFailureObserved`, and `probedLiveEnv`, then run:
```
bun "${FACTORY_ROOT}/scripts/proof-by-run.ts" adjudicate <candidate.json>
```
The returned `verdict` is authoritative:

- `verified-blocking`: the command passed validation, ran in an isolated
  worktree, did not probe a live environment, and showed the claimed failure
  with output left after scrubbing. Report it as a finding at its severity,
  citing the command and the scrubbed output under **Evidence**.
- `verified-nonblocking`: the same, for a Low candidate. It does not block.
- `unverified-downgraded`: the command ran but did not show the failure, or
  left no output. Treat it as Low at most, or drop it under step 7.
- `rejected`: the command failed validation, probed a live environment, or ran
  in the primary checkout, a symlink, or a path inside or around it. Drop it.

A malformed candidate exits 1. Never write `verified-blocking` by hand, and
never rerun a rejected candidate against a live environment to rescue it.
