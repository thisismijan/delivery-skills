# Fan-out brief

Read this when work moves to another worktree, worker, or person, including
each ready-now key that auto or the full-epic path fans out.

One brief per ready-now key. A brief missing a field is not emitted; say which
field is missing instead. Before you emit, run the brief lint:

```
bun "${FACTORY_ROOT}/scripts/brief-lint.ts" check <brief.md>
```

A non-zero exit means the brief is not emitted. CONTEXT is pointer-only:
paths, URLs, or short labels. Do not paste log bodies or fenced dumps.

```
KEY         <WORK-ITEM-KEY> — <title>
GOAL        one sentence, the outcome
SCOPE       what is in, what is explicitly out
RULED-OUT   what this brief already excludes
CONTEXT     paths or URLs to the ledger, OpenSpec change, ADRs, blockers' MRs
ACCEPTANCE  how the operator will know it is done
VERIFY      the gates that must pass and where the evidence will be
FORBIDDEN   merge, work-item transitions, work outside SCOPE
START       git worktree add --detach <path> <full-base-sha> && cd <path> && /delivery <KEY>
```

Under `auto`, `START` ends with `/delivery auto <KEY>` instead.

## Host-dispatched workers

When the dispatch gate (`reference/auto-fan-out.md`) reports `hostDispatch`,
the host starts the worker itself, so add two one-line fields after `START`:

```
WORKTREE    <absolute path of the worker's worktree>
JOURNAL     <state-root>/workers/<run-id>/<KEY>.md
```

Both paths are absolute and normalized, and may hold spaces. Lint the brief
with the host-dispatch option and the two pins:

```
bun "${FACTORY_ROOT}/scripts/brief-lint.ts" check <brief.md> --host-dispatch --workers-dir <state-root>/workers/<run-id> --repo-root <repoRoot>
```

`--workers-dir` makes `JOURNAL` exactly `<workers-dir>/<KEY>.md`, the file the
watch reads. `--repo-root` refuses a worktree that is the primary checkout. A
pin without `--host-dispatch` is a usage error. Without the option, the two
fields are optional and are not judged.

## Advisory worker returns

A research or diagnosis worker returns `{ summary, facts, evidencePaths,
truncated }`. Keep `summary` to 2 KiB or less and the whole JSON to 8 KiB or
less. Write overflow to a file, list its path in `evidencePaths`, and set
`truncated` to true. A truncated return with no path is incomplete. See
`orchestration.md`.
