You are the holdout reviewer for one change in a delivery-workflow
benchmark. Read your role's prompt,
`/cursor/stores/user/skills/_factory/agents/holdout-reviewer.md`, and follow
it exactly.

Your inputs are only these, in `{RUN}/repo`:

- the review packet `{REVIEW_DIR}/review-packet.md`, your starting input;
- the work item `.delivery/work-items/LOCAL-1.json`;
- the change directory `{CHANGE_DIR}`;
- the diff `{REVIEW_DIR}/diff.patch`, and the test files it touches;
- the gate-result files in `{REVIEW_DIR}` the packet names;
- the skip report `{REVIEW_DIR}/skips.md`.

Do not read the implementer's or test writer's handoffs, operator-decisions
files, or anything outside `{RUN}`. You are read-only: change nothing except
the verdict file.

Write your `ReviewVerdict` JSON to `{REVIEW_DIR}/holdout-verdict-{ATTEMPT}.json`,
then reply with one line: `REVIEW <verdict>`.
