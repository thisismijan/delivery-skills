import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_MAX_TIMELINE_SAMPLES,
	HUMAN_WAIT_STATES,
	TimelineReport,
	buildTimelineFromSamples,
	buildTimelineFromSnapshots,
	classifySessionState,
	createTimelineRecorder,
} from "./monitor-timeline";
import type { AgentSession, MonitorSnapshot } from "./monitor-types";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "monitor-timeline-"));
	dirs.push(dir);
	return dir;
}

function makeSession(
	id: string,
	over: Partial<AgentSession> = {},
): AgentSession {
	return {
		id,
		provider: "delivery",
		runtime: "local",
		status: "active",
		startedAt: "2026-10-29T10:00:00.000Z",
		durationSeconds: 3600,
		task: `Task ${id}`,
		currentActivity: "Editing code",
		tokens: { available: false, reason: "none" },
		capabilities: { canKill: false, hasTokens: false, hasLiveActivity: true },
		...over,
	};
}

function makeSnapshot(at: string, sessions: AgentSession[]): MonitorSnapshot {
	return {
		generatedAt: at,
		providers: [
			{
				provider: "delivery",
				mode: "available",
				sessionCount: sessions.length,
			},
		],
		sessions,
	};
}

test("classifySessionState maps active, needs_input, idle, finished_unviewed, and finished", () => {
	expect(classifySessionState(makeSession("a", { status: "active" }))).toBe(
		"active",
	);
	expect(
		classifySessionState(
			makeSession("b", {
				status: "active",
				currentActivity: "Waiting for human approval",
			}),
		),
	).toBe("needs_input");
	expect(classifySessionState(makeSession("c", { status: "idle" }))).toBe(
		"idle",
	);
	expect(
		classifySessionState(
			makeSession("d", {
				status: "finished",
				currentActivity: "Ready for review",
			}),
		),
	).toBe("finished_unviewed");
	expect(
		classifySessionState(
			makeSession("e", { status: "finished" }),
			new Set(["other"]),
		),
	).toBe("finished_unviewed");
	expect(
		classifySessionState(
			makeSession("e", { status: "finished" }),
			new Set(["e"]),
		),
	).toBe("finished");
});

test("buildTimelineFromSnapshots reconstructs intervals and computes active and human-wait metrics", () => {
	const snapshots: MonitorSnapshot[] = [
		makeSnapshot("2026-10-29T10:00:00.000Z", [
			makeSession("s1", {
				startedAt: "2026-10-29T10:00:00.000Z",
				status: "active",
				currentActivity: "Running tests",
			}),
			makeSession("s2", {
				provider: "claude-code",
				startedAt: "2026-10-29T10:00:00.000Z",
				status: "idle",
				currentActivity: "Idle for 10m",
			}),
		]),
		makeSnapshot("2026-10-29T10:30:00.000Z", [
			makeSession("s1", {
				startedAt: "2026-10-29T10:00:00.000Z",
				status: "active",
				currentActivity: "Awaiting user input",
			}),
			makeSession("s2", {
				provider: "claude-code",
				startedAt: "2026-10-29T10:00:00.000Z",
				status: "active",
				currentActivity: "Writing patch",
			}),
		]),
		makeSnapshot("2026-10-29T11:00:00.000Z", [
			makeSession("s1", {
				startedAt: "2026-10-29T10:00:00.000Z",
				status: "finished",
				currentActivity: "Done",
			}),
			makeSession("s2", {
				provider: "claude-code",
				startedAt: "2026-10-29T10:00:00.000Z",
				status: "idle",
				currentActivity: "Idle for 15m",
			}),
		]),
	];

	const now = new Date("2026-10-29T11:15:00.000Z");
	const report = buildTimelineFromSnapshots(snapshots, {
		window: "24h",
		now,
		maxSampleGapMs: 60 * 60_000,
	});

	expect(TimelineReport.safeParse(report).success).toBe(true);
	expect(report.window).toBe("24h");
	expect(report.windowHours).toBe(24);
	// s1: 30m active + 30m needs_input + 15m finished => 30m active, 30m wait
	// s2: 30m idle + 30m active + 15m idle => 30m active, 0m wait (idle excluded)
	expect(report.totalActiveMs).toBe(60 * 60_000);
	expect(report.totalHumanWaitMs).toBe(30 * 60_000);
	expect(report.longestWaitSession).toEqual({
		id: "s1",
		provider: "delivery",
		task: "Task s1",
		waitMs: 30 * 60_000,
	});
	// Sorted by highest humanWaitMs first
	expect(report.sessions.map((s) => s.id)).toEqual(["s1", "s2"]);
	expect(report.sessions[0]?.intervals.map((i) => i.state)).toEqual([
		"active",
		"needs_input",
		"finished",
	]);
	expect(report.sessions[1]?.humanWaitMs).toBe(0);
	expect(report.sessions[1]?.intervals.map((i) => i.state)).toEqual([
		"idle",
		"active",
		"idle",
	]);
});

