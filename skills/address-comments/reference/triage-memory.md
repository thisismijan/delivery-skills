# Automated-reviewer triage memory

Automated reviewers repeat the same false positives across merge requests. A
repo-committed triage rubric records the known ones with hard bounds, so step 5
can pre-triage them. It complements the per-MR review memory
(`review-memory.ts`), which it never replaces or changes. It never drops a
thread: every assessed thread still gets exactly one recorded reply.

## Where the rubric lives

`triage-memory.ts` reads the first of these repo-committed files:

1. `.agents/review-triage.md`
2. `.delivery/review-triage.md`

It never reads a rubric from the ignored `.review/` folder. It refuses a
symlinked file or folder, an absolute path, and any `..` segment. A refused
higher-priority file is not shadowed by a lower one: discovery stops and every
comment gets normal review. No rubric means normal review for everything.

## Rule format

```
## Rule: unused-import-in-generated
- Pattern: unused import
- Topic: style
- Skip when: the file is under a generated folder and the generator emits the import.
- Do not skip when: the file is hand-written or the import changes behaviour.
- Reply: The generator emits this import; the file is regenerated on every build.
```

- `id` (the heading) is kebab-case and unique.
- `Pattern:` (or `Match:`) is a case-insensitive substring, or `/regex/`.
- `Skip when:` and `Do not skip when:` are both required and non-empty. A
  placeholder such as `TODO(operator)` counts as missing.
- A rule that breaks any of these **fails closed**: it is rejected, never
  applied, and matching comments get normal review. Other valid rules still
  apply.

Check a rubric with:

```
bun "${FACTORY_ROOT}/scripts/triage-memory.ts" validate "<repoRoot>"
```

Exit 0 means every rule is valid; exit 3 lists the rejected rules.

## Safety floor (ask by default)

These topics are never skippable: `security`, `auth`, `privacy`, `billing`,
`data`, `migration`, `schema`, `idempotency`, and `concurrency`, plus common
variants (authentication, authorization, CSRF, XSS, SQL injection, encryption,
PII, payment, deadlock, race condition, and similar).

- A rule whose `Pattern:`, `Topic:`, or `Skip when:` names a floor topic is
  rejected (`safetyFloorBlocked: true`). A floor topic in `Do not skip when:` is
  allowed, because it only narrows the rule.
- An incoming comment whose body or anchored path touches a floor topic
  bypasses every rule and the test-first shortcut. It always gets normal review
  (`safetyFloorTriggered: true`).

## Pre-triage in step 5

For each in-scope comment, write it as `{ "id", "body", "automatedReviewer",
"anchor"? }` and run:

```
bun "${FACTORY_ROOT}/scripts/triage-memory.ts" evaluate "<rubric-path>" "<comment.json>"
```

Hand every result to the `comment-assessor` with its comment. The assessor
still classifies every comment; the result is evidence, never a verdict.

- `normal-review`: classify as usual.
- `test-first-shortcut`: the comment claims contract-test drift, a test
  mismatch, or a broken assertion. Before any reply or patch, run the test
  named in `testCommandHint` (or the test the comment implies) and give its
  outcome to the assessor. A failing run is a `bug` on the normal path. A
  passing run lets the reply quote the result when it disputes the claim.
- `candidate-skip-with-reply`: a bounded rule matched an automated-reviewer
  comment. The assessor confirms the `Skip when:` condition holds and the `Do
  not skip when:` condition does not, using the code. When both hold it may
  classify `false-positive`, and the reply cites the rule id and its reason.
  Otherwise it classifies normally.

A malformed comment file is a non-zero exit: stop and escalate, never skip.

## Promoting retro patterns

Retro Step 9 tracks dismissed findings. For a `strong` pattern (dismissed at
least 3 times), write `{ "pattern", "confidence", "occurrences", "topic"?,
"evidence"? }` and run:

```
bun "${FACTORY_ROOT}/scripts/triage-memory.ts" propose "<pattern.json>"
```

It prints a candidate rule block with `TODO(operator)` bounds and the
dismissal evidence. It refuses a pattern that is not `strong`, has fewer than 3
dismissals, or touches the safety floor (exit 3). It never writes a file. The
operator fills both bounds and commits the rule; until then the block fails
validation, so it cannot apply.
