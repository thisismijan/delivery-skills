# Bounced tickets

Read this at step 3 or step 5 when the route does not return `proceed`. Every outcome here posts one provider note, updated in place as step 10 describes, and is a terminal stop: end the run as the "Terminal stop" hard rule says.

## Assessment route (step 3)

- **Non-zero exit**: the verdict was malformed JSON or failed the schema. **Stop and escalate** with one provider note naming the validator failure. Do not proceed.
- `state: "SPLIT_REQUIRED"`: post the concrete vertical split recommendation as one provider note, then **HARD STOP this run**. No spec. A human creates the smaller work items and invokes `/draft` separately for each reference.
- `decision: "clarify"` or `"reject"`: post the routing `reason` as one provider note on `<work-item-key>`, then **HARD STOP this run**. No spec. For clarify, the note lists the specific gaps. For both, it notes that a human may edit the work item and re-invoke `/draft` **in a new session**.

## Feasibility route (step 5)

- **Non-zero exit**: the verdict is malformed, so stop and escalate.
- `decision: "escalate"`: post the `reason` as a provider note (too complex, too risky, or otherwise not safe to spec), then **HARD STOP this run**. A human must change the scope and re-invoke `/draft` in a new session.
  When the escalation names authentication, authorization, secrets, credentials, a token protocol, or a migration, the note also asks a person to confirm a safe approach for this exact key. A recorded confirmation, below, is the other way past this stop.

## Approach confirmation

A sensitive ticket proceeds through step 4 only when an Approvals line confirms the approach for its exact key, in the approach-confirmation form the delivery skill's `workflows/delivery-ledger.md` gives under Approvals. The scope is the work-item key alone, the approved text contains `approach confirmed` (any case), and the quoted words are the operator's own. The verdict is then feasible, keeps complexity `high`, and its approach sketch is the confirmed approach. `continuous-delivery: yes`, a plan approval, a run-scoped line, or a confirmation for another key never counts, and without a confirmation the ticket escalates as before.

- **Coordinator or single-step run:** the coordinator records the line from the operator's words in the run ledger's Approvals, then a new `/draft` session passes the run ledger to `ticket-feasibility.ts`.
- **Isolated worker (`DELIVERY_WORKER_JOURNAL` set):** the worker never writes the line and never reads the run ledger; on this escalation it stops and reports. Before dispatching the key again, the coordinator runs `bun "${FACTORY_ROOT}/scripts/feasibility-approval.ts" extract <run-ledger> <KEY> > <state-root>/workers/<run-id>/<KEY>.approvals.md` and names that file in the brief's CONTEXT. The worker passes that file. `ticket-feasibility.ts` refuses the run ledger or the worker's own journal there, and `extract` refuses to run inside a worker.
