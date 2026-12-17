import { expect, test } from "bun:test";
import {
	type AgentSession,
	MonitorSnapshot,
	type SessionProvider,
	aggregateSessions,
	filterSessions,
	sanitizeMessage,
} from "./monitor-types";

const hasControlChar = (text: string | undefined): boolean =>
	[...(text ?? "")].some((c) => {
		const code = c.charCodeAt(0);
		return code < 32 || code === 127;
	});

const NOW = new Date("2026-10-29T12:00:00.000Z");

function session(over: Partial<AgentSession> & { id: string }): AgentSession {
	return {
		provider: "delivery",
		runtime: "local",
		status: "active",
		startedAt: "2026-10-29T11:00:00.000Z",
		durationSeconds: 3600,
		task: "task",
		currentActivity: "working",
		tokens: { available: false, reason: "none" },
		capabilities: { canKill: false, hasTokens: false, hasLiveActivity: true },
		...over,
	};
}

function provider(
	id: string,
	result: Awaited<ReturnType<SessionProvider["listSessions"]>>,
): SessionProvider {
	return { id, listSessions: async () => result };
}

test("healthy and unhealthy providers aggregate together", async () => {
	const snapshot = await aggregateSessions(
		[
			provider("delivery", {
				mode: "available",
				sessions: [session({ id: "a" }), session({ id: "b" })],
			}),
			provider("cursor", { mode: "absent", message: "no host", sessions: [] }),
			provider("codex", { mode: "failed", message: "boom", sessions: [] }),
		],
		NOW,
	);
	expect(snapshot.generatedAt).toBe(NOW.toISOString());
	expect(snapshot.sessions.map((s) => s.id).sort()).toEqual(["a", "b"]);
	expect(snapshot.providers).toEqual([
		{ provider: "delivery", mode: "available", sessionCount: 2 },
		{ provider: "cursor", mode: "absent", message: "no host", sessionCount: 0 },
		{ provider: "codex", mode: "failed", message: "boom", sessionCount: 0 },
	]);
	expect(MonitorSnapshot.safeParse(snapshot).success).toBe(true);
});

test("a provider that throws is marked failed with a sanitized message while others still return", async () => {
	const thrower: SessionProvider = {
		id: "bad",
		listSessions: async () => {
			throw new Error(`line one\n\tline\u0000two ${"x".repeat(300)}`);
		},
	};
	const snapshot = await aggregateSessions(
		[
			thrower,
			provider("delivery", {
				mode: "available",
				sessions: [session({ id: "ok" })],
			}),
		],
		NOW,
	);
	expect(snapshot.sessions.map((s) => s.id)).toEqual(["ok"]);
	const bad = snapshot.providers.find((p) => p.provider === "bad");
	expect(bad?.mode).toBe("failed");
	expect(bad?.sessionCount).toBe(0);
	expect(bad?.message).toBe(`line one line two ${"x".repeat(179)}...`);
	expect(hasControlChar(bad?.message)).toBe(false);
	expect(bad?.message?.length).toBe(200);
	expect(snapshot.providers.find((p) => p.provider === "delivery")?.mode).toBe(
		"available",
	);
});

test("a provider that throws a non-Error value is still failed", async () => {
	const thrower: SessionProvider = {
		id: "weird",
		listSessions: async () => {
			throw "plain string";
		},
	};
	const snapshot = await aggregateSessions([thrower], NOW);
	expect(snapshot.providers[0]?.mode).toBe("failed");
	expect(snapshot.providers[0]?.message).toBe("plain string");
});

test("sanitizeMessage replaces control characters, collapses whitespace, trims and caps length", () => {
	expect(sanitizeMessage("  a\nb\t\tc\u007fd  ")).toBe("a b c d");
	expect(sanitizeMessage("")).toBe("Unknown error");
	expect(sanitizeMessage(" \n\t ")).toBe("Unknown error");
	expect(sanitizeMessage("y".repeat(200))).toBe("y".repeat(200));
	expect(sanitizeMessage("y".repeat(201))).toBe(`${"y".repeat(197)}...`);
});

