import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CostSummary, SessionCostTelemetry } from "./monitor-cost";
import {
	DEFAULT_GUARDRAILS_CONFIG,
	GuardrailsConfig,
	createGuardrailEnforcer,
	evaluateGuardrails,
	guardrailsConfigPath,
	loadGuardrailsConfig,
	saveGuardrailsConfig,
} from "./monitor-guardrails";
import type { AgentSession } from "./monitor-types";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "monitor-guardrails-"));
	dirs.push(dir);
	return dir;
}

function session(over: Partial<AgentSession> & { id: string }): AgentSession {
	return {
		provider: "delivery",
		runtime: "local",
		status: "active",
		startedAt: "2026-10-29T11:00:00.000Z",
		durationSeconds: 3600,
		task: "work",
		currentActivity: "running",
		tokens: { available: true, totalTokens: 10_000 },
		capabilities: { canKill: true, hasTokens: true, hasLiveActivity: true },
		...over,
	};
}

function costSummary(over: Partial<CostSummary> = {}): CostSummary {
	return {
		month: "2026-10",
		monthlyUsd: 10,
		activeTokensPerMinute: 100,
		spinningCount: 0,
		measuredSessions: 1,
		unmeasuredSessions: 0,
		byProvider: [],
		...over,
	};
}

function cost(over: Partial<SessionCostTelemetry> = {}): SessionCostTelemetry {
	return {
		estimatedUsd: 1.5,
		pricingSource: "blended",
		tokensPerMinute: 500,
		spinning: false,
		stalledMinutes: 0,
		...over,
	};
}

test("loadGuardrailsConfig returns safe defaults when file is absent and persists round-trip", async () => {
	const root = tempDir();
	const path = guardrailsConfigPath(join(root, ".delivery"));
	expect(path).toBe(join(root, ".delivery", "monitor-guardrails.json"));

	const defaults = await loadGuardrailsConfig(path);
	expect(defaults).toEqual(DEFAULT_GUARDRAILS_CONFIG);
	expect(defaults.enabled).toBe(false);
	expect(defaults.autoStopSpinning).toBe(false);

	const updated: GuardrailsConfig = {
		enabled: true,
		maxStalledMinutes: 20,
		autoStopSpinning: true,
		monthlyUsdAlertThreshold: 250.5,
		maxActiveCap: 6,
	};
	await saveGuardrailsConfig(path, updated);
	expect(await loadGuardrailsConfig(path)).toEqual(updated);
});

test("GuardrailsConfig rejects invalid thresholds and unknown keys", async () => {
	for (const bad of [
		{ ...DEFAULT_GUARDRAILS_CONFIG, maxStalledMinutes: 0 },
		{ ...DEFAULT_GUARDRAILS_CONFIG, maxStalledMinutes: -5 },
		{ ...DEFAULT_GUARDRAILS_CONFIG, monthlyUsdAlertThreshold: -1 },
		{ ...DEFAULT_GUARDRAILS_CONFIG, maxActiveCap: 0 },
		{ ...DEFAULT_GUARDRAILS_CONFIG, extraKey: true },
	]) {
		expect(GuardrailsConfig.safeParse(bad).success).toBe(false);
	}

	const path = join(tempDir(), "bad.json");
	writeFileSync(path, "{ invalid json");
	await expect(loadGuardrailsConfig(path)).rejects.toThrow();
});

test("evaluateGuardrails is a no-op when disabled", async () => {
	const stopped: string[] = [];
	const result = await evaluateGuardrails({
		config: {
			...DEFAULT_GUARDRAILS_CONFIG,
			enabled: false,
			autoStopSpinning: true,
			monthlyUsdAlertThreshold: 1,
			maxActiveCap: 1,
		},
		sessions: [session({ id: "s1" }), session({ id: "s2" })],
		costSummary: costSummary({ monthlyUsd: 999, spinningCount: 2 }),
		sessionCosts: {
			s1: cost({
				spinning: true,
				spinningReason: "looping",
				stalledMinutes: 30,
			}),
			s2: cost({
				spinning: true,
				spinningReason: "looping",
				stalledMinutes: 30,
			}),
		},
		stopSession: async (s) => {
			stopped.push(s.id);
			return { ok: true, status: "stopped", message: "stopped" };
		},
	});
	expect(result.enabled).toBe(false);
	expect(result.alerts).toEqual([]);
	expect(result.actions).toEqual([]);
	expect(stopped).toEqual([]);
});

