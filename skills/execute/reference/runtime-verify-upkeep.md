# Runtime verification upkeep

This applies after a runtime verification recipe was proven and source has since
moved, or when one of its live checks starts failing (see `runtime-verify.md`).
A feature map goes stale as the product changes. The loop decides what is wrong.
It never edits product code, and it never makes a failure disappear by
rewriting what verification expects.

## 1. Scan source drift in parallel

```sh
bun "${FACTORY_ROOT}/scripts/runtime-verify-upkeep.ts" plan "<repoRoot>" --since "<ref>"
bun "${FACTORY_ROOT}/scripts/runtime-verify-upkeep.ts" plan "<repoRoot>" --changed "<path>" "<path>"
```

- Needs a discovered recipe and its `features/README.md` index. It reads each
  linked feature file concurrently and compares the repo-relative paths named in
  inline code (entrypoints, source files, directories) with the changed files.
- `--since` takes a git ref (changes from that ref to the working tree);
  `--changed` takes explicit paths. Either one is required. Absolute paths,
  `..` segments, symlinked feature files, symlinked directories, and option-like
  refs are refused, and a feature file that references a path outside the
  repository or through a symlink is reported `stale` without following it.
- Each feature is `drifted` (a referenced path changed), `stale` (a referenced
  path no longer exists or was refused), or `clean`. `unmappedChanges` lists
  changed files no feature references, which may be a missing feature.
- The output has `executionMode: "serial"` and an ordered `plan`: drifted
  first, then stale, then clean, each with `liveCheck: "required"`.

## 2. Run live checks one at a time

Follow `plan` in order against one running app. Never drive features in
parallel: they share ports, data, and process state. A clean feature still gets
its live pass, because source that did not change can still stop working.
Health-check the app after any surprising failure, keep evidence under the
review directory, and stop everything you started when the pass ends.

## 3. Triage every discrepancy

Classify each failing or mismatched feature as exactly one of:

- `doc-drift`: the feature file is wrong or incomplete and the app is fine.
  Fix the feature file.
- `harness-gap`: the app works but the recipe or harness cannot drive or observe
  it. Fix the harness, then re-drive that feature live. The expected behavior
  does not change.
- `product-regression`: the app no longer does what the feature promises.
  Report it. Leave the expectation and the feature file as they are.

Write findings as a JSON array. Each needs `feature`, `classification`,
`observedBehavior`, `expectedBehavior`, and `evidence`, all non-empty. The
spellings `doc drift`, `harness gap`, and `product regression` are accepted and
normalized.

```sh
bun "${FACTORY_ROOT}/scripts/runtime-verify-upkeep.ts" triage "<findings.json>" \
  [--record "<repoRoot>" --change "<changeName>"]
bun "${FACTORY_ROOT}/scripts/runtime-verify-upkeep.ts" check "<report.json>" [--require-no-regression]
```

- An unknown class, a missing field, or any invalid entry fails the whole
  triage with exit `1`. Nothing is guessed.
- `mayRewriteExpectation` is `true` only for `doc-drift`. For
  `product-regression` it is always `false`, and a finding that proposes an
  expectation change, sets `updatesFeatureDoc`, or asks to rewrite expectations
  is rejected. A `harness-gap` cannot carry an expectation rewrite either.
- `assertNoSilentMasking` repeats the product-regression check on any report,
  so a hand-edited report cannot sneak a rewrite through `record` or `check`.
- `--record` writes the scrubbed, bounded report to
  `.review/<changeName>/runtime-verify-upkeep.json` (at most 20 findings, text
  fields clipped, secrets redacted, size capped). `check` re-validates it, and
  `--require-no-regression` exits `1` while a product regression is present.

## 4. Finish with one outcome

- **clean**: every feature got a source scan and a live pass, nothing found.
- **changed**: doc and harness corrections are proven live and shipped together.
- **regression reported**: product regressions are in the report for a person to
  fix. Do not ship feature-file edits that hide them, and do not mark the
  feature verified.