test("sessions sort active before idle before finished, then oldest start first", async () => {
	const snapshot = await aggregateSessions(
		[
			provider("p1", {
				mode: "available",
				sessions: [
					session({
						id: "fin-old",
						status: "finished",
						startedAt: "2026-10-29T08:00:00.000Z",
					}),
					session({
						id: "act-new",
						status: "active",
						startedAt: "2026-10-29T11:30:00.000Z",
					}),
					session({
						id: "idle-1",
						status: "idle",
						startedAt: "2026-10-29T10:00:00.000Z",
					}),
				],
			}),
			provider("p2", {
				mode: "available",
				sessions: [
					session({
						id: "act-old",
						status: "active",
						startedAt: "2026-10-29T09:00:00.000Z",
					}),
					session({
						id: "fin-new",
						status: "finished",
						startedAt: "2026-10-29T09:30:00.000Z",
					}),
				],
			}),
		],
		NOW,
	);
	expect(snapshot.sessions.map((s) => s.id)).toEqual([
		"act-old",
		"act-new",
		"idle-1",
		"fin-old",
		"fin-new",
	]);
});

test("aggregateSessions output conforms to the snapshot schema with token and delivery fields", async () => {
	const snapshot = await aggregateSessions(
		[
			provider("delivery", {
				mode: "available",
				sessions: [
					session({
						id: "t",
						tokens: { available: true, totalTokens: 42 },
						delivery: {
							runId: "r1",
							key: "WORK-1",
							sandboxed: false,
							runTokens: 42,
						},
					}),
				],
			}),
		],
		NOW,
	);
	const parsed = MonitorSnapshot.safeParse(snapshot);
	expect(parsed.success).toBe(true);
	expect(snapshot.sessions[0]?.tokens).toEqual({
		available: true,
		totalTokens: 42,
	});
	expect(
		MonitorSnapshot.safeParse({ ...snapshot, sessions: [{ id: 1 }] }).success,
	).toBe(false);
});

test("filterSessions narrows by provider, runtime and runId together", () => {
	const all = [
		session({
			id: "1",
			provider: "delivery",
			runtime: "local",
			delivery: { runId: "r1", key: "WORK-1", sandboxed: false },
		}),
		session({
			id: "2",
			provider: "delivery",
			runtime: "local",
			delivery: { runId: "r2", key: "WORK-2", sandboxed: false },
		}),
		session({ id: "3", provider: "cursor", runtime: "cloud" }),
	];
	expect(filterSessions(all, {}).map((s) => s.id)).toEqual(["1", "2", "3"]);
	expect(
		filterSessions(all, { provider: "delivery" }).map((s) => s.id),
	).toEqual(["1", "2"]);
	expect(filterSessions(all, { runtime: "cloud" }).map((s) => s.id)).toEqual([
		"3",
	]);
	expect(filterSessions(all, { runId: "r2" }).map((s) => s.id)).toEqual(["2"]);
	expect(
		filterSessions(all, {
			provider: "delivery",
			runtime: "local",
			runId: "r1",
		}).map((s) => s.id),
	).toEqual(["1"]);
	expect(filterSessions(all, { provider: "cursor", runId: "r1" })).toEqual([]);
});

test("aggregateSessions and filterSessions support runtime ide and provider mode degraded", async () => {
	const snapshot = await aggregateSessions(
		[
			provider("cursor-ide", {
				mode: "degraded",
				message: "workspace db locked\nretrying",
				sessions: [
					session({
						id: "cursor-ide:c1",
						provider: "cursor-ide",
						runtime: "ide",
						capabilities: {
							canKill: false,
							killReason: "Cursor IDE sessions are read-only",
							hasTokens: false,
							hasLiveActivity: true,
						},
					}),
				],
			}),
			provider("delivery", {
				mode: "available",
				sessions: [session({ id: "delivery:r1:W-1", runtime: "local" })],
			}),
		],
		NOW,
	);
	expect(MonitorSnapshot.safeParse(snapshot).success).toBe(true);
	const ideProvider = snapshot.providers.find(
		(p) => p.provider === "cursor-ide",
	);
	expect(ideProvider).toEqual({
		provider: "cursor-ide",
		mode: "degraded",
		message: "workspace db locked retrying",
		sessionCount: 1,
	});
	expect(
		filterSessions(snapshot.sessions, { runtime: "ide" }).map((s) => s.id),
	).toEqual(["cursor-ide:c1"]);
});

test("aggregateSessions accepts needs_input status and sorts it ahead of active", async () => {
	const snapshot = await aggregateSessions(
		[
			provider("claude-code", {
				mode: "available",
				sessions: [
					session({
						id: "act-1",
						status: "active",
						startedAt: "2026-01-01T00:00:00Z",
					}),
					session({
						id: "need-1",
						status: "needs_input",
						startedAt: "2026-01-01T00:05:00Z",
					}),
				],
			}),
		],
		NOW,
	);
	expect(snapshot.providers[0]?.mode).toBe("available");
	expect(snapshot.sessions.map((s) => s.id)).toEqual(["need-1", "act-1"]);
});
