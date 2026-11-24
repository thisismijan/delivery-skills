Run the delivery workflow's draft stage for work item `LOCAL-1`: follow the
skill at `/cursor/stores/user/skills/draft/SKILL.md`, from the top, in
`{RUN}/repo`.

{COMMON}

## End of this stage

The stage ends when the skill hands off a change ready for `/execute`, or
stops. Running `/execute` later counts as the approval, so do not wait for
one. Commit the change files on the branch the skill uses.

Then write `{RUN}/stage-draft.json`:
`{"outcome": "ready" | "stopped", "changeDir": "<path or null>", "branch": "<branch or null>", "reason": "<one sentence>"}`
and reply with one line: `DRAFT <outcome>`.
