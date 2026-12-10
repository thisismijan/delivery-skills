# Papercut after one failed recovery

Apply the recovery in the calling workflow's failure table once. If the same failure remains, file a papercut before any second blind retry of that action:

`bun "${FACTORY_ROOT}/scripts/papercut.ts" file <repoRoot> <run-id> --stage <stage> --script <script-or-skill> --tried <text> --expected <text> --actual <text> --fix <text> --severity <friction|bug|docs>`

The report lands under `<state-root>/runs/<run-id>/papercuts/`. Filing is local only: it creates no work item, merge request, or forge note, and a recovery that works on the first try needs no papercut. Then follow the table's escalation for the calling workflow; do not retry the same action again.
