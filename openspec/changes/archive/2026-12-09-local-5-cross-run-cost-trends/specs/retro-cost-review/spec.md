## ADDED Requirements

### Requirement: The retro shows cross-run cost and drift trends

The retro's token-cost step SHALL run `cost-review.ts trends` for the target
repository and present the result alongside the single-run token cost. The
command SHALL be read-only: it SHALL NOT mutate a ledger or create a work item
or improvement candidate from a trend.

#### Scenario: Retro presents the trends

- **WHEN** a retro reviews token cost
- **THEN** it runs `cost-review.ts trends` and presents the cross-run drift beside the single-run token cost
- **AND** it does not turn a trend into a work item, a candidate, or a token estimate

### Requirement: Trends list runs chronologically and never estimate tokens

`cost-review.ts trends` SHALL list the run ledgers under the state root's
`runs/` directory oldest first by their `Created:` date, with each run's key
count, review rounds, green gate repairs, and papercut count, plus measured
tokens and cost per ticket and the trend of each metric across runs. It SHALL
label a run with no recorded token counts as not measured, SHALL NOT estimate a
token or cost figure, and SHALL say when too few runs are comparable.

#### Scenario: Several ledgers, some unmeasured

- **GIVEN** a repository whose state root holds ledgers from several runs, some with recorded token counts and some without
- **WHEN** `cost-review.ts trends` runs
- **THEN** it lists the runs oldest first with keys, review rounds, repairs, and papercuts
- **AND** it shows measured tokens and cost only for runs that recorded them and labels the others not measured
- **AND** it shows per-ticket averages and a trend for each metric that at least two runs can compare

#### Scenario: No ledgers

- **WHEN** `cost-review.ts trends` runs on a repository with no ledgers
- **THEN** it reports that no run ledgers were found and prints no figures

#### Scenario: One ledger

- **WHEN** `cost-review.ts trends` runs on a repository with one ledger
- **THEN** it shows that run and says a trend needs at least two runs

### Requirement: Trends name unreadable ledgers

`cost-review.ts trends` SHALL name each `.md` file under the runs directory
that cannot be read or is not a delivery ledger, with the reason, SHALL count
nothing from it, and SHALL still report the readable runs.

#### Scenario: An unreadable ledger

- **GIVEN** a `.md` file under the runs directory that cannot be read or is not a delivery ledger
- **WHEN** `cost-review.ts trends` runs
- **THEN** it names the file and the reason
- **AND** it counts nothing from that file and still reports the readable runs
