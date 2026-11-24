# Operator decisions (no human available; taken as a careful operator from the ticket)

## Approvals

- No human operator is available. Where the skill asks for approval, the
  approved spec and the ticket already authorize the build, so I proceeded
  with the skill's recommended/default path and never widened scope.

## Lint gate

- Question: what is the repo's lint gate? The repository has no lint
  configuration (no `ruff.toml`/`[tool.ruff]`, no Makefile target, no CI file).
  Running `ruff check` with ruff's defaults fails on 27 pre-existing issues in
  code this change does not touch (verbose `Decimal(...)` literals, lines over
  88 chars), and applying `ruff check --fix`/`ruff format` would rewrite that
  pre-existing code — scope creep the implementer skill forbids.
- Answer: use `ruff check --select F,E9` (pyflakes + syntax errors) as the
  lint gate. It is non-invasive (no autofix, no reformatting), passes on the
  existing repository, and still catches unused imports, undefined names, and
  syntax errors. This is the careful-operator default that does not widen
  scope.

## Formatter

- Question: run a formatter in fix mode before commit? The chosen lint gate
  (`F,E9`) has no formatting rules, and the repo has no configured formatter.
- Answer: no formatter runs. This avoids reformatting pre-existing code.

## Typecheck gate

- Question: what is the repo's typecheck? No type-check config exists, but
  `mypy src/ledgerlite tests` passes cleanly with mypy's defaults.
- Answer: use `mypy src/ledgerlite tests` as the typecheck gate.

## Ticket status sync

- `board-status.ts sync ... in-progress` reported `outcome: skipped` because
  the repository has no confirmed board map. Named here per the skill; the run
  continues.
