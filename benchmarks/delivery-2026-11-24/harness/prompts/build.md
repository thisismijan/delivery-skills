Run the delivery workflow's execute stage for work item `LOCAL-1`: follow
the skill at `/cursor/stores/user/skills/execute/SKILL.md` in `{RUN}/repo`,
steps 1 through 9, then the first part of step 10.

{COMMON}

The test writer and the implementer are roles you play yourself, as
adaptation 3 says, with their full prompts.

## End of this stage

In step 10, build the holdout reviewer's inputs exactly as it says: write
`<reviewDir>/diff.patch` and build `<reviewDir>/review-packet.md` with
every red, green, lint, and typecheck artifact and `plan-drift.json` as
evidence. Do not run the holdout review yourself: a separate reviewer will.
Stop there.

If the skill stops earlier (a gate that stays red, a failed check, an
escalation), stop where it says.

Then write `{RUN}/stage-build.json`:
`{"outcome": "ready-for-review" | "stopped", "reviewDir": "<path or null>", "branch": "<branch or null>", "reason": "<one sentence>"}`
and reply with one line: `BUILD <outcome>`.
