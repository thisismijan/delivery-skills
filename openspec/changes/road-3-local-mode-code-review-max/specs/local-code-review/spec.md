# Spec Delta

## Purpose

Allow `/code-review-max` to review local uncommitted working-tree changes or local git commit ranges without a forge provider while keeping forge MR review stamps strictly isolated.

## ADDED Requirements

### Requirement: Immutable local diff snapshotting
`factory/scripts/local-review.ts` SHALL snapshot either `--local` (staged, unstaged, and non-ignored untracked text changes against `HEAD`) or `--range <base>..<head>` into `.review/local/<slug>/` with an immutable unified diff, exact file list (separating binary paths), and SHA-256 content digest, failing closed on invalid refs or option-like arguments.

#### Scenario: Local working-tree snapshot captures staged, unstaged, and untracked files
- **GIVEN** a git repository with one staged edit, one unstaged edit, one untracked source file, and one gitignored file
- **WHEN** `local-review.ts snapshot <repoRoot> --local` runs
- **THEN** it writes an immutable `diff.patch` and `snapshot.json` containing the three non-ignored changes, excluding the gitignored file, with a deterministic SHA-256 digest

#### Scenario: Git range snapshot resolves exact commits and rejects option injection
- **GIVEN** a git repository with commits on a feature branch and a caller passing `--range main..HEAD` or a malicious ref `--range --output=/tmp/x..HEAD`
- **WHEN** `local-review.ts snapshot` runs
- **THEN** `main..HEAD` produces an immutable patch and full 40-char base/head SHAs, while the option-like ref exits non-zero without executing unsafe git flags

### Requirement: Patch-driven risk fan-out and coverage verification
`diff-scan.ts` and `review-fanout.ts` SHALL accept a frozen local snapshot patch (`--patch`) and apply the same surface floor, `.delivery/zones` red-zone rules, lens selection, and `Examined files:` coverage enforcement used for forge reviews.

#### Scenario: Local diff touching an auth surface or red zone runs all four lenses
- **GIVEN** a frozen local snapshot patch that modifies a file matching an auth surface or a `.delivery/zones` red zone
- **WHEN** `diff-scan.ts --patch` and `review-fanout.ts` evaluate it
- **THEN** all four review lenses are selected regardless of diff line count

### Requirement: Strict isolation from forge MR review stamps
Local `/code-review-max` output SHALL use a `<!-- code-review-max:local=<slug> digest=<sha256> -->` trailing marker that SHALL NOT satisfy forge MR review verification in `/mr-review` or release readiness.

#### Scenario: Local review stamp is rejected by forge MR readiness checks
- **GIVEN** a completed local review file containing `<!-- code-review-max:local=working-tree-abc digest=... -->`
- **WHEN** forge MR review stamp validation checks for MR `!42` at a pinned head SHA
- **THEN** validation fails closed and refuses to treat the local review as a forge MR review
