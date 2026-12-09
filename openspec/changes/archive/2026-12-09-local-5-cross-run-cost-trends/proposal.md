# Proposal

## Why

`cost-review.ts` and retro Step 11 explain where one run's tokens went. They
cannot show slow drift: review rounds, green gate repairs, papercuts, or cost
per ticket creeping up across model upgrades and skill edits. Each retro looks
at one ledger, so a trend that no single run makes visible goes unseen.

## What Changes

- `cost-review.ts` gains a read-only `trends <repoRoot>` subcommand and an
  exported `reviewTrends` helper. It discovers the `.md` run ledgers under
  `<state-root>/runs/`, measures each with the same code the single-run review
  uses, orders them by `Created:` date, and prints per-run metrics, per-ticket
  averages, and a first-half versus second-half trend per metric.
- A run with no recorded token counts is labelled not measured. No token or
  cost figure is estimated, and a trend over fewer than two measured runs says
  there is not enough data.
- Zero ledgers, one ledger, and unreadable or corrupt ledger files are handled
  without crashing. Each unreadable file is named with its reason.
- Retro Step 11 runs `cost-review.ts trends` and presents cross-run drift
  alongside the single-run token cost.
- Unit tests cover the helper and the command. Contract tests pin the Step 11
  wording in `delivery-specs.test.ts`.

## Capabilities

### Modified Capabilities

- `retro-cost-review`: the retro also shows chronological cross-run trends,
  with unmeasured runs and unreadable ledgers reported honestly.

## Impact

`factory/scripts/cost-review.ts`, `factory/scripts/cost-review.test.ts`,
`skills/delivery/workflows/retro.md` (Step 11 only),
`skills/delivery/checks/delivery-specs.test.ts`. The single-run
`cost-review.ts <repoRoot> <ledger.md>` output is unchanged. Nothing mutates a
ledger, creates a work item, or files an improvement candidate from a trend.
