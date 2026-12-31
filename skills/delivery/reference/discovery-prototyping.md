# Discovery prototyping

Bounded multi-variant prototyping for discovery Step 4 ("Widen, then narrow"). Use it only when two or three credible directions are competing UX or architecture options and a throwaway build would settle the choice faster than argument. Skip it when reading or a probe already answers the question.

## Protocol

1. **Fix the task.** Write one user task, or one architectural scenario, that every variant must complete. Write the observable pass signal before building anything.
2. **Bound the build.** Build 2 or 3 concrete variants, no more, in a scratch directory outside the repo. Set a time box and a size limit up front. A variant that cannot run the task inside the box is recorded as "did not fit", not extended.
3. **Add a variant switcher.** Put all variants behind one explicit switcher (a flag, a query parameter, or a menu) that selects one variant per run. Variants share no state and no code except the task fixture.
4. **Compare on the same task.** Run the one task on every variant, with the same fixture and the same observer. Record for each variant what happened, what was easy, what was awkward, and what it costs to own. Do not tune one variant after seeing the others.
5. **Settle and record.** Write the observed pros, cons, and trade-offs per variant. When the operator must choose, put them in the **Human decision brief** from `SKILL.md`, options first and the withheld recommendation after they answer. Copy the settled choice, why the others lost, and any untested assumption into the one-pager (`## Direction` and `## Assumptions to test`).

Verify: the one task, 2 or 3 variants, the switcher, and a pros, cons, and trade-offs note for each variant are written down before the Human decision brief is shown.

## Never

- Ship, commit, or push prototype code. It is throwaway and ends with the session.
- Build a fourth variant, or grow a variant beyond its time box.
- Present a prototype result as a production measurement. Claims about speed or load follow `reference/benchmark-checklist.md`, and a missing check is `[UNVERIFIED]`.
- Treat a prototype win as approval. The operator still approves the one-pager with an explicit yes.
