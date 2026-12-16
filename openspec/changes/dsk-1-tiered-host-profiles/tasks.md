## 1. Tests

- [x] 1.1 Prove A manifest without an enforced guard is read-only.
- [x] 1.2 Prove A declared read-only profile wins over an enforced guard.
- [x] 1.3 Prove An enforced guard without a declaration is full-lifecycle.
- [x] 1.4 Prove An unsupported profile declaration is rejected.
- [x] 1.5 Prove A manifest without an enforced guard reports a ready read-only profile.
- [x] 1.6 Prove A manifest configured for read-only mode reports a ready read-only profile.
- [x] 1.7 Prove A failing required prerequisite withholds the ready profile.
- [x] 1.8 Prove A verified mutation guard host reports the full-lifecycle profile.
- [x] 1.9 Prove A full-lifecycle profile is not reported ready while a lifecycle item is unresolved.
- [x] 1.10 Prove An adapter host with an unverified hook stays a setup item.
- [x] 1.11 Prove A read-only host runs every read-only stage.
- [x] 1.12 Prove A read-only host refuses a mutating stage with a handoff brief.
- [x] 1.13 Prove Each mutating stage names its own resume command.
- [x] 1.14 Prove A stage that needs an argument shows a placeholder to fill in when none is given.
- [x] 1.15 Prove A resume argument that the entry table would not accept is rejected.
- [x] 1.16 Prove Stage preflight carries the brief and names the ticket.
- [x] 1.17 Prove A declared read-only host refuses even with an enforced guard.
- [x] 1.18 Prove A full-lifecycle host keeps its existing answers.
- [x] 1.19 Prove An unknown stage carries no brief.
- [x] 1.20 Prove The command prints the brief and keeps its contract.
- [x] 1.21 Prove An unsafe resume argument never reaches the printed command.
- [x] 1.22 Prove A verified host ignores resume arguments it would not print.
- [x] 1.23 Prove A reinstall keeps the declaration.
- [x] 1.24 Prove An unverified live hook is not reported as a refusal.

## 2. Implementation

- [x] 2.1 Implement the specified behaviour so every scenario above holds.
