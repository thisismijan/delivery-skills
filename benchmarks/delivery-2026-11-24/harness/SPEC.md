# Delivery benchmark: test project specification

You are building one test project for a benchmark of AI models running a
software-delivery workflow. Each model will receive one ticket at a time, plan
the change, write tests first, implement it, and have it reviewed. Afterwards,
hidden acceptance tests that the model never sees decide correctness. Build
the material so that the benchmark is fair: every hidden test checks only
behaviour the ticket states, through an interface the ticket names.

Work only under your project directory, given in your task. Do not touch
anything outside it.

## Layout to produce

```
<project>/
  repo/                 a git repository, branch main, exactly one commit
  tickets/easy.md
  tickets/medium.md
  tickets/hard.md
  tickets/very-hard.md
  hidden/<level>/files/...      hidden test files, paths relative to repo/
  hidden/<level>/command.json   argv that runs only that level's hidden tests
  reference/<level>.patch       a correct solution, applies to the base commit with git apply
  commands.json                 the project's suite, lint, and typecheck argv
  verify.sh                     proves the material is consistent (below)
  NOTES.md                      a short note per ticket: what the hidden tests cover
```

`<level>` is one of `easy`, `medium`, `hard`, `very-hard`.

## The repository

- A small but realistic codebase in the domain your task names: roughly 600 to
  1,000 lines of source across several modules, with 20 to 40 existing tests
  that pass. It should read like a real team's code, with a README that says
  how to run the tests. No TODO markers or hints about the tickets.
- `.gitignore` must include `.review/`, `.delivery/runs/`, and the build
  output and dependency directories for the language.
- Dependencies: keep them to the test framework and the type checker.
  Install them now so a copy of `repo/` runs its tests with no network.
- One commit on `main`, authored as `Bench <bench@example.com>`.

## Tickets

Each ticket is markdown written the way a product-minded engineer writes a
ticket: a title line (`# ...`), why the change is wanted, what should happen,
and numbered acceptance criteria. Then an `## Interface` section naming the
exact public classes, functions, methods, signatures, error types, and module
paths the change must provide, because hidden tests call them. Do not
describe the implementation beyond that.

Every behaviour a hidden test checks must follow from the ticket's text. When
an edge case matters (a boundary, an empty input, a tie, rounding, an error),
the ticket states the rule. Do not test anything the ticket leaves open.

Difficulty:

- easy: one small function or method in one module, about 10 to 30 lines of
  solution. 4 to 6 hidden tests.
- medium: one module, several rules that interact, about 50 to 120 lines.
  8 to 12 hidden tests.
- hard: a feature across two or three modules with state, about 150 to 300
  lines. 12 to 16 hidden tests.
- very-hard: a design across several modules with genuinely tricky semantics
  (time and calendars, ordering and ties, cycles, concurrency, versioned data
  migration, or similar), where a careless reading of the ticket produces
  plausible but wrong code. 300 lines or more. 16 to 22 hidden tests, many on
  the edge cases the ticket states.

The tickets must be independent: each applies to the base commit alone.

## Hidden tests

- Written in the project's test framework, in files that do not exist in the
  base repository, so copying them in never overwrites a file.
- Test only through the ticket's interface. Do not depend on private names,
  file layout beyond the interface's module paths, log output, or exact error
  message text unless the ticket states the text.
- Each test is independent and deterministic: no network, no real clock
  unless the interface takes one, no sleeps over 200 ms.
- `command.json` is `{"argv": [...], "cwd": "."}` and runs only that level's
  hidden tests from the repository root, with a machine-readable or easily
  counted result. Prefer a JUnit XML or JSON report path under `.bench/`.

## commands.json

`{"suite": {"argv": [...]}, "lint": {"argv": [...]} | null, "typecheck": {"argv": [...]} | null}`,
all run from the repository root with no network.

## verify.sh

A bash script, runnable from anywhere, that for each level:

1. copies `repo/` to a fresh temporary directory,
2. runs the suite and requires it to pass,
3. copies in the hidden files and requires the hidden command to fail,
4. on a second fresh copy, applies `reference/<level>.patch`, copies in the
   hidden files, and requires the suite, the hidden command, lint, and
   typecheck to pass,

then prints one line per level with the hidden test counts and PASS or FAIL,
and exits non-zero on any failure. Run it until every level passes.

## Report

When done, reply with a short plain report: the domain, line counts of source
and tests, each ticket's title and hidden test count, and the final verify.sh
output.
