The holdout review of your change came back with `{ACTION}`. Its verdict is
`{REVIEW_DIR}/holdout-verdict-{ATTEMPT}.json`, and the review router's
output is `{REVIEW_DIR}/route-{ATTEMPT}.json`.

Follow `/cursor/stores/user/skills/execute/reference/verdict-routes.md` for
that action, with the same host adaptations as before. For a fix, play the
implementer yourself with the review findings as evidence, re-run the green
gates with new append-only artifacts, redo step 9, and rebuild
`{REVIEW_DIR}/diff.patch` and `{REVIEW_DIR}/review-packet.md` as step 10
says. Do not review the change yourself. Stop there.

Then rewrite `{RUN}/stage-build.json` as before, and reply with one line:
`BUILD <outcome>`.