test("evaluateGuardrails emits alerts without stopping when autoStopSpinning is false", async () => {
	const stopped: string[] = [];
	const result = await evaluateGuardrails({
		config: {
			enabled: true,
			maxStalledMinutes: 15,
			autoStopSpinning: false,
			monthlyUsdAlertThreshold: 50,
			maxActiveCap: 2,
		},
		sessions: [
			session({ id: "s1" }),
			session({ id: "s2" }),
			session({ id: "s3" }),
		],
		costSummary: costSummary({ monthlyUsd: 75.25, spinningCount: 1 }),
		sessionCosts: {
			s1: cost({
				spinning: true,
				spinningReason: "Burning 8,000 tok/min with unchanged activity for 3m",
				stalledMinutes: 3,
			}),
			s2: cost({ spinning: false, stalledMinutes: 18 }),
			s3: cost({ spinning: false, stalledMinutes: 1 }),
		},
		stopSession: async (s) => {
			stopped.push(s.id);
			return { ok: true, status: "stopped", message: "stopped" };
		},
	});

	expect(result.enabled).toBe(true);
	expect(result.alerts.map((a) => a.kind)).toEqual([
		"monthly_usd_threshold",
		"max_active_cap",
		"spinning_session",
		"stalled_session",
	]);
	expect(result.actions).toEqual([]);
	expect(stopped).toEqual([]);
});

test("evaluateGuardrails with autoStopSpinning stops only canKill spinning/stalled sessions and never kills read-only or monitor sessions", async () => {
	const stopped: string[] = [];
	const result = await evaluateGuardrails({
		config: {
			enabled: true,
			maxStalledMinutes: 15,
			autoStopSpinning: true,
			monthlyUsdAlertThreshold: 500,
			maxActiveCap: 10,
		},
		sessions: [
			session({
				id: "killable-spin",
				capabilities: { canKill: true, hasTokens: true, hasLiveActivity: true },
			}),
			session({
				id: "readonly-spin",
				provider: "cursor-ide",
				runtime: "ide",
				capabilities: {
					canKill: false,
					killReason: "Cursor IDE sessions are read-only",
					hasTokens: false,
					hasLiveActivity: true,
				},
			}),
			session({
				id: "monitor:self",
				provider: "monitor",
				capabilities: {
					canKill: true,
					hasTokens: false,
					hasLiveActivity: true,
				},
			}),
			session({
				id: "healthy-active",
				capabilities: { canKill: true, hasTokens: true, hasLiveActivity: true },
			}),
			session({
				id: "idle-old",
				status: "idle",
				capabilities: { canKill: true, hasTokens: true, hasLiveActivity: true },
			}),
			session({
				id: "killable-stalled-boom",
				capabilities: { canKill: true, hasTokens: true, hasLiveActivity: true },
			}),
		],
		costSummary: costSummary({ monthlyUsd: 20, spinningCount: 3 }),
		sessionCosts: {
			"killable-spin": cost({
				spinning: true,
				spinningReason: "loop",
				stalledMinutes: 4,
			}),
			"readonly-spin": cost({
				spinning: true,
				spinningReason: "loop",
				stalledMinutes: 20,
			}),
			"monitor:self": cost({
				spinning: true,
				spinningReason: "loop",
				stalledMinutes: 20,
			}),
			"healthy-active": cost({ spinning: false, stalledMinutes: 2 }),
			"idle-old": cost({ spinning: false, stalledMinutes: 60 }),
			"killable-stalled-boom": cost({ spinning: false, stalledMinutes: 20 }),
		},
		stopSession: async (s) => {
			stopped.push(s.id);
			if (s.id === "killable-stalled-boom") {
				throw new Error("stop\nfailed\u0007");
			}
			return { ok: true, status: "stopped", message: "stopped by guardrail" };
		},
	});

	expect(stopped).toEqual(["killable-spin", "killable-stalled-boom"]);
	expect(result.actions).toEqual([
		{
			sessionId: "killable-spin",
			action: "stopped",
			reason: "stopped by guardrail",
		},
		{
			sessionId: "readonly-spin",
			action: "skipped",
			reason: "Cursor IDE sessions are read-only",
		},
		{
			sessionId: "monitor:self",
			action: "skipped",
			reason: "Monitor self-protection: cannot stop monitor",
		},
		{
			sessionId: "killable-stalled-boom",
			action: "failed",
			reason: "stop failed",
		},
	]);
});

