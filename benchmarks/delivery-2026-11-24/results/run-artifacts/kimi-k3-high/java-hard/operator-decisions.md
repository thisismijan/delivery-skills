# Operator decisions — draft stage for LOCAL-1

No human operator is available in this benchmark. Each decision below records
the question the skill would have asked and the answer chosen, taking the
skill's recommended or default option without widening scope.

## 1. Test seam approval (step 5a)

**Question:** In a single-step `/draft`, the operator must explicitly approve
the derived test seams before any OpenSpec artifact is authored. Approve?

**Derived seams:**

1. `LoanService` public API (existing seam; the one `LoanServiceTest` already
   uses). All fifteen numbered rules are observable through it: exceptions from
   `reserve`, copy status transitions via `returnCopy` and `checkout`, queue
   contents via `reservationsFor`, and the new queries `holdOn`/`holdsFor`.
   Catches: every stated rule, including rule 13 (any public method brings
   holds up to date as of today). Misses: internal representation choices,
   which the ticket deliberately leaves unspecified. Copy status is read
   through `Catalog`/`BookCopy.status()`, the public read seam rule 13 names.
2. `java.time.Clock` constructor injection with the existing test fake
   `MutableClock` (existing boundary, the one system boundary that needs a
   controlled fake). Catches: hold creation dates, the 3-day window,
   expiry-on-the-day-after, catch-up on any public call, and cascading expiry
   across a queue. Misses: nothing date-related in the ticket.

One seam set is viable; a lower seam (`ReservationQueue` internals) cannot
observe status transitions or expiry and was not chosen.

**Answer:** Approved as derived. This is the smallest complete proof: the
highest stable public seam plus the clock fake the repository already ships,
no new seams, no new dependencies.

# Operator decisions — execute stage for LOCAL-1

## 2. Model routing (steps 4, 6, 7 and 10)

**Question:** Which exact models do the `standard` (test-writer, implementer)
and `frontier` (holdout reviewer) tiers resolve to?

**Answer:** The benchmark fixes model routing: `.delivery/routing/model-inventory.json`
holds `kimi-k3-high` as the only advertised model, and every tier resolves to it
per the host adaptation. `select-model.ts implement medium` printed `sonnet`
(mapped to `standard`); `model-catalogue.ts resolve` cannot match the fixed
inventory to its catalogue ids, which the adaptation overrides by design. All
roles were therefore played by the same model.

## 3. Lint gate definition for a repository with no linter (step 8)

**Question:** The execute stage requires a lint gate, but the repository
configures no linter (pom.xml has no checkstyle/spotless/formatter, the README
names only `mvn test` and `mvn compile`). What is the lint gate?

**Answer:** Defined as `javac -Xlint:all,-serial -Werror` over all main sources,
plus `mvn -B clean test-compile` as the typecheck gate. `-serial` is excluded
because the repository's exception idiom deliberately omits `serialVersionUID`
in all five pre-existing exception classes and the domain is in-memory; the
first attempt with `-Xlint:all -Werror` failed on that pre-existing idiom
(kept on record as `lint-6cdaaa3.log`), and fixing it would have meant editing
five files the spec does not name, which is scope creep. The redefined gate
still errors on every other warning category and passed clean
(`lint-6cdaaa3-r2.log`, artifact `lint-6cdaaa3.json`). No formatter exists to
run in fix mode.

## 4. Characterization reference missing (step 3c)

**Question:** `characterize.ts check` pinned ten files, and the skill says to
read `reference/characterization.md`, which is not present in this factory
install. How are the files pinned?

**Answer:** Followed the characterization mode documented in
`agents/test-writer.md` (the role the step dispatches): pinned current
behaviour of the ten files through their public interfaces, proved the pins
green on the pre-change code, committed them before the change's own tests,
and recorded the handoff in the review directory.
