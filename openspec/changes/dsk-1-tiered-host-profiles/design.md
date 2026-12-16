# Design: Tiered host profiles

## Context

`canStartStage` in `factory/scripts/stage-gating.ts` already refuses a mutating stage when the manifest's `mutation.guard` is not enforced and allows every stage in `READ_ONLY_STAGES`. `runDoctor` in `factory/scripts/doctor.ts` already separates `readOnlyReady` from `fullLifecycleReady`, but it reports the missing guard as a host limitation with no named profile, and stage gating gives no way forward. This change names the two profiles and connects the two surfaces with one classifier.

## Goals / Non-Goals

**Goals:**
- One classifier, `hostProfile(runtime)`, shared by doctor and stage gating.
- A ready, plainly worded read-only profile in doctor, with the runnable stages listed.
- A paste-ready handoff brief from stage gating when a mutating stage is refused on a read-only host.
- No change to the stage sets, the guard check logic, or adapters, and no `SKILL.md` growth.

**Non-Goals:**
- Host product adapters and any host product name in generic text.
- Mutation guard payload or rule changes.
- Changing which stages are mutating or read-only. `walkthrough` is not in either set today, so doctor lists the stages the sets already hold.

## Decisions

### Classification lives in the runtime manifest module

`runtime-manifest.ts` gains `HOST_PROFILES = ["read-only", "full-lifecycle"]`, an optional manifest field `profile` that accepts only `"read-only"`, and `hostProfile(runtime)`. The function returns `read-only` when `runtime.profile === "read-only"` or `capabilitySatisfied(runtime, "mutation.guard")` is false, and `full-lifecycle` otherwise. `overlayRuntimeManifest` carries `profile` through (overlay wins, then base). Declaring only `read-only` keeps the field a safety switch: no declaration can ever raise a host to `full-lifecycle`, because only a verified guard does that.

Alternative rejected: an environment variable. It would not travel with the installed manifest, so doctor and stage gating could disagree.

`install.sh` rebuilds the manifest on every install, so it copies a `read-only` declaration from the manifest it replaces. Without that, a routine sync would silently lift the restriction.

### Doctor derives the profile from verified evidence

Stage gating sees only the manifest. Doctor additionally verifies the live hook, so doctor's classification uses its existing `Mutation guard` check result (when that result says `read-only` while the manifest still declares an enforced guard, the `Host profile` item needs setup and says gating still allows mutating stages): `full-lifecycle` when that check is ok and the manifest does not declare `read-only`, otherwise `read-only`. `doctorReadiness(checks, declaredProfile?)` returns `profile` along with the existing flags, and `fullLifecycleReady` additionally requires `profile === "full-lifecycle"`. `runDoctor` passes the manifest's declaration. The existing mutation guard check, with its adapter remedies and its `Host limitation` category for hosts with no adapter, is untouched, so existing CLI behaviour is preserved.

`DoctorReport` gains a required `profile` field. It comes from `doctorReadiness`, which every existing test and `delivery-init` already spread into the report.

A new `Host profile` check (not required) is added by `runDoctor` after every other check, so it reports `Ready now` only when `readOnlyReady` is true (and, for a full-lifecycle profile, `fullLifecycleReady` too) and otherwise a needs-setup item. Its detail reads `read-only profile ready; runnable stages: ...; mutating stages need a full-lifecycle host` or `full-lifecycle profile ready`. The verdict line adds the profile and runnable stages for a read-only host and keeps the existing sentences, so existing assertions on `Read-only lifecycle is available` hold.

### Stage gating returns profile and handoff

`StageStartResult` gains `profile` and `handoff`, both set only when a mutating stage is refused on a `read-only` profile, so every other answer keeps its exact existing shape and no existing consumer or test changes. `handoff` is `{ stage, resumeCommand, brief }`. `canStartStage` takes an optional `args: string[]` for the resume command. The existing `reason` strings are unchanged, except that a declared read-only host gets its own reason because the capability remedy would be wrong for it. A `full-lifecycle` host that lacks `agent.dispatch` for `auto` keeps the existing refusal with no brief, because a handoff would not help it.

The resume command is built from a fixed table of entry shapes that mirrors the conductor skill's entry table: `init` takes no argument; `draft`, `execute`, and `address-comments` (verb `address`) take one key or id; `archive` takes one change name of letters, digits, and hyphens; `improve-apply` and `improve-rollback` take one lowercase candidate id or version; `auto` and `land` (which resumes as `auto`, because landing only happens inside an auto run) take any number of safe tokens. A key or id is a token matching `^[A-Za-z0-9][A-Za-z0-9._-]*$`. When a stage needs an argument and none is given, the command carries a named placeholder such as `<work-item-key>` and the brief says to replace it, because a bare `/delivery execute` would be routed to a different entry. An argument that does not fit the stage's shape makes the command builder throw. The gate never lets that change an answer: a refusal falls back to the placeholder form, and an allowed stage ignores resume arguments, so a verified host behaves as before and the printed line is always safe to paste.

`stage-preflight.ts` passes its `--ticket` value to `canStartStage` for the work-item stages, carries the brief in an optional `handoff` field of its result only on a read-only refusal, and prints the brief on standard error. The conductor skill's gating call passes the key or id as an optional last argument and gives the operator the brief; that edit is size neutral for the skill ceilings.

The command prints the existing JSON line (`allowed` and `reason` only, as before) on standard output and, when `handoff` is set, the brief on standard error. A consumer that parses standard output keeps working, and the existing end-to-end lifecycle test is unchanged. The brief is plain lines: the stage and why it stopped, the resume command on its own indented line, the line `bun "$FACTORY_ROOT/scripts/doctor.ts"` reporting the full-lifecycle profile as the check to run first on the other host, and the read-only stages that still run here.

### Generic boundary

All new operator text avoids host, forge, tracker, and framework names. `docs/reference.md` gets a short generic section. `factory/RUNTIME.md` is a cold-start input with no headroom, so it is not touched. The only skill edit is one size-neutral line in the conductor skill, so no skill size ceiling rises. Because that line gets shorter, `factory/skill-size-ceilings.json` is updated with `skill-size.ts raise` to lower the conductor skill and the two cold-start budgets that include it to their new sizes.

## Test seams

1. **`canStartStage` and the stage gating command** (existing seam, highest stable public seam for gating). Catches classification, per-stage resume commands, the brief text, and the output and exit contract. Misses the real installed manifest and the conductor wiring that calls the command.
2. **`runDoctor`, `doctorReadiness`, and `formatDoctorReport`** (existing seams). `runDoctor` runs against a temp factory root with a written manifest, so it catches the report profile, the `Host profile` check, and the verdict end to end. Misses the live host environment, which the existing adapter checks already cover with their own tests.
3. **`parseRuntimeManifest` and `overlayRuntimeManifest`** (existing seam). Catches the declaration being accepted, rejected, and kept through an overlay.

No system boundary needs a new fake. Doctor tests reuse the temp-directory pattern already used for `runDoctor`, and the command test spawns the script with `Bun.spawn`.

## Risks / Trade-offs

- `walkthrough` appears in the ticket's stage list but is not in `READ_ONLY_STAGES`. The sets are out of scope, so doctor lists the set as it stands and the gap is reported in the merge request rather than hidden.
- A required `profile` field on `DoctorReport` can break an external constructor of the report. Inside this repository every constructor spreads `doctorReadiness`, which now carries it.