test("evaluateGuardrails respects monitorSessionIds, hasLiveActivity: false, needs_input, and configured maxStalledMinutes", async () => {
	const stopped: string[] = [];
	const result = await evaluateGuardrails({
		config: {
			enabled: true,
			maxStalledMinutes: 20,
			autoStopSpinning: true,
			monthlyUsdAlertThreshold: 500,
			maxActiveCap: 10,
		},
		sessions: [
			session({ id: "host-session-1" }),
			session({
				id: "no-live-activity",
				capabilities: {
					canKill: true,
					hasTokens: true,
					hasLiveActivity: false,
				},
			}),
			session({
				id: "needs-human",
				attention: { state: "needs_input", reason: "AskUserQuestion" },
			}),
			session({ id: "under-limit" }),
			session({ id: "at-limit" }),
		],
		costSummary: costSummary(),
		sessionCosts: {
			"host-session-1": cost({ spinning: true, spinningReason: "loop" }),
			"no-live-activity": cost({ spinning: true, stalledMinutes: 30 }),
			"needs-human": cost({ spinning: true, stalledMinutes: 30 }),
			"under-limit": cost({ spinning: false, stalledMinutes: 15 }),
			"at-limit": cost({ spinning: false, stalledMinutes: 20 }),
		},
		monitorSessionIds: new Set(["host-session-1"]),
		stopSession: async (s) => {
			stopped.push(s.id);
			return { ok: true, status: "stopped", message: "stopped" };
		},
	});

	expect(stopped).toEqual(["at-limit"]);
	expect(result.alerts.map((a) => [a.sessionId, a.kind])).toEqual([
		["host-session-1", "spinning_session"],
		["at-limit", "stalled_session"],
	]);
	expect(result.actions).toEqual([
		{
			sessionId: "host-session-1",
			action: "skipped",
			reason: "Monitor self-protection: cannot stop monitor",
		},
		{
			sessionId: "at-limit",
			action: "stopped",
			reason: "stopped",
		},
	]);
});

