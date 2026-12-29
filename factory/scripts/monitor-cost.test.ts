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

test("tracker smooths live tokensPerMinute over a >=30s rolling window and suppresses <30s spikes", () => {
	const tracker = createCostTracker();
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	// First poll (0s span < 30s) -> null instead of durationSeconds fallback
	const r0 = tracker.evaluate(
		[
			session({
				id: "s1",
				durationSeconds: 600,
				tokens: { available: true, totalTokens: 10_000 },
			}),
		],
		new Date(base),
	);
	expect(r0.sessionCosts.s1?.tokensPerMinute).toBeNull();
	expect(r0.costSummary.activeTokensPerMinute).toBeNull();

	// 500ms later, sudden +10,000 token batch flush (would be 1.2M tok/min single-poll) -> still null (<30s)
	const rBurst = tracker.evaluate(
		[
			session({
				id: "s1",
				durationSeconds: 601,
				currentActivity: "running tests",
				tokens: { available: true, totalTokens: 20_000 },
			}),
		],
		new Date(base + 500),
	);
	expect(rBurst.sessionCosts.s1?.tokensPerMinute).toBeNull();
	expect(rBurst.costSummary.activeTokensPerMinute).toBeNull();

	// 29.9s span is still below 30s threshold -> null
	const r29 = tracker.evaluate(
		[
			session({
				id: "s1",
				durationSeconds: 630,
				currentActivity: "running tests",
				tokens: { available: true, totalTokens: 22_000 },
			}),
		],
		new Date(base + 29_900),
	);
	expect(r29.sessionCosts.s1?.tokensPerMinute).toBeNull();

	// At exactly 30s span, oldest={0, 10_000}, newest={30_000, 25_000} -> (15_000 / 30_000) * 60_000 = 30_000
	const r30 = tracker.evaluate(
		[
			session({
				id: "s1",
				durationSeconds: 630,
				currentActivity: "running tests",
				tokens: { available: true, totalTokens: 25_000 },
			}),
		],
		new Date(base + 30_000),
	);
	expect(r30.sessionCosts.s1?.tokensPerMinute).toBe(30_000);
	expect(r30.costSummary.activeTokensPerMinute).toBe(30_000);

	// At 90s span, oldest={0, 10_000}, newest={90_000, 28_000} -> (18_000 / 90_000) * 60_000 = 12_000
	const r90 = tracker.evaluate(
		[
			session({
				id: "s1",
				durationSeconds: 690,
				currentActivity: "fixing lint",
				tokens: { available: true, totalTokens: 28_000 },
			}),
		],
		new Date(base + 90_000),
	);
	expect(r90.sessionCosts.s1?.tokensPerMinute).toBe(12_000);
	expect(r90.costSummary.activeTokensPerMinute).toBe(12_000);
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
	// Smoothed across the 123s rolling window: (250 / 123_000) * 60_000 = 122 tok/min (not 5000 spike)
	expect(spiked.sessionCosts.spiky?.tokensPerMinute).toBe(122);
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
	expect(stale.sessionCosts["s-ooo"]?.tokensPerMinute).toBe(10_000);

	// Stale out-of-order idle call still returns tokensPerMinute: null without overwriting newer active state
	const staleIdle = tracker.evaluate(
		[
			session({
				id: "s-ooo",
				status: "idle",
				currentActivity: "Looping",
				tokens: { available: true, totalTokens: 25_000 },
			}),
		],
		new Date(base + 95_000),
	);
	expect(staleIdle.sessionCosts["s-ooo"]?.tokensPerMinute).toBeNull();
	expect(staleIdle.costSummary.activeTokensPerMinute).toBeNull();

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

test("rolling burn-rate window prunes samples older than 5 minutes, ignores negative steps, and handles gaps and high-frequency polls", () => {
	const tracker = createCostTracker();
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	// Poll every minute for 6 minutes: +6k/min for first 5 min, then +0 in minute 6
	const totals = [10_000, 16_000, 22_000, 28_000, 34_000, 40_000, 40_000];
	let res = tracker.evaluate([], new Date(base));
	for (let m = 0; m < totals.length; m++) {
		const total = totals[m] ?? 0;
		res = tracker.evaluate(
			[
				session({
					id: "rolling",
					currentActivity: `step-${m}`,
					tokens: { available: true, totalTokens: total },
				}),
			],
			new Date(base + m * 60_000),
		);
		if (m === 5) {
			// Window [0m..5m]: (40k - 10k) / 5m = 6000 tok/min
			expect(res.sessionCosts.rolling?.tokensPerMinute).toBe(6000);
		}
	}
	// At m=6, sample at m=0 is pruned (>5m old); window [1m..6m]: (40k - 16k) / 5m = 4800 tok/min
	expect(res.sessionCosts.rolling?.tokensPerMinute).toBe(4800);

	// Same-timestamp (dtMs === 0) update refreshes the latest sample without corrupting span
	const sameTs = tracker.evaluate(
		[
			session({
				id: "rolling",
				currentActivity: "step-6",
				tokens: { available: true, totalTokens: 41_000 },
			}),
		],
		new Date(base + 6 * 60_000),
	);
	// Window [1m..6m]: (41k - 16k) / 5m = 5000 tok/min
	expect(sameTs.sessionCosts.rolling?.tokensPerMinute).toBe(5000);

	// A counter reset adds nothing, but earlier rises in the window still count:
	// window [2m..7m] = (6k + 6k + 6k + 1k) / 5m = 3800 tok/min
	const resetDelta = tracker.evaluate(
		[
			session({
				id: "rolling",
				currentActivity: "step-7",
				tokens: { available: true, totalTokens: 5_000 },
			}),
		],
		new Date(base + 7 * 60_000),
	);
	expect(resetDelta.sessionCosts.rolling?.tokensPerMinute).toBe(3800);

	// Polling gap > 5 minutes prunes all old samples and waits for 30s of fresh history
	const afterGap = tracker.evaluate(
		[
			session({
				id: "rolling",
				currentActivity: "step-after-gap",
				tokens: { available: true, totalTokens: 50_000 },
			}),
		],
		new Date(base + 15 * 60_000),
	);
	expect(afterGap.sessionCosts.rolling?.tokensPerMinute).toBeNull();

	// High-frequency polling (>600 samples across 30s) stays bounded without losing the 30s span
	const hfBase = base + 30 * 60_000;
	let hfRes = tracker.evaluate([], new Date(hfBase));
	for (let i = 0; i <= 600; i++) {
		hfRes = tracker.evaluate(
			[
				session({
					id: "hf",
					currentActivity: `tick-${i}`,
					tokens: { available: true, totalTokens: 1_000 + i * 10 },
				}),
			],
			new Date(hfBase + i * 50), // 600 * 50ms = 30,000ms
		);
	}
	// Total delta = 6000 tokens over 30s -> 12,000 tok/min
	expect(hfRes.sessionCosts.hf?.tokensPerMinute).toBe(12_000);

	// Custom minBurnRateWindowMs option is respected
	const customTracker = createCostTracker({ minBurnRateWindowMs: 45_000 });
	customTracker.evaluate(
		[
			session({
				id: "custom",
				tokens: { available: true, totalTokens: 1_000 },
			}),
		],
		new Date(base),
	);
	const at30 = customTracker.evaluate(
		[
			session({
				id: "custom",
				tokens: { available: true, totalTokens: 4_000 },
			}),
		],
		new Date(base + 30_000),
	);
	expect(at30.sessionCosts.custom?.tokensPerMinute).toBeNull();
	const at45 = customTracker.evaluate(
		[
			session({
				id: "custom",
				tokens: { available: true, totalTokens: 5_500 },
			}),
		],
		new Date(base + 45_000),
	);
	// (4500 / 45_000) * 60_000 = 6000
	expect(at45.sessionCosts.custom?.tokensPerMinute).toBe(6000);
});

test("idle and finished sessions always report tokensPerMinute: null even with token deltas and contribute 0 to activeTokensPerMinute", () => {
	const tracker = createCostTracker();
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	// Poll 0: establish baseline for active, idle, and finished sessions
	const r0 = tracker.evaluate(
		[
			session({
				id: "act",
				status: "active",
				tokens: { available: true, totalTokens: 10_000 },
			}),
			session({
				id: "idl",
				status: "idle",
				tokens: { available: true, totalTokens: 10_000 },
			}),
			session({
				id: "fin",
				status: "finished",
				tokens: { available: true, totalTokens: 10_000 },
			}),
		],
		new Date(base),
	);
	expect(r0.sessionCosts.act?.tokensPerMinute).toBeNull();
	expect(r0.sessionCosts.idl?.tokensPerMinute).toBeNull();
	expect(r0.sessionCosts.fin?.tokensPerMinute).toBeNull();
	expect(r0.costSummary.activeTokensPerMinute).toBeNull();

	// Poll 1 (+60s): all three report newly observed token deltas
	const r1 = tracker.evaluate(
		[
			session({
				id: "act",
				status: "active",
				tokens: { available: true, totalTokens: 16_000 }, // +6000/min
			}),
			session({
				id: "idl",
				status: "idle",
				tokens: { available: true, totalTokens: 30_000 }, // +20,000 delta while idle
			}),
			session({
				id: "fin",
				status: "finished",
				tokens: { available: true, totalTokens: 50_000 }, // +40,000 delta while finished
			}),
		],
		new Date(base + 60_000),
	);
	expect(r1.sessionCosts.act?.tokensPerMinute).toBe(6000);
	expect(r1.sessionCosts.idl?.tokensPerMinute).toBeNull();
	expect(r1.sessionCosts.fin?.tokensPerMinute).toBeNull();
	// Only active session contributes; idle & finished contribute 0
	expect(r1.costSummary.activeTokensPerMinute).toBe(6000);

	// Transitioning active -> idle (even with a final token flush) immediately reports null
	const r2 = tracker.evaluate(
		[
			session({
				id: "act",
				status: "idle",
				tokens: { available: true, totalTokens: 20_000 },
			}),
			session({
				id: "fin",
				status: "finished",
				tokens: { available: true, totalTokens: 55_000 },
			}),
		],
		new Date(base + 120_000),
	);
	expect(r2.sessionCosts.act?.tokensPerMinute).toBeNull();
	expect(r2.sessionCosts.fin?.tokensPerMinute).toBeNull();
	expect(r2.costSummary.activeTokensPerMinute).toBeNull();

	// Resuming active after idle starts a fresh 30s window instead of carrying idle samples
	const r3 = tracker.evaluate(
		[
			session({
				id: "act",
				status: "active",
				tokens: { available: true, totalTokens: 21_000 },
			}),
		],
		new Date(base + 180_000),
	);
	expect(r3.sessionCosts.act?.tokensPerMinute).toBeNull();
	expect(r3.costSummary.activeTokensPerMinute).toBeNull();

	const r4 = tracker.evaluate(
		[
			session({
				id: "act",
				status: "active",
				tokens: { available: true, totalTokens: 24_000 },
			}),
		],
		new Date(base + 210_000), // 30s after resuming
	);
	expect(r4.sessionCosts.act?.tokensPerMinute).toBe(6000);
});

const POLL_BASE = Date.parse("2026-10-29T12:00:00.000Z");

/** Polls one active session and returns its burn rate at `offsetMs`. */
function pollRate(
	tracker: ReturnType<typeof createCostTracker>,
	offsetMs: number,
	totalTokens: number | null,
): number | null | undefined {
	const result = tracker.evaluate(
		[
			session({
				id: "p",
				tokens:
					totalTokens === null
						? { available: false, reason: "gap" }
						: { available: true, totalTokens },
			}),
		],
		new Date(POLL_BASE + offsetMs),
	);
	return result.sessionCosts.p?.tokensPerMinute;
}

test("burn rate keeps accumulating after a token-count drop such as context compaction", () => {
	const tracker = createCostTracker();
	const totals = [100_000, 110_000, 120_000, 20_000, 30_000, 40_000];

	const rates = totals.map((total, i) => pollRate(tracker, i * 30_000, total));

	expect(rates).toEqual([null, 20_000, 20_000, 13_333.3, 15_000, 16_000]);
});

test("rises on both sides of a drop survive collapsing samples into one time bucket", () => {
	const tracker = createCostTracker();
	pollRate(tracker, 0, 100_000);
	pollRate(tracker, 30_000, 110_000);
	pollRate(tracker, 30_100, 120_000);
	pollRate(tracker, 30_200, 20_000);
	pollRate(tracker, 30_300, 30_000);

	// +10k +10k (drop) +10k +10k = 40k over 30.4s
	expect(pollRate(tracker, 30_400, 40_000)).toBe(78_947.4);
});

test("a 10ms polling burst does not erase older samples or collapse the retained span", () => {
	const tracker = createCostTracker();
	// 100 tok/s until 270s, then 500 tok/s
	const totalAt = (ms: number): number =>
		ms <= 270_000 ? ms / 10 : 27_000 + (ms - 270_000) / 2;

	for (let ms = 0; ms <= 270_000; ms += 3_000) {
		pollRate(tracker, ms, totalAt(ms));
	}
	for (let ms = 270_010; ms <= 300_000; ms += 10) {
		pollRate(tracker, ms, totalAt(ms));
	}

	// t=0 expires, so the window is [3s..301s]: (42_500 - 300) / 298s
	expect(pollRate(tracker, 301_000, totalAt(301_000))).toBe(8496.6);
});

test("exceeding the sample cap keeps the oldest part of the window", () => {
	const tracker = createCostTracker();
	// All growth happens in the first minute, so losing old samples lowers the rate
	const totalAt = (ms: number): number => Math.min(ms, 60_000) / 10;

	// Paired polls 1ms apart defeat time-bucket collapsing and overflow the cap
	for (let ms = 0; ms < 300_000; ms += 588) {
		pollRate(tracker, ms, totalAt(ms));
		pollRate(tracker, ms + 1, totalAt(ms + 1));
	}
	const rate = pollRate(tracker, 301_000, totalAt(301_000));

	// Oldest retained sample lies within [1s, 2.5s]
	expect(rate).toBeGreaterThanOrEqual(1155);
	expect(rate).toBeLessThanOrEqual(1180);
});

test("unavailable tokens on an active session restart the 30s warmup", () => {
	const tracker = createCostTracker();
	pollRate(tracker, 0, 10_000);

	expect(pollRate(tracker, 20_000, null)).toBeNull();
	expect(pollRate(tracker, 40_000, 20_000)).toBeNull();
	expect(pollRate(tracker, 69_999, 22_000)).toBeNull();
	// Fresh span [40s..70s]: 3k / 30s
	expect(pollRate(tracker, 70_000, 23_000)).toBe(6000);
});

test("a short custom burnRateWindowMs drops samples older than that window", () => {
	const tracker = createCostTracker({ burnRateWindowMs: 60_000 });
	pollRate(tracker, 0, 0);
	pollRate(tracker, 30_000, 30_000);
	pollRate(tracker, 60_000, 33_000);

	// t=0 is outside [30s..90s]: (36k - 30k) / 60s
	expect(pollRate(tracker, 90_000, 36_000)).toBe(6000);
});

test("burnRateWindowMs floors at minBurnRateWindowMs so long warmups still emit", () => {
	const tracker = createCostTracker({
		minBurnRateWindowMs: 360_000,
		burnRateWindowMs: 60_000,
	});
	for (let m = 0; m < 6; m++) {
		expect(pollRate(tracker, m * 60_000, m * 1_000)).toBeNull();
	}

	expect(pollRate(tracker, 360_000, 6_000)).toBe(1000);
	expect(pollRate(tracker, 420_000, 7_000)).toBe(1000);
});

test("cursor-ide pricingNote describes default baseline accurately without claiming token counts are unavailable", () => {
	const rates = PROVIDER_PRICING_PER_MILLION["cursor-ide"];
	expect(rates).toBeDefined();
	// Numeric USD rates stay identical to DEFAULT_PRICING (out of scope to alter rates)
	expect(rates?.input).toBe(DEFAULT_PRICING.input);
	expect(rates?.output).toBe(DEFAULT_PRICING.output);
	expect(rates?.cacheRead).toBe(DEFAULT_PRICING.cacheRead);
	expect(rates?.cacheWrite).toBe(DEFAULT_PRICING.cacheWrite);
	expect(rates?.blended).toBe(DEFAULT_PRICING.blended);
	expect(rates?.note).not.toMatch(/unavailable/i);
	expect(rates?.note).toMatch(/baseline/i);

	const tracker = createCostTracker();

	// 1. Session-fallback byProvider path
	const fallbackRes = tracker.evaluate(
		[
			session({
				id: "ide-ctx",
				provider: "cursor-ide",
				runtime: "ide",
				startedAt: "2026-10-29T11:00:00.000Z",
				tokens: { available: true, totalTokens: 250_000 },
			}),
		],
		NOW,
	);
	const fallbackIde = fallbackRes.costSummary.byProvider.find(
		(p) => p.provider === "cursor-ide",
	);
	expect(fallbackIde).toBeDefined();
	expect(fallbackIde?.pricingNote).not.toMatch(/unavailable/i);
	expect(fallbackIde?.pricingNote).toMatch(/baseline/i);
	expect(fallbackIde?.pricingNote).toMatch(/context|transcript|tokens/i);

	// 2. Disk-backed monthlyTokens byProvider path
	const monthlyRes = tracker.evaluate([], NOW, {
		monthlyTokens: {
			month: "2026-10",
			monthLabel: "Oct 2026",
			totalTokens: 500_000,
			byProvider: [
				{
					provider: "cursor-ide",
					totalTokens: 500_000,
					sessionCount: 3,
				},
			],
		},
	});
	const monthlyIde = monthlyRes.costSummary.byProvider.find(
		(p) => p.provider === "cursor-ide",
	);
	expect(monthlyIde).toBeDefined();
	expect(monthlyIde?.pricingNote).not.toMatch(/unavailable/i);
	expect(monthlyIde?.pricingNote).toMatch(/baseline/i);
	expect(monthlyIde?.pricingNote).toMatch(/context|transcript|tokens/i);
});