test("24h and 7d windows clip intervals accurately", () => {
	const now = new Date("2026-10-29T12:00:00.000Z");
	const startMs = now.getTime() - 3 * 24 * 60 * 60_000;
	const threeDaysAgo = new Date(startMs).toISOString();
	const stepMs = 10 * 60_000;
	const samples = [];
	for (let t = startMs; t <= now.getTime(); t += stepMs) {
		samples.push({
			at: new Date(t).toISOString(),
			sessions: [
				{
					id: "long-1",
					provider: "delivery",
					runtime: "local" as const,
					task: "Long task",
					state: "needs_input" as const,
					startedAt: threeDaysAgo,
				},
			],
		});
	}

	const day = buildTimelineFromSamples(samples, { window: "24h", now });
	const week = buildTimelineFromSamples(samples, { window: "7d", now });

	expect(day.windowHours).toBe(24);
	expect(day.totalHumanWaitMs).toBe(24 * 3_600_000);
	expect(week.windowHours).toBe(168);
	expect(week.totalHumanWaitMs).toBe(72 * 3_600_000);
});

test("createTimelineRecorder persists JSONL history, enforces ring buffer, and auto-prunes older than 7 days", () => {
	const dir = tempDir();
	const historyPath = join(dir, "monitor-timeline.jsonl");
	const now = new Date("2026-10-29T12:00:00.000Z");
	const eightDaysAgo = new Date(
		now.getTime() - 8 * 24 * 60 * 60_000,
	).toISOString();
	const twoHoursAgo = new Date(now.getTime() - 2 * 3_600_000).toISOString();

	// Pre-seed with an expired line, a corrupt line, and a valid recent line
	writeFileSync(
		historyPath,
		`${[
			JSON.stringify({
				at: eightDaysAgo,
				sessions: [
					{
						id: "old",
						provider: "delivery",
						runtime: "local",
						task: "expired",
						state: "active",
						startedAt: eightDaysAgo,
					},
				],
			}),
			"{not-valid-json",
			JSON.stringify({
				at: twoHoursAgo,
				sessions: [
					{
						id: "recent",
						provider: "delivery",
						runtime: "local",
						task: "still in window",
						state: "needs_input",
						startedAt: twoHoursAgo,
					},
				],
			}),
		].join("\n")}\n`,
	);

	const recorder = createTimelineRecorder({
		historyPath,
		maxSamples: 3,
		now: () => now,
	});

	expect(recorder.getSamples().map((s) => s.at)).toEqual([twoHoursAgo]);

	const t1 = new Date(now.getTime() - 60 * 60_000);
	const t2 = new Date(now.getTime() - 30 * 60_000);
	const t3 = now;
	for (const t of [t1, t2, t3]) {
		recorder.recordSnapshot(
			makeSnapshot(t.toISOString(), [
				makeSession("recent", {
					startedAt: twoHoursAgo,
					status: "active",
				}),
			]),
			t,
		);
	}

	// Ring buffer capped at maxSamples=3
	expect(recorder.getSamples()).toHaveLength(3);
	expect(recorder.getSamples()[0]?.at).toBe(t1.toISOString());

	// Reload from disk and verify persistence & pruning
	const reloaded = createTimelineRecorder({
		historyPath,
		maxSamples: 3,
		now: () => now,
	});
	expect(reloaded.getSamples()).toHaveLength(3);
	const lines = readFileSync(historyPath, "utf8").trim().split("\n");
	expect(lines).toHaveLength(3);
	expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
});

