## Host adaptations for this benchmark

You are running one stage of the delivery workflow in a benchmark. Follow the
stage's skill exactly as written, with only these adaptations:

1. Work only inside the run directory `{RUN}`. The target repository is
   `{RUN}/repo`. Do not read, list, or search anything else under `/tmp`,
   and do not modify the installed skills under `/cursor/stores/user/skills`.
2. Export `DELIVERY_FACTORY_ROOT=/cursor/stores/user/skills/_factory` and
   resolve `FACTORY_ROOT` from it as the skill's runtime says.
3. This host cannot start subagents. Wherever a step dispatches a subagent,
   read that agent's prompt, `$FACTORY_ROOT/agents/<name>.md`, and do that
   role's work yourself, then capture its output exactly where the step says.
   Never skip a role or substitute a shorter one.
4. The benchmark fixes model routing: you are the model for every tier.
   Write `.delivery/routing/model-inventory.json` with your own model id as
   the only model, and wherever a step resolves a tier, treat it as resolved
   to you.
5. No human operator is available. Where the skill asks the operator a
   question or for approval, decide as a careful operator would from the
   ticket alone: take the skill's recommended or default option, and never
   widen the scope. Record each such decision, with the question and your
   answer, in `{RUN}/operator-decisions.md`.
6. There is no forge and no remote tracker. Work items are local files
   (`LOCAL-1`). A step that needs a forge is the end of the stage, as
   described below.
7. Run tests, builds, and gates with the commands the skill names. Keep
   command output compact, as the runtime describes.
