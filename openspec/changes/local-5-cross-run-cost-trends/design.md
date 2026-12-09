# Design

## Context

See proposal.md. `reviewCosts` already turns one ledger into per-key review
rounds, green gate runs, and measured usage, and `summarizePapercuts` counts
papercuts. Trends reuse those, so the cross-run numbers cannot disagree with
the single-run review.

## Goals / Non-Goals

**Goals:** a read-only, chronological view of review rounds, repairs,
papercuts, and measured cost per ticket across the ledgers in one state root,
with honest handling of unmeasured, empty, single, and unreadable states.

**Non-Goals:** changing the single-run output, mutating ledgers, estimating
tokens, and creating work items or improvement candidates from a trend.

## Decisions

- **Discovery:** the ledgers are the `.md` files directly under
  `<state-root>/runs/`, with the state root from `resolveStateRoot(env,
  repoRoot)` so `DELIVERY_STATE_ROOT` is honoured. Sub-directories, non-`.md`
  files such as `.run-contract.json`, and `<run-id>-postmortem.md` files are
  not ledgers and are skipped silently.
- **Reuse:** each ledger goes through `reviewCosts` with the repo's routing
  observations and skips, and papercuts are collected for the same run ids the
  single-run command uses. The command's papercut collection moves into a
  shared helper; its output does not change.
- **Order:** by the ledger's `Created:` value (a date or a timestamp), then run
  id. A ledger with no readable `Created:` is listed last as undated and is
  left out of trend comparisons rather than guessed into a position.
- **Measured versus not:** a run is measured only when `reviewCosts` found
  recorded token counts. Its tokens are input plus output as recorded, and its
  cost is present only when every measured task recorded one. An unmeasured run
  carries `measured: null` and is labelled so. Averages and trends skip it and
  say how many runs they covered.
- **Per-ticket averages:** a metric divided by the key count, defined only when
  the key count is above zero (and, for tokens and cost, when measured).
- **Trend:** per metric, the mean per ticket of the first half of the
  comparable runs against the second half (the middle run of an odd count is
  left out), as a delta and a direction of `up`, `down`, or `flat`. Fewer than
  two comparable runs gives `insufficient data` and no delta. Direction
  describes change, not good or bad.
- **Unreadable ledgers:** a file that cannot be read, is not valid text, or has
  neither a `Keys` section nor a `Created:` line is listed under `unreadable`
  with its file name and reason. It contributes no numbers.
- **Output:** JSON, like the single-run command, so the retro presents it in
  plain words. `trends` is a subcommand keyed on the first argument; the
  two-argument form keeps its current behaviour.

## Risks / Trade-offs

- [Review rounds and repairs read `.review/` artefacts, which may be pruned
  after old runs] -> Those runs show zero, which can read as improvement. The
  retro wording says the figures cover what is still on disk and that trends
  are advice.
- [Ledgers without `Created:` skew order] -> They are undated and excluded
  from the trend.
- [Few measured runs] -> The trend says so instead of drawing a line.