test("classifySessionState prioritizes AgentSession.attention over status and activity patterns", () => {
	const needsInput = makeSession("claude:ask-1", {
		provider: "claude-code",
		status: "active",
		currentActivity: "Running tool",
		attention: {
			state: "needs_input",
			reason: "Waiting for user response (AskUserQuestion)",
		},
	});
	expect(classifySessionState(needsInput)).toBe("needs_input");

	const unviewed = makeSession("cursor-cloud:done-1", {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "finished",
		currentActivity: "Done",
		attention: {
			state: "finished_unviewed",
			reason: "Finished (FINISHED) — not yet viewed",
		},
	});
	expect(classifySessionState(unviewed)).toBe("finished_unviewed");
	expect(classifySessionState(unviewed, new Set(["other"]))).toBe(
		"finished_unviewed",
	);
	expect(classifySessionState(unviewed, new Set(["cursor-cloud:done-1"]))).toBe(
		"finished",
	);

	const report = buildTimelineFromSnapshots(
		[
			makeSnapshot("2026-10-29T10:00:00.000Z", [
				makeSession("claude:ask-1", {
					startedAt: "2026-10-29T10:00:00.000Z",
					status: "active",
					currentActivity: "Running tool",
					attention: {
						state: "needs_input",
						reason: "Waiting for user response (AskUserQuestion)",
					},
				}),
			]),
		],
		{ window: "24h", now: new Date("2026-10-29T10:05:00.000Z") },
	);
	expect(report.totalHumanWaitMs).toBe(5 * 60_000);
	expect(report.sessions[0]?.currentState).toBe("needs_input");
});

test("createTimelineRecorder refuses symlinks at historyPath and parent directory without reading or truncating targets", () => {
	const dir = tempDir();
	const targetPath = join(dir, "external-target.txt");
	const originalContent = "SENSITIVE_CONTENT_MUST_NOT_BE_TRUNCATED\n";
	writeFileSync(targetPath, originalContent);

	const symlinkHistoryPath = join(dir, "monitor-timeline.jsonl");
	symlinkSync(targetPath, symlinkHistoryPath);

	const now = new Date("2026-10-29T12:00:00.000Z");
	const recorder = createTimelineRecorder({
		historyPath: symlinkHistoryPath,
		now: () => now,
	});
	expect(recorder.getSamples()).toEqual([]);
	expect(readFileSync(targetPath, "utf8")).toBe(originalContent);

	recorder.recordSnapshot(
		makeSnapshot(now.toISOString(), [makeSession("s1")]),
		now,
	);
	recorder.prune(new Date(now.getTime() + 10 * 24 * 60 * 60_000));
	expect(readFileSync(targetPath, "utf8")).toBe(originalContent);

	const realParent = join(dir, "real-parent");
	mkdirSync(realParent, { recursive: true });
	const symlinkParent = join(dir, "symlink-parent");
	symlinkSync(realParent, symlinkParent);
	const nestedTarget = join(realParent, "monitor-timeline.jsonl");
	writeFileSync(nestedTarget, originalContent);

	const nestedRecorder = createTimelineRecorder({
		historyPath: join(symlinkParent, "monitor-timeline.jsonl"),
		now: () => now,
	});
	expect(nestedRecorder.getSamples()).toEqual([]);
	nestedRecorder.recordSnapshot(
		makeSnapshot(now.toISOString(), [makeSession("s2")]),
		now,
	);
	expect(readFileSync(nestedTarget, "utf8")).toBe(originalContent);
});

test("createTimelineRecorder bounds startup read size when history file exceeds maxHistoryBytes", () => {
	const dir = tempDir();
	const historyPath = join(dir, "monitor-timeline.jsonl");
	const now = new Date("2026-10-29T12:00:00.000Z");

	const lines: string[] = [];
	for (let i = 0; i < 40; i++) {
		const at = new Date(now.getTime() - (40 - i) * 60_000).toISOString();
		lines.push(
			JSON.stringify({
				at,
				sessions: [
					{
						id: `s-${i}`,
						provider: "delivery",
						runtime: "local",
						task: `Task ${i} ${"x".repeat(60)}`,
						state: "active",
						startedAt: at,
					},
				],
			}),
		);
	}
	writeFileSync(historyPath, `${lines.join("\n")}\n`);

	const recorder = createTimelineRecorder({
		historyPath,
		maxHistoryBytes: 1_024,
		now: () => now,
	});

	const loaded = recorder.getSamples();
	expect(loaded.length).toBeGreaterThan(0);
	expect(loaded.length).toBeLessThan(40);
	expect(loaded[loaded.length - 1]?.sessions[0]?.id).toBe("s-39");
});

