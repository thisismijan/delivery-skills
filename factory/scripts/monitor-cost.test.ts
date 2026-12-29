import { expect, test } from "bun:test";
import {
	DEFAULT_PRICING,
	PROVIDER_PRICING_PER_MILLION,
	createCostTracker,
	estimateSessionUsd,
} from "./monitor-cost";
import type { AgentSession } from "./monitor-types";

const NOW = new Date("2026-10-29T12:00:00.000Z");

function session(over: Partial<AgentSession> & { id: string }): AgentSession {
	return {
		provider: "claude-code",
		runtime: "local",
		status: "active",
		startedAt: "2026-10-29T11:30:00.000Z",
		durationSeconds: 1800,
		task: "implement feature",
		currentActivity: "editing files",
		tokens: { available: false, reason: "none" },
		capabilities: { canKill: true, hasTokens: false, hasLiveActivity: true },
		...over,
	};
}

test("estimateSessionUsd prices full token breakdowns using provider pricing table", () => {
	const claude = estimateSessionUsd(
		session({
			id: "c1",
			provider: "claude-code",
			tokens: {
				available: true,
				totalTokens: 2_500_000,
				inputTokens: 1_000_000, // $3.00
				outputTokens: 500_000, // $7.50
				cacheReadTokens: 800_000, // $0.24
				cacheWriteTokens: 200_000, // $0.75
			},
		}),
	);
	expect(claude.pricingSource).toBe("breakdown");
	expect(claude.estimatedUsd).toBeCloseTo(11.49, 4);

	const codex = estimateSessionUsd(
		session({
			id: "x1",
			provider: "codex-cli",
			tokens: {
				available: true,
				totalTokens: 1_500_000,
				inputTokens: 1_000_000, // $2.00
				outputTokens: 500_000, // $4.00
			},
		}),
	);
	expect(codex.pricingSource).toBe("breakdown");
	expect(codex.estimatedUsd).toBeCloseTo(6.0, 4);
});

test("estimateSessionUsd subtracts cached input tokens for codex-cli instead of double-billing", () => {
	const codexCached = estimateSessionUsd(
		session({
			id: "x-cached",
			provider: "codex-cli",
			tokens: {
				available: true,
				totalTokens: 1_000_000,
				inputTokens: 900_000, // includes 800k cached -> 100k uncached * $2 = $0.20
				outputTokens: 100_000, // 100k * $8 = $0.80
				cacheReadTokens: 800_000, // 800k * $0.50 = $0.40
			},
		}),
	);
	expect(codexCached.pricingSource).toBe("breakdown");
	expect(codexCached.estimatedUsd).toBeCloseTo(1.4, 4);
});

test("estimateSessionUsd falls back to blended rate when only totalTokens is present", () => {
	const blended = estimateSessionUsd(
		session({
			id: "b1",
			provider: "delivery",
			tokens: { available: true, totalTokens: 500_000 },
		}),
	);
	expect(blended.pricingSource).toBe("blended");
	const expected =
		(500_000 *
			(PROVIDER_PRICING_PER_MILLION.delivery?.blended ??
				DEFAULT_PRICING.blended)) /
		1_000_000;
	expect(blended.estimatedUsd).toBeCloseTo(expected, 4);

	const unknownProvider = estimateSessionUsd(
		session({
			id: "u1",
			provider: "custom-unknown",
			tokens: { available: true, totalTokens: 1_000_000 },
		}),
	);
	expect(unknownProvider.pricingSource).toBe("blended");
	expect(unknownProvider.estimatedUsd).toBeCloseTo(DEFAULT_PRICING.blended, 4);
});

test("estimateSessionUsd returns null for unavailable tokens and handles unattributed remainder", () => {
	const unavailable = estimateSessionUsd(
		session({
			id: "na",
			tokens: { available: false, reason: "no token data" },
		}),
	);
	expect(unavailable).toEqual({
		estimatedUsd: null,
		pricingSource: "unavailable",
	});

	const partial = estimateSessionUsd(
		session({
			id: "part",
			provider: "claude-code",
			tokens: {
				available: true,
				totalTokens: 1_500_000,
				inputTokens: 1_000_000, // $3.00; 500k unattributed * $6.00/1M = $3.00
			},
		}),
	);
	expect(partial.pricingSource).toBe("breakdown");
	expect(partial.estimatedUsd).toBeCloseTo(6.0, 4);
});

