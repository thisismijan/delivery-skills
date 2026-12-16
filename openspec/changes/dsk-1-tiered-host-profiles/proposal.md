# Proposal: Tiered read-only and full-lifecycle host profiles

## Why

Readiness diagnosis reports a session without a local mutation guard as a host limitation, and stage gating answers a mutating stage with one capability sentence. An operator who only wants discovery, triage, grooming, review, release readiness, retro, or status sees what looks like a broken install, and an operator who asks for a build stage on that host gets no clear path to a host that can build.

## What Changes

- Add two explicit host profiles, `read-only` and `full-lifecycle`, derived from the runtime manifest.
- A manifest without an enforced mutation guard, or one that declares the `read-only` profile, classifies as `read-only`. A manifest with an enforced mutation guard and no read-only declaration classifies as `full-lifecycle`.
- Readiness diagnosis reports the profile in its report and in one `Host profile` check. On a `read-only` host that check is ready, and it lists the runnable read-only stages. The verdict line names the profile.
- Readiness diagnosis keeps every existing mutation guard check and its adapter-specific verification unchanged. Full-lifecycle readiness also requires the `full-lifecycle` profile, so a host that declares `read-only` never reports full-lifecycle readiness.
- Stage gating permits every read-only stage on a `read-only` host. It refuses a mutating stage on a `read-only` host and returns a handoff brief that names the exact resume command for a host that can build.
- The stage gating command prints the brief as plain text on its error stream when it refuses a stage, and keeps its single JSON line and exit codes.

## Capabilities

### New Capabilities

- `host-profiles`: the `read-only` and `full-lifecycle` classification, the optional manifest declaration, and how readiness diagnosis reports each profile.

### Modified Capabilities

- `stage-gating`: profile-aware answers and the handoff brief for a mutating stage refused on a `read-only` host.

## Impact

- Changes `factory/scripts/runtime-manifest.ts`, `factory/scripts/stage-gating.ts`, and `factory/scripts/doctor.ts`, with colocated tests.
- Documents the profiles in `docs/reference.md`. `factory/RUNTIME.md` stays unchanged because cold-start budgets have no headroom.
- No change to the sets of read-only and mutating stages, to mutation guard payloads or rules, or to host adapters. The only skill edit is the conductor skill passing the resume argument to stage gating, at no extra size.