test("recordSample throttles unchanged polls by minHeartbeatMs, records state changes immediately, and batches compaction", () => {
	const dir = tempDir();
	const historyPath = join(dir, "monitor-timeline.jsonl");
	const start = new Date("2026-10-29T10:00:00.000Z");

	const recorder = createTimelineRecorder({
		historyPath,
		minHeartbeatMs: 60_000,
		maxSamples: 10,
		compactEveryPruned: 3,
		now: () => start,
	});

	// Poll every 3 seconds with unchanged session state -> only first sample recorded
	for (let sec = 0; sec <= 30; sec += 3) {
		const t = new Date(start.getTime() + sec * 1_000);
		recorder.recordSnapshot(
			makeSnapshot(t.toISOString(), [
				makeSession("s1", { status: "active", durationSeconds: 100 + sec }),
			]),
			t,
		);
	}
	expect(recorder.getSamples()).toHaveLength(1);

	// State change 15s later is recorded immediately despite < 60s
	const tChange = new Date(start.getTime() + 15_000);
	recorder.recordSnapshot(
		makeSnapshot(tChange.toISOString(), [
			makeSession("s1", {
				status: "active",
				attention: { state: "needs_input", reason: "AskUserQuestion" },
			}),
		]),
		tChange,
	);
	expect(recorder.getSamples()).toHaveLength(2);

	// Unchanged heartbeat after 60s IS recorded
	const tHeartbeat = new Date(tChange.getTime() + 60_000);
	recorder.recordSnapshot(
		makeSnapshot(tHeartbeat.toISOString(), [
			makeSession("s1", {
				status: "active",
				attention: { state: "needs_input", reason: "AskUserQuestion" },
			}),
		]),
		tHeartbeat,
	);
	expect(recorder.getSamples()).toHaveLength(3);

	// Fill past maxSamples=10: first 2 prunes append without rewriting; 3rd prune triggers compaction
	let tCursor = tHeartbeat.getTime();
	for (let i = 0; i < 9; i++) {
		tCursor += 60_000;
		const t = new Date(tCursor);
		recorder.recordSnapshot(
			makeSnapshot(t.toISOString(), [makeSession("s1", { status: "active" })]),
			t,
		);
	}
	// 3 + 9 = 12 recorded; 2 pruned (< compactEveryPruned=3), so file still has 12 lines (append-only)
	expect(recorder.getSamples()).toHaveLength(10);
	expect(readFileSync(historyPath, "utf8").trim().split("\n")).toHaveLength(12);

	// 13th sample causes 3rd prune -> triggers atomic compaction down to 10 lines
	tCursor += 60_000;
	const tCompact = new Date(tCursor);
	recorder.recordSnapshot(
		makeSnapshot(tCompact.toISOString(), [
			makeSession("s1", { status: "active" }),
		]),
		tCompact,
	);
	expect(recorder.getSamples()).toHaveLength(10);
	expect(readFileSync(historyPath, "utf8").trim().split("\n")).toHaveLength(10);
});