test("costSummary aggregates only current calendar-month UTC sessions with provider breakdown", () => {
	const tracker = createCostTracker();
	const result = tracker.evaluate(
		[
			session({
				id: "oct-claude",
				provider: "claude-code",
				startedAt: "2026-10-02T00:00:00.000Z",
				tokens: {
					available: true,
					totalTokens: 1_000_000,
					inputTokens: 1_000_000,
				},
			}),
			session({
				id: "oct-codex",
				provider: "codex-cli",
				startedAt: "2026-10-29T10:00:00.000Z",
				tokens: {
					available: true,
					totalTokens: 1_000_000,
					inputTokens: 1_000_000,
				},
			}),
			session({
				id: "oct-ide",
				provider: "cursor-ide",
				startedAt: "2026-10-29T11:00:00.000Z",
				tokens: { available: false, reason: "read-only" },
			}),
			session({
				id: "sep-old",
				provider: "claude-code",
				startedAt: "2026-09-30T23:59:59.000Z",
				tokens: {
					available: true,
					totalTokens: 5_000_000,
					inputTokens: 5_000_000,
				},
			}),
		],
		NOW,
	);

	expect(result.costSummary.month).toBe("2026-10");
	expect(result.costSummary.monthlyUsd).toBeCloseTo(5.0, 4); // $3 claude + $2 codex
	expect(result.costSummary.measuredSessions).toBe(2);
	expect(result.costSummary.unmeasuredSessions).toBe(1);
	expect(result.costSummary.byProvider.map((p) => p.provider)).toEqual([
		"claude-code",
		"codex-cli",
		"cursor-ide",
	]);
	expect(result.costSummary.byProvider[0]?.monthlyUsd).toBeCloseTo(3.0, 4);
	expect(result.costSummary.byProvider[0]?.pricingNote.length).toBeGreaterThan(
		10,
	);
	expect(result.costSummary.byProvider[2]?.unmeasuredSessions).toBe(1);
	// Per-session cost is still computed for sep-old even though excluded from Oct monthly total
	expect(result.sessionCosts["sep-old"]?.estimatedUsd).toBeCloseTo(15.0, 4);
});

test("costSummary derives month, monthlyUsd, and byProvider from disk-backed monthlyTokens when provided", () => {
	const tracker = createCostTracker();
	const result = tracker.evaluate(
		[
			session({
				id: "live-ide",
				provider: "cursor-ide",
				startedAt: "2026-10-29T11:00:00.000Z",
				tokens: { available: false, reason: "read-only" },
			}),
		],
		NOW,
		{
			monthlyTokens: {
				month: "2026-10",
				monthLabel: "Oct 2026",
				totalTokens: 3_500_000,
				byProvider: [
					{
						provider: "claude-code",
						totalTokens: 2_500_000,
						inputTokens: 1_000_000, // $3.00
						outputTokens: 500_000, // $7.50
						cacheReadTokens: 800_000, // $0.24
						cacheWriteTokens: 200_000, // $0.75
						sessionCount: 4,
					},
					{
						provider: "codex-cli",
						totalTokens: 1_000_000,
						inputTokens: 900_000,
						outputTokens: 100_000,
						cacheReadTokens: 800_000, // $1.40 with cacheReadIncludedInInput
						sessionCount: 2,
					},
				],
			},
		},
	);

	expect(result.costSummary.month).toBe("2026-10");
	expect(result.costSummary.monthlyUsd).toBeCloseTo(12.89, 4);
	expect(result.costSummary.measuredSessions).toBe(6);
	expect(result.costSummary.unmeasuredSessions).toBe(1);
	expect(result.costSummary.byProvider.map((p) => p.provider)).toEqual([
		"claude-code",
		"codex-cli",
		"cursor-ide",
	]);
	expect(result.costSummary.byProvider[0]?.monthlyUsd).toBeCloseTo(11.49, 4);
	expect(result.costSummary.byProvider[1]?.monthlyUsd).toBeCloseTo(1.4, 4);
	expect(result.costSummary.byProvider[2]?.unmeasuredSessions).toBe(1);
});