test("createGuardrailEnforcer enforces per-session in-flight lock, cooldown window, and max attempts cap", async () => {
	const enforcer = createGuardrailEnforcer({
		cooldownMs: 60_000,
		maxAttempts: 2,
	});
	const config: GuardrailsConfig = {
		enabled: true,
		maxStalledMinutes: 15,
		autoStopSpinning: true,
		monthlyUsdAlertThreshold: 500,
		maxActiveCap: 10,
	};
	const target = session({ id: "s1" });
	const costs = {
		s1: cost({ spinning: true, spinningReason: "Burning 8,000 tok/min" }),
	};
	const base = Date.parse("2026-10-29T12:00:00.000Z");

	let releaseFirst!: () => void;
	const firstGate = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	let stopCalls = 0;

	// 1. Overlapping concurrent calls: second sees in-flight lock
	const p1 = enforcer.enforce({
		config,
		sessions: [target],
		costSummary: costSummary(),
		sessionCosts: costs,
		now: new Date(base),
		stopSession: async () => {
			stopCalls += 1;
			await firstGate;
			return { ok: false, status: "failed", message: "still running" };
		},
	});
	const p2 = enforcer.enforce({
		config,
		sessions: [target],
		costSummary: costSummary(),
		sessionCosts: costs,
		now: new Date(base + 1_000),
		stopSession: async () => {
			stopCalls += 1;
			return { ok: true, status: "stopped", message: "stopped" };
		},
	});
	const r2 = await p2;
	expect(r2.actions).toEqual([
		{
			sessionId: "s1",
			action: "skipped",
			reason: "Stop already in flight",
		},
	]);
	releaseFirst();
	const r1 = await p1;
	expect(r1.actions).toEqual([
		{
			sessionId: "s1",
			action: "failed",
			reason: "still running",
		},
	]);
	expect(stopCalls).toBe(1);

	// 2. Within cooldown window (30s < 60s): skipped
	const r3 = await enforcer.enforce({
		config,
		sessions: [target],
		costSummary: costSummary(),
		sessionCosts: costs,
		now: new Date(base + 30_000),
		stopSession: async () => {
			stopCalls += 1;
			return { ok: true, status: "stopped", message: "stopped" };
		},
	});
	expect(stopCalls).toBe(1);
	expect(r3.actions[0]?.action).toBe("skipped");
	expect(r3.actions[0]?.reason).toMatch(/cooldown/i);
	// Cooldown skip must not erase the prior stopped action within retention
	expect(enforcer.recentActions(new Date(base + 31_000))).toEqual(r1.actions);

	// 3. After cooldown (61s >= 60s): attempt 2 executes
	const r4 = await enforcer.enforce({
		config,
		sessions: [target],
		costSummary: costSummary(),
		sessionCosts: costs,
		now: new Date(base + 61_000),
		stopSession: async () => {
			stopCalls += 1;
			return { ok: false, status: "failed", message: "still running" };
		},
	});
	expect(stopCalls).toBe(2);
	expect(r4.actions[0]?.action).toBe("failed");

	// 4. After another cooldown (122s): attempt 3 blocked by maxAttempts=2
	const r5 = await enforcer.enforce({
		config,
		sessions: [target],
		costSummary: costSummary(),
		sessionCosts: costs,
		now: new Date(base + 122_000),
		stopSession: async () => {
			stopCalls += 1;
			return { ok: true, status: "stopped", message: "stopped" };
		},
	});
	expect(stopCalls).toBe(2);
	expect(r5.actions[0]?.action).toBe("skipped");
	expect(r5.actions[0]?.reason).toMatch(/attempt/i);
	// Attempt-limit skip must not erase the prior failed outcome within retention
	expect(enforcer.recentActions(new Date(base + 123_000))).toEqual(r4.actions);
});

test("loadGuardrailsConfig and saveGuardrailsConfig reject symlinks and clean up temp files on failure", async () => {
	const root = tempDir();
	const realFile = join(root, "real.json");
	writeFileSync(realFile, JSON.stringify(DEFAULT_GUARDRAILS_CONFIG));

	// Symlinked config file
	const fileLink = join(root, "link.json");
	symlinkSync(realFile, fileLink);
	await expect(loadGuardrailsConfig(fileLink)).rejects.toThrow(/symlink/i);
	await expect(
		saveGuardrailsConfig(fileLink, DEFAULT_GUARDRAILS_CONFIG),
	).rejects.toThrow(/symlink/i);

	// Symlinked parent directory
	const realDir = join(root, "real-dir");
	mkdirSync(realDir);
	const dirLink = join(root, "dir-link");
	symlinkSync(realDir, dirLink);
	const insideDirLink = join(dirLink, "monitor-guardrails.json");
	await expect(loadGuardrailsConfig(insideDirLink)).rejects.toThrow(/symlink/i);
	await expect(
		saveGuardrailsConfig(insideDirLink, DEFAULT_GUARDRAILS_CONFIG),
	).rejects.toThrow(/symlink/i);

	// Atomic write failure (target is a directory) must remove temporary .tmp file
	const failDir = join(root, "fail-parent");
	const targetAsDir = join(failDir, "monitor-guardrails.json");
	mkdirSync(targetAsDir, { recursive: true });
	await expect(
		saveGuardrailsConfig(targetAsDir, DEFAULT_GUARDRAILS_CONFIG),
	).rejects.toThrow();
	const leftovers = readdirSync(failDir).filter((name) =>
		name.endsWith(".tmp"),
	);
	expect(leftovers).toEqual([]);
});