test("buildTimelineFromSamples caps outage gaps at maxSampleGapMs and DEFAULT_MAX_TIMELINE_SAMPLES covers 7 days", () => {
	expect(DEFAULT_MAX_TIMELINE_SAMPLES).toBeGreaterThanOrEqual(7 * 24 * 60);

	const t0 = new Date("2026-10-28T20:00:00.000Z");
	const t1 = new Date("2026-10-29T08:00:00.000Z"); // 12-hour server outage
	const now = new Date("2026-10-29T08:05:00.000Z");

	const samples = [
		{
			at: t0.toISOString(),
			sessions: [
				{
					id: "s-outage",
					provider: "delivery",
					runtime: "local" as const,
					task: "Overnight task",
					state: "needs_input" as const,
					startedAt: t0.toISOString(),
				},
			],
		},
		{
			at: t1.toISOString(),
			sessions: [
				{
					id: "s-outage",
					provider: "delivery",
					runtime: "local" as const,
					task: "Overnight task",
					state: "needs_input" as const,
					startedAt: t0.toISOString(),
				},
			],
		},
	];

	const report = buildTimelineFromSamples(samples, { window: "24h", now });
	// 10m capped from t0 + 5m from t1..now = 15m (NOT 12h 5m)
	expect(report.totalHumanWaitMs).toBe(15 * 60_000);
	expect(report.sessions[0]?.intervals).toHaveLength(2);
});

test("HUMAN_WAIT_STATES includes only needs_input and finished_unviewed and excludes idle", () => {
	expect(HUMAN_WAIT_STATES.size).toBe(2);
	expect(HUMAN_WAIT_STATES.has("needs_input")).toBe(true);
	expect(HUMAN_WAIT_STATES.has("finished_unviewed")).toBe(true);
	expect(HUMAN_WAIT_STATES.has("idle")).toBe(false);
	expect(HUMAN_WAIT_STATES.has("active")).toBe(false);
	expect(HUMAN_WAIT_STATES.has("finished")).toBe(false);

	const t0 = new Date("2026-10-29T10:00:00.000Z");
	const t1 = new Date("2026-10-29T10:05:00.000Z");
	const now = new Date("2026-10-29T10:10:00.000Z");

	const report = buildTimelineFromSamples(
		[
			{
				at: t0.toISOString(),
				sessions: [
					{
						id: "s-idle",
						provider: "cursor-ide",
						runtime: "ide",
						task: "Long idle chat",
						state: "idle",
						startedAt: "2026-10-29T04:00:00.000Z",
					},
					{
						id: "s-needs",
						provider: "claude-code",
						runtime: "local",
						task: "Needs approval",
						state: "needs_input",
						startedAt: t0.toISOString(),
					},
					{
						id: "s-unviewed",
						provider: "cursor-cloud",
						runtime: "cloud",
						task: "Done unviewed",
						state: "finished_unviewed",
						startedAt: t0.toISOString(),
					},
					{
						id: "s-finished",
						provider: "delivery",
						runtime: "local",
						task: "Already viewed",
						state: "finished",
						startedAt: t0.toISOString(),
					},
				],
			},
			{
				at: t1.toISOString(),
				sessions: [
					{
						id: "s-idle",
						provider: "cursor-ide",
						runtime: "ide",
						task: "Long idle chat",
						state: "idle",
						startedAt: "2026-10-29T04:00:00.000Z",
					},
					{
						id: "s-needs",
						provider: "claude-code",
						runtime: "local",
						task: "Needs approval",
						state: "needs_input",
						startedAt: t0.toISOString(),
					},
					{
						id: "s-unviewed",
						provider: "cursor-cloud",
						runtime: "cloud",
						task: "Done unviewed",
						state: "finished_unviewed",
						startedAt: t0.toISOString(),
					},
					{
						id: "s-finished",
						provider: "delivery",
						runtime: "local",
						task: "Already viewed",
						state: "finished",
						startedAt: t0.toISOString(),
					},
				],
			},
		],
		{ window: "24h", now },
	);

	const byId = new Map(report.sessions.map((row) => [row.id, row]));
	expect(byId.get("s-idle")?.humanWaitMs).toBe(0);
	expect(byId.get("s-idle")?.activeMs).toBe(0);
	expect(byId.get("s-idle")?.intervals[0]?.durationMs).toBe(10 * 60_000);
	expect(byId.get("s-needs")?.humanWaitMs).toBe(10 * 60_000);
	expect(byId.get("s-unviewed")?.humanWaitMs).toBe(10 * 60_000);
	expect(byId.get("s-finished")?.humanWaitMs).toBe(0);
	expect(report.totalHumanWaitMs).toBe(20 * 60_000);
	expect(report.totalActiveMs).toBe(0);
});