test("tracker computes live tokensPerMinute burn rate across polls", () => {
	const tracker = createCostTracker();
	const t0 = new Date("2026-10-29T12:00:00.000Z");
	const t1 = new Date("2026-10-29T12:01:00.000Z");
	const t2 = new Date("2026-10-29T12:01:30.000Z");

	const r0 = tracker.evaluate(
		[
			session({
				id: "s1",
				durationSeconds: 600,
				tokens: { available: true, totalTokens: 10_000 },
			}),
		],
		t0,
	);
	// First poll falls back to average rate over durationSeconds: 10_000 / 10min = 1000 tok/min
	expect(r0.sessionCosts.s1?.tokensPerMinute).toBe(1000);

	// 1 minute later, +6000 tokens -> 6000 tok/min
	const r1 = tracker.evaluate(
		[
			session({
				id: "s1",
				durationSeconds: 660,
				currentActivity: "running tests",
				tokens: { available: true, totalTokens: 16_000 },
			}),
		],
		t1,
	);
	expect(r1.sessionCosts.s1?.tokensPerMinute).toBe(6000);
	expect(r1.costSummary.activeTokensPerMinute).toBe(6000);

	// 30 seconds later, +1500 tokens -> 3000 tok/min
	const r2 = tracker.evaluate(
		[
			session({
				id: "s1",
				durationSeconds: 690,
				currentActivity: "fixing lint",
				tokens: { available: true, totalTokens: 17_500 },
			}),
		],
		t2,
	);
	expect(r2.sessionCosts.s1?.tokensPerMinute).toBe(3000);
});

test("tracker flags spinning when an active session burns tokens rapidly with repeated identical activity", () => {
	const tracker = createCostTracker({
		minPollsSameActivity: 3,
		minBurnStuckMinutes: 2,
		highBurnTokensPerMinute: 5000,
	});
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	const p1 = tracker.evaluate(
		[
			session({
				id: "spin",
				currentActivity: "Retrying npm test",
				tokens: { available: true, totalTokens: 10_000 },
			}),
		],
		new Date(base),
	);
	expect(p1.sessionCosts.spin?.spinning).toBe(false);

	const p2 = tracker.evaluate(
		[
			session({
				id: "spin",
				currentActivity: "Retrying npm test",
				tokens: { available: true, totalTokens: 18_000 },
			}),
		],
		new Date(base + 60_000),
	);
	expect(p2.sessionCosts.spin?.spinning).toBe(false);

	const p3 = tracker.evaluate(
		[
			session({
				id: "spin",
				currentActivity: "Retrying npm test",
				tokens: { available: true, totalTokens: 26_000 },
			}),
		],
		new Date(base + 120_000),
	);
	expect(p3.sessionCosts.spin?.spinning).toBe(true);
	expect(p3.sessionCosts.spin?.spinningReason).toMatch(/tok\/min|burn/i);
	expect(p3.costSummary.spinningCount).toBe(1);

	// Changing activity resets spinning
	const p4 = tracker.evaluate(
		[
			session({
				id: "spin",
				currentActivity: "Writing final commit",
				tokens: { available: true, totalTokens: 28_000 },
			}),
		],
		new Date(base + 180_000),
	);
	expect(p4.sessionCosts.spin?.spinning).toBe(false);
	expect(p4.sessionCosts.spin?.spinningReason).toBeUndefined();
	expect(p4.sessionCosts.spin?.stalledMinutes).toBe(0);
});

test("tracker reports stalledMinutes accurately without falsely flagging zero-burn stalls as spinning", () => {
	const tracker = createCostTracker({
		minPollsSameActivity: 3,
	});
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	let last = tracker.evaluate(
		[
			session({
				id: "stuck",
				currentActivity: "Waiting on build",
				tokens: { available: true, totalTokens: 5_000 },
			}),
		],
		new Date(base),
	);
	for (let m = 1; m <= 11; m++) {
		last = tracker.evaluate(
			[
				session({
					id: "stuck",
					currentActivity: "Waiting on build",
					tokens: { available: true, totalTokens: 5_000 },
				}),
			],
			new Date(base + m * 60_000),
		);
	}
	expect(last.sessionCosts.stuck?.spinning).toBe(false);
	expect(last.sessionCosts.stuck?.stalledMinutes).toBe(11);
	expect(last.costSummary.spinningCount).toBe(0);
});

test("idle and finished sessions are never flagged as spinning", () => {
	const tracker = createCostTracker({
		minPollsSameActivity: 2,
	});
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	for (const offsetMin of [0, 1, 2]) {
		const res = tracker.evaluate(
			[
				session({
					id: "idle-1",
					status: "idle",
					currentActivity: "Idle",
					tokens: { available: true, totalTokens: 1_000 },
				}),
				session({
					id: "fin-1",
					status: "finished",
					currentActivity: "Done",
					tokens: { available: true, totalTokens: 1_000 },
				}),
			],
			new Date(base + offsetMin * 60_000),
		);
		expect(res.sessionCosts["idle-1"]?.spinning).toBe(false);
		expect(res.sessionCosts["fin-1"]?.spinning).toBe(false);
		expect(res.sessionCosts["idle-1"]?.stalledMinutes).toBe(0);
		expect(res.sessionCosts["fin-1"]?.stalledMinutes).toBe(0);
		expect(res.costSummary.spinningCount).toBe(0);
	}
});

