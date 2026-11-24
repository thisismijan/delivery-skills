## 1. Gate

- [x] 1.1 Refuse tests that did not load, and give every red verdict a kind
- [x] 1.2 Name a test by its absolute path under the gate's cwd, or by its JVM class
- [x] 1.3 Tests built from the benchmark's real runner output

## 2. Workflow

- [x] 2.1 Interface scaffold in the test-writer brief, consumed by the implementers, checked by the holdout reviewer
- [x] 2.2 `/execute` answers `did-not-load` once, then stops on any refusal
- [x] 2.3 Conventions, failure table, address-comments note, and reference docs

## 3. Verify

- [x] 3.1 `bun run check` and `bun run test` pass
- [x] 3.2 Re-run the benchmark's five stopped runs with the new gate and skill