test("buildTimelineFromSamples and buildTimelineFromSnapshots never backfill pre-sample startedAt gaps", () => {
	const startedSixHoursEarlier = "2026-10-29T04:00:00.000Z";
	const firstSampleAt = "2026-10-29T10:00:00.000Z";
	const now = new Date("2026-10-29T10:05:00.000Z");

	// Single sample in needs_input with startedAt 6h earlier -> only 5m observed wait
	const singleWait = buildTimelineFromSamples(
		[
			{
				at: firstSampleAt,
				sessions: [
					{
						id: "wait-1",
						provider: "claude-code",
						runtime: "local",
						task: "Old chat now waiting",
						state: "needs_input",
						startedAt: startedSixHoursEarlier,
					},
				],
			},
		],
		{ window: "24h", now },
	);
	expect(singleWait.totalHumanWaitMs).toBe(5 * 60_000);
	expect(singleWait.totalActiveMs).toBe(0);
	expect(singleWait.sessions[0]?.humanWaitMs).toBe(5 * 60_000);
	expect(singleWait.sessions[0]?.intervals).toEqual([
		{
			state: "needs_input",
			start: firstSampleAt,
			end: now.toISOString(),
			durationMs: 5 * 60_000,
		},
	]);

	// Single sample in active with startedAt 6h earlier -> only 5m observed active
	const singleActive = buildTimelineFromSamples(
		[
			{
				at: firstSampleAt,
				sessions: [
					{
						id: "active-1",
						provider: "delivery",
						runtime: "local",
						task: "Old active session",
						state: "active",
						startedAt: startedSixHoursEarlier,
					},
				],
			},
		],
		{ window: "24h", now },
	);
	expect(singleActive.totalActiveMs).toBe(5 * 60_000);
	expect(singleActive.totalHumanWaitMs).toBe(0);
	expect(singleActive.sessions[0]?.intervals[0]?.start).toBe(firstSampleAt);

	// Single instantaneous sample at at === now -> zero observed duration, no backfill
	const instantaneous = buildTimelineFromSamples(
		[
			{
				at: now.toISOString(),
				sessions: [
					{
						id: "instant-1",
						provider: "claude-code",
						runtime: "local",
						task: "Just polled",
						state: "needs_input",
						startedAt: startedSixHoursEarlier,
					},
				],
			},
		],
		{ window: "24h", now },
	);
	expect(instantaneous.sessions).toEqual([]);
	expect(instantaneous.totalHumanWaitMs).toBe(0);
	expect(instantaneous.totalActiveMs).toBe(0);
	expect(instantaneous.longestWaitSession).toBeNull();

	// Multi-sample via buildTimelineFromSnapshots: startedAt 12h before first snapshot
	const multiReport = buildTimelineFromSnapshots(
		[
			makeSnapshot("2026-10-29T10:00:00.000Z", [
				makeSession("multi-1", {
					startedAt: "2026-10-28T22:00:00.000Z",
					status: "finished",
					attention: { state: "finished_unviewed", reason: "Done" },
				}),
			]),
			makeSnapshot("2026-10-29T10:04:00.000Z", [
				makeSession("multi-1", {
					startedAt: "2026-10-28T22:00:00.000Z",
					status: "active",
					currentActivity: "Follow-up",
				}),
			]),
			makeSnapshot("2026-10-29T10:08:00.000Z", [
				makeSession("multi-1", {
					startedAt: "2026-10-28T22:00:00.000Z",
					status: "idle",
					currentActivity: "Idle",
				}),
			]),
		],
		{ window: "24h", now: new Date("2026-10-29T10:10:00.000Z") },
	);
	expect(multiReport.totalHumanWaitMs).toBe(4 * 60_000);
	expect(multiReport.totalActiveMs).toBe(4 * 60_000);
	expect(multiReport.sessions[0]?.intervals.map((i) => i.start)).toEqual([
		"2026-10-29T10:00:00.000Z",
		"2026-10-29T10:04:00.000Z",
		"2026-10-29T10:08:00.000Z",
	]);
});