test("polling gaps above 2 minutes reset stalled baseline instead of treating sleep as a stall", () => {
	const tracker = createCostTracker({
		minPollsSameActivity: 3,
	});
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	tracker.evaluate(
		[
			session({
				id: "sleepy",
				currentActivity: "Running tests",
				tokens: { available: true, totalTokens: 1_000 },
			}),
		],
		new Date(base),
	);
	tracker.evaluate(
		[
			session({
				id: "sleepy",
				currentActivity: "Running tests",
				tokens: { available: true, totalTokens: 1_000 },
			}),
		],
		new Date(base + 60_000),
	);
	// 20-minute laptop sleep gap must reset baseline to 0
	const afterSleep = tracker.evaluate(
		[
			session({
				id: "sleepy",
				currentActivity: "Running tests",
				tokens: { available: true, totalTokens: 1_000 },
			}),
		],
		new Date(base + 21 * 60_000),
	);
	expect(afterSleep.sessionCosts.sleepy?.stalledMinutes).toBe(0);
	expect(afterSleep.sessionCosts.sleepy?.spinning).toBe(false);
});

test("hasLiveActivity: false, needs_input, and short 3-second token spikes never false-positive as spinning or stalled", () => {
	const tracker = createCostTracker({
		minPollsSameActivity: 3,
		minBurnStuckMinutes: 2,
		highBurnTokensPerMinute: 5000,
		minBurnTokensWhileStuck: 10_000,
	});
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	// 1. Sessions without live activity or waiting for user input across 3 minutes of high burn
	let last = tracker.evaluate([], new Date(base));
	for (let m = 0; m <= 3; m++) {
		last = tracker.evaluate(
			[
				session({
					id: "no-live",
					currentActivity: "RUNNING",
					tokens: { available: true, totalTokens: 10_000 + m * 10_000 },
					capabilities: {
						canKill: true,
						hasTokens: true,
						hasLiveActivity: false,
					},
				}),
				session({
					id: "waiting-human",
					currentActivity: "Waiting for user input",
					attention: {
						state: "needs_input",
						reason: "AskUserQuestion",
					},
					tokens: { available: true, totalTokens: 10_000 + m * 10_000 },
				}),
			],
			new Date(base + m * 60_000),
		);
	}
	expect(last.sessionCosts["no-live"]?.spinning).toBe(false);
	expect(last.sessionCosts["no-live"]?.stalledMinutes).toBe(0);
	expect(last.sessionCosts["waiting-human"]?.spinning).toBe(false);
	expect(last.sessionCosts["waiting-human"]?.stalledMinutes).toBe(0);

	// 2. Short 3-second poll spike (+250 tokens in 3s = 5000 tok/min instant) must not flag spinning
	const spikeBase = base + 10 * 60_000;
	tracker.evaluate(
		[
			session({
				id: "spiky",
				currentActivity: "Tool: Read",
				tokens: { available: true, totalTokens: 10_000 },
			}),
		],
		new Date(spikeBase),
	);
	tracker.evaluate(
		[
			session({
				id: "spiky",
				currentActivity: "Tool: Read",
				tokens: { available: true, totalTokens: 10_000 },
			}),
		],
		new Date(spikeBase + 60_000),
	);
	tracker.evaluate(
		[
			session({
				id: "spiky",
				currentActivity: "Tool: Read",
				tokens: { available: true, totalTokens: 10_000 },
			}),
		],
		new Date(spikeBase + 120_000),
	);
	const spiked = tracker.evaluate(
		[
			session({
				id: "spiky",
				currentActivity: "Tool: Read",
				tokens: { available: true, totalTokens: 10_250 },
			}),
		],
		new Date(spikeBase + 123_000),
	);
	expect(spiked.sessionCosts.spiky?.tokensPerMinute).toBe(5000);
	expect(spiked.sessionCosts.spiky?.spinning).toBe(false);
});

