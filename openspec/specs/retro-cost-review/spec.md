# retro-cost-review Specification

## Purpose
Shows in each retro where a run's tokens went, measured or by labelled cost drivers, and which savings are worth considering without weakening any gate.

## Requirements

### Requirement: The retro shows where the tokens went

The retro SHALL run the cost review for every key in the ledger and present
measured tokens and cost, ranked by kind of work, when the run recorded them.
When it did not, the retro SHALL say so and present the cost drivers as
proxies. It SHALL never estimate a token figure.

#### Scenario: A measured run

- **GIVEN** a run whose execute and review tasks recorded token counts
- **WHEN** the retro reviews token cost
- **THEN** it shows the totals and the kinds of work that used the most, with each one's share

#### Scenario: An unmeasured run

- **GIVEN** a run with no recorded token counts
- **WHEN** the retro reviews token cost
- **THEN** it says the run was not measured and shows review rounds, repairs, and packet sizes as proxies

### Requirement: Savings never cost quality

Each saving the retro proposes SHALL carry its evidence and the same proof as
any proposal. A saving SHALL NOT remove or weaken a gate, a review, a holdout,
or a quality check, and a cheaper model SHALL need a paired benchmark first.

#### Scenario: Many review rounds

- **GIVEN** a ticket that took three review rounds
- **WHEN** the cost review runs
- **THEN** it lists the rounds as a saving to consider, pointing at why findings kept arriving rather than at dropping a review

### Requirement: The retro measures session tool output from transcripts

When the host can export the run's session transcripts, the retro's token-cost
step SHALL run `transcript-cost.ts` on them. It SHALL report each kind of tool
output as a share of all characters and as a share with re-sends, re-reads,
reads of factory script source, whole-file reads over 350 lines, and host tool
listings per session. It SHALL say it counts characters of tool output, not
billed tokens. When no transcript can be exported, the step SHALL say so and
skip the measurement.

#### Scenario: Batch export

- **WHEN** the retro runs `transcript-cost.ts` on a batch export of session transcripts
- **THEN** it names each session and shows where its tool output went, largest first

### Requirement: The retro surfaces papercut counts without inventing tokens

When papercuts exist for the run's keys, the retro SHALL report the count and the top friction groups by `scriptOrSkill` and `severity`. It SHALL NOT invent a token or cost figure from papercuts. When no papercuts exist, the retro SHALL say so in one line.

#### Scenario: Papercuts are summarised

- **WHEN** a run has papercut reports under the state root
- **THEN** the retro shows their count and top groups by scriptOrSkill
- **AND** does not present those counts as token savings

#### Scenario: No papercuts

- **WHEN** a run has no papercut reports
- **THEN** the retro states that no papercuts were filed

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
