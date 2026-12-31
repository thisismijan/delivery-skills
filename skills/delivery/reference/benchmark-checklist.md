# Benchmark checklist

Seven questions every performance claim must answer with evidence from a run, not a guess about the code. A claim is any measured delta, speedup, regression, or baseline number that drives a decision.

| # | Key | Question | Evidence that answers it |
|---|-----|----------|--------------------------|
| 1 | `Limiter` | What resource or stage is the actual bottleneck? | Profile or per-process CPU, I/O wait, or queue depth from a run you do not report |
| 2 | `Tuning` | Were baseline and candidate both fairly tuned, with no crippled baseline? | Same build, flags, pools, cache state, versions, and data on both sides |
| 3 | `Ceiling` | Does the claimed delta fit physical hardware and Amdahl limits? | The arithmetic: bandwidth, cores, and the share of time the changed piece took |
| 4 | `Errors` | Were errors, timeouts, and retries measured, and zero or accounted for? | A count for each, even when the count is zero |
| 5 | `Runs` | Were at least 5 alternating A/B runs captured? | Run count, median, and min-max range |
| 6 | `E2E` | What share of total end-to-end latency or cost is the measured slice? | The slice as a percentage of the full path a user waits on |
| 7 | `Ran` | Did the workload actually run, not cached, dead-code-eliminated, or short-circuited? | Rows written, requests served, bytes read, or a result consumed inside the timed region |

## Evidence block

Write one `Key: answer` line per question. The validator reads this block.

```text
Limiter: JSON parsing on one core, 98% CPU in profile
Tuning: both sides release build, same pool size and warm cache
Ceiling: 12% saved of a slice that is 40% of the run, under the 66% Amdahl bound
Errors: 0 errors, 0 timeouts, 0 retries
Runs: 7 alternating runs, median 33 ms, range 32-35 ms
E2E: slice is 40% of end-to-end request latency
Ran: 60000 rows written, verified by count query
```

## Fail closed

Missing, empty, or placeholder evidence for any one question fails the whole checklist. Fewer than 5 runs, a missing median or range, or no error count also fails it. The verdict is then forced, never inferred:

| Surface | Forced verdict |
|---------|----------------|
| `/delivery research` (`empirical-research.md`) | `SPIKE MORE` naming the missing check |
| Discovery `## Baseline` (`discovery.md`) | `[UNVERIFIED]` on that baseline |
| `/delivery verify` (`post-merge-verify.md`) | `Inconclusive` listing the missing checks |

Check a block with `bun "${FACTORY_ROOT}/scripts/project-skills.ts" check-benchmark <evidence-path> --context research|discovery|verify`. It exits `0` only when all seven are answered. For research, `check-memo <memo-path> --benchmark <evidence-path>` also forces `SPIKE MORE` on an incomplete block. The six-line memo contract is unchanged.