test("slow-burn stalled session tracks stalledMinutes without spinning and active->idle->active resets stalled timer", () => {
	const tracker = createCostTracker({
		minPollsSameActivity: 3,
	});
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	// Slow burn: +10 tokens/min over 12 minutes on unchanged activity (regular 1m polls)
	let slowRes = tracker.evaluate([], new Date(base));
	for (let m = 0; m <= 12; m++) {
		slowRes = tracker.evaluate(
			[
				session({
					id: "slow",
					currentActivity: "Polling status",
					tokens: { available: true, totalTokens: 1_000 + m * 10 },
				}),
			],
			new Date(base + m * 60_000),
		);
	}
	expect(slowRes.sessionCosts.slow?.spinning).toBe(false);
	expect(slowRes.sessionCosts.slow?.stalledMinutes).toBe(12);

	// Transition active -> idle -> active must not carry idle time into stalledMinutes
	tracker.evaluate(
		[session({ id: "flaky", status: "active", currentActivity: "wait" })],
		new Date(base),
	);
	tracker.evaluate(
		[session({ id: "flaky", status: "idle", currentActivity: "wait" })],
		new Date(base + 60_000),
	);
	const resumed = tracker.evaluate(
		[session({ id: "flaky", status: "active", currentActivity: "wait" })],
		new Date(base + 120_000),
	);
	expect(resumed.sessionCosts.flaky?.stalledMinutes).toBe(0);
	expect(resumed.sessionCosts.flaky?.spinning).toBe(false);
});

test("out-of-order evaluate calls (dtMs < 0) preserve newer tracker state instead of overwriting backwards", () => {
	const tracker = createCostTracker({
		minPollsSameActivity: 3,
		highBurnTokensPerMinute: 5_000,
	});
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	// Polls at t=0, t=60s, t=120s establish a spinning session
	tracker.evaluate(
		[
			session({
				id: "s-ooo",
				currentActivity: "Looping",
				tokens: { available: true, totalTokens: 10_000 },
			}),
		],
		new Date(base),
	);
	tracker.evaluate(
		[
			session({
				id: "s-ooo",
				currentActivity: "Looping",
				tokens: { available: true, totalTokens: 20_000 },
			}),
		],
		new Date(base + 60_000),
	);
	const at120 = tracker.evaluate(
		[
			session({
				id: "s-ooo",
				currentActivity: "Looping",
				tokens: { available: true, totalTokens: 30_000 },
			}),
		],
		new Date(base + 120_000),
	);
	expect(at120.sessionCosts["s-ooo"]?.spinning).toBe(true);
	expect(at120.sessionCosts["s-ooo"]?.stalledMinutes).toBe(2);

	// Stale concurrent call arrives with t=90s (dtMs = -30s)
	const stale = tracker.evaluate(
		[
			session({
				id: "s-ooo",
				currentActivity: "Looping",
				tokens: { available: true, totalTokens: 25_000 },
			}),
		],
		new Date(base + 90_000),
	);
	expect(stale.sessionCosts["s-ooo"]?.spinning).toBe(true);
	expect(stale.sessionCosts["s-ooo"]?.stalledMinutes).toBe(2);

	// Next forward call at t=180s continues from t=120s state without reset
	const at180 = tracker.evaluate(
		[
			session({
				id: "s-ooo",
				currentActivity: "Looping",
				tokens: { available: true, totalTokens: 40_000 },
			}),
		],
		new Date(base + 180_000),
	);
	expect(at180.sessionCosts["s-ooo"]?.spinning).toBe(true);
	expect(at180.sessionCosts["s-ooo"]?.stalledMinutes).toBe(3);
	expect(at180.sessionCosts["s-ooo"]?.tokensPerMinute).toBe(10_000);
});

test("an out-of-order degraded evaluation is never stalled and leaves healthy history intact", () => {
	const tracker = createCostTracker({
		minPollsSameActivity: 3,
		highBurnTokensPerMinute: 5_000,
	});
	const base = Date.parse("2026-10-29T12:00:00.000Z");
	const evaluate = (seconds: number, tokens: number, degraded = false) =>
		tracker.evaluate(
			[
				session({
					id: "s-ooo-degraded",
					currentActivity: "Looping",
					tokens: { available: true, totalTokens: tokens },
				}),
			],
			new Date(base + seconds * 1000),
			degraded
				? { degradedSessionIds: new Set(["s-ooo-degraded"]) }
				: undefined,
		).sessionCosts["s-ooo-degraded"];

	evaluate(0, 10_000);
	evaluate(60, 20_000);
	expect(evaluate(120, 30_000)?.spinning).toBe(true);

	const stale = evaluate(115, 29_000, true);
	expect(stale?.stalledMinutes).toBe(0);
	expect(stale?.spinning).toBe(false);

	const resumed = evaluate(180, 40_000);
	expect(resumed?.stalledMinutes).toBe(3);
	expect(resumed?.spinning).toBe(true);
	expect(resumed?.tokensPerMinute).toBe(10_000);
});