test("buildTimelineFromSamples strictly clamps intervals and totals to 24h and 7d window bounds", () => {
	const now = new Date("2026-10-29T12:00:00.000Z");
	const tenDaysAgoMs = now.getTime() - 10 * 24 * 3_600_000;
	const futureSampleAt = new Date(now.getTime() + 2 * 3_600_000).toISOString();

	const samples = [
		// Completely outside both 24h and 7d windows
		{
			at: new Date(tenDaysAgoMs).toISOString(),
			sessions: [
				{
					id: "expired-session",
					provider: "delivery",
					runtime: "local" as const,
					task: "Ancient task",
					state: "needs_input" as const,
					startedAt: new Date(tenDaysAgoMs - 3_600_000).toISOString(),
				},
			],
		},
		// Straddles 7d boundary (starts 8 days ago, large maxSampleGapMs bridges across)
		{
			at: new Date(now.getTime() - 8 * 24 * 3_600_000).toISOString(),
			sessions: [
				{
					id: "spanning-session",
					provider: "claude-code",
					runtime: "local" as const,
					task: "Multi-week wait",
					state: "needs_input" as const,
					startedAt: new Date(tenDaysAgoMs).toISOString(),
				},
			],
		},
		// Straddles 24h boundary (starts 36h ago)
		{
			at: new Date(now.getTime() - 36 * 3_600_000).toISOString(),
			sessions: [
				{
					id: "spanning-session",
					provider: "claude-code",
					runtime: "local" as const,
					task: "Multi-week wait",
					state: "needs_input" as const,
					startedAt: new Date(tenDaysAgoMs).toISOString(),
				},
				{
					id: "active-span",
					provider: "delivery",
					runtime: "local" as const,
					task: "Long active run",
					state: "active" as const,
					startedAt: new Date(tenDaysAgoMs).toISOString(),
				},
			],
		},
		// Future sample after windowEnd must be excluded
		{
			at: futureSampleAt,
			sessions: [
				{
					id: "future-only",
					provider: "delivery",
					runtime: "local" as const,
					task: "Future task",
					state: "needs_input" as const,
					startedAt: futureSampleAt,
				},
			],
		},
	];

	for (const win of ["24h", "7d"] as const) {
		const report = buildTimelineFromSamples(samples, {
			window: win,
			now,
			maxSampleGapMs: 10 * 24 * 3_600_000,
		});
		expect(TimelineReport.safeParse(report).success).toBe(true);
		const winStartMs = Date.parse(report.windowStart);
		const winEndMs = Date.parse(report.windowEnd);
		const winSpanMs = report.windowHours * 3_600_000;
		expect(winEndMs - winStartMs).toBe(winSpanMs);

		expect(report.sessions.some((s) => s.id === "expired-session")).toBe(false);
		expect(report.sessions.some((s) => s.id === "future-only")).toBe(false);

		let sumActive = 0;
		let sumWait = 0;
		for (const row of report.sessions) {
			expect(row.activeMs).toBeGreaterThanOrEqual(0);
			expect(row.humanWaitMs).toBeGreaterThanOrEqual(0);
			expect(row.activeMs).toBeLessThanOrEqual(winSpanMs);
			expect(row.humanWaitMs).toBeLessThanOrEqual(winSpanMs);
			expect(row.activeMs + row.humanWaitMs).toBeLessThanOrEqual(winSpanMs);

			let rowActive = 0;
			let rowWait = 0;
			for (const iv of row.intervals) {
				const st = Date.parse(iv.start);
				const en = Date.parse(iv.end);
				expect(st).toBeGreaterThanOrEqual(winStartMs);
				expect(en).toBeLessThanOrEqual(winEndMs);
				expect(en).toBeGreaterThan(st);
				expect(iv.durationMs).toBe(en - st);
				if (iv.state === "active") rowActive += iv.durationMs;
				if (HUMAN_WAIT_STATES.has(iv.state)) rowWait += iv.durationMs;
			}
			expect(row.activeMs).toBe(rowActive);
			expect(row.humanWaitMs).toBe(rowWait);
			sumActive += row.activeMs;
			sumWait += row.humanWaitMs;
		}
		expect(report.totalActiveMs).toBe(sumActive);
		expect(report.totalHumanWaitMs).toBe(sumWait);
		expect(report.longestWaitSession?.waitMs ?? 0).toBeLessThanOrEqual(
			winSpanMs,
		);
	}
});
