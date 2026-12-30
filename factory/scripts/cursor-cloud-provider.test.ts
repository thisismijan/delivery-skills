import { expect, test } from "bun:test";
import { createCursorCloudProvider } from "./cursor-cloud-provider";
import { startMonitorServer } from "./monitor-server";
import { AgentSession } from "./monitor-types";

const KEY = "crsr_SECRET_key_123";
const B64 = Buffer.from(`${KEY}:`).toString("base64");
const BASIC = `Basic ${B64}`;
const NOW = new Date("2026-12-16T12:00:00.000Z");
const BASE = "https://api.example.test";

interface Call {
	url: string;
	method: string;
	auth: string | null;
	hasSignal: boolean;
}

type Handler = (url: URL, init: RequestInit | undefined) => Response;

function mockFetch(handler: Handler) {
	const calls: Call[] = [];
	const fetchFn = (async (input: unknown, init?: RequestInit) => {
		const url = new URL(String(input));
		const headers = new Headers(init?.headers);
		calls.push({
			url: url.toString(),
			method: init?.method ?? "GET",
			auth: headers.get("authorization"),
			hasSignal: init?.signal !== undefined && init?.signal !== null,
		});
		return handler(url, init);
	}) as unknown as typeof fetch;
	return { fetchFn, calls };
}

const jsonRes = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

const AGENTS = {
	agents: [
		{
			id: "bc-run",
			name: "Build the widget",
			status: "RUNNING",
			createdAt: "2026-12-16T11:00:00.000Z",
			source: { repository: "https://github.com/o/r", ref: "main" },
			target: {
				branchName: "cursor/widget",
				prUrl: "https://github.com/o/r/pull/7",
			},
			summary: "Working on widget",
			usage: { inputTokens: 100, outputTokens: 50 },
		},
		{
			id: "bc-done",
			status: "FINISHED",
			createdAt: "2026-12-16T09:00:00.000Z",
			finishedAt: "2026-12-16T10:00:00.000Z",
			summary: "Fixed the bug",
			target: { branchName: "cursor/fix" },
		},
		{
			id: "bc-idle",
			status: "IDLE",
			createdAt: "2026-12-16T11:30:00.000Z",
			prompt: { text: "Refactor things" },
		},
	],
};

const agentsOnly: Handler = (url) =>
	url.pathname === "/v0/agents" ? jsonRes(AGENTS) : jsonRes({}, 404);

const env = { CURSOR_API_KEY: ` ${KEY} ` };

function assertNoLeak(value: unknown) {
	const text = JSON.stringify(value);
	expect(text).not.toContain(KEY);
	expect(text).not.toContain(B64);
	expect(text).not.toContain(BASIC);
}

test("missing or blank key reports absent without network calls", async () => {
	for (const e of [{}, { CURSOR_API_KEY: "   " }]) {
		const { fetchFn, calls } = mockFetch(agentsOnly);
		const provider = createCursorCloudProvider({ env: e, fetchFn });
		expect(provider.id).toBe("cursor-cloud");
		expect(await provider.listSessions(NOW)).toEqual({
			mode: "absent",
			message: "CURSOR_API_KEY is not set",
			sessions: [],
		});
		expect(calls).toHaveLength(0);
	}
});

test("lists active, idle and finished cloud agents with Basic auth and timeout", async () => {
	const { fetchFn, calls } = mockFetch(agentsOnly);
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	});
	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("available");
	const list = calls.find((c) => new URL(c.url).pathname === "/v0/agents");
	expect(list?.method).toBe("GET");
	expect(list?.auth).toBe(BASIC);
	expect(list?.hasSignal).toBe(true);
	expect(list?.url.startsWith(BASE)).toBe(true);

	const parsed = result.sessions.map((s) => AgentSession.parse(s));
	const byId = new Map(parsed.map((s) => [s.id, s]));
	const run = byId.get("cursor-cloud:bc-run");
	expect(run).toMatchObject({
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
		startedAt: "2026-12-16T11:00:00.000Z",
		durationSeconds: 3600,
		task: "Build the widget",
	});
	expect(run?.currentActivity).toContain("RUNNING");
	expect(run?.currentActivity).toContain("cursor/widget");
	expect(run?.currentActivity).toContain("pull/7");
	expect(run?.capabilities).toEqual({
		canKill: true,
		hasTokens: true,
		hasLiveActivity: true,
	});
	expect(run?.tokens).toEqual({
		available: true,
		totalTokens: 150,
		inputTokens: 100,
		outputTokens: 50,
	});

	const done = byId.get("cursor-cloud:bc-done");
	expect(done?.status).toBe("finished");
	expect(done?.task).toBe("Fixed the bug");
	expect(done?.durationSeconds).toBe(3600);
	expect(done?.capabilities.canKill).toBe(false);
	expect(done?.capabilities.killReason).toBe("Agent has already finished");

	const idle = byId.get("cursor-cloud:bc-idle");
	expect(idle?.status).toBe("idle");
	expect(idle?.task).toBe("Refactor things");
	expect(idle?.capabilities.canKill).toBe(true);
	assertNoLeak(result);
});

test("falls back to the agent id as task and maps terminal statuses", async () => {
	const statuses = ["STOPPED", "FAILED", "EXPIRED", "ERROR", "CREATING"];
	const { fetchFn } = mockFetch((url) =>
		url.pathname === "/v0/agents"
			? jsonRes({
					agents: statuses.map((status, i) => ({
						id: `a${i}`,
						status,
						createdAt: "2026-12-16T11:59:00.000Z",
					})),
				})
			: jsonRes({}, 404),
	);
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(result.sessions.map((s) => s.status)).toEqual([
		"finished",
		"finished",
		"finished",
		"finished",
		"active",
	]);
	expect(result.sessions[0]?.task).toBe("a0");
});

test("403 feature_unavailable on usage degrades to Unavailable without failing", async () => {
	const { fetchFn } = mockFetch((url) => {
		if (url.pathname === "/v0/agents") {
			return jsonRes({
				agents: [
					{ id: "x1", status: "RUNNING", createdAt: "2026-12-16T11:00:00Z" },
				],
			});
		}
		return jsonRes({ error: { code: "feature_unavailable" } }, 403);
	});
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions).toHaveLength(1);
	expect(result.sessions[0]?.tokens).toEqual({
		available: false,
		reason: "Token usage unavailable for this plan (feature_unavailable)",
	});
	expect(result.sessions[0]?.capabilities.hasTokens).toBe(false);
});

test("usage endpoint supplies tokens when the agent payload lacks them", async () => {
	const { fetchFn, calls } = mockFetch((url) => {
		if (url.pathname === "/v0/agents") {
			return jsonRes({
				agents: [
					{ id: "x 2", status: "RUNNING", createdAt: "2026-12-16T11:00:00Z" },
				],
			});
		}
		return jsonRes({ totalTokens: 900, inputTokens: 600, outputTokens: 300 });
	});
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(result.sessions[0]?.tokens).toEqual({
		available: true,
		totalTokens: 900,
		inputTokens: 600,
		outputTokens: 300,
	});
	expect(result.sessions[0]?.capabilities.hasTokens).toBe(true);
	expect(calls.some((c) => c.url.includes("/v0/agents/x%202/usage"))).toBe(
		true,
	);
});

test("usage network errors and malformed bodies degrade to Unavailable", async () => {
	const listing = jsonRes({
		agents: [
			{ id: "x1", status: "RUNNING", createdAt: "2026-12-16T11:00:00Z" },
		],
	});
	const usageHandlers: (() => Response)[] = [
		() => {
			throw new Error(`boom ${KEY}`);
		},
		() => jsonRes("not-an-object"),
		() => jsonRes({ totalTokens: "many" }),
		() => jsonRes({}, 500),
	];
	for (const usage of usageHandlers) {
		const { fetchFn } = mockFetch((url) =>
			url.pathname === "/v0/agents" ? listing.clone() : usage(),
		);
		const result = await createCursorCloudProvider({
			env,
			fetchFn,
			apiBaseUrl: BASE,
		}).listSessions(NOW);
		expect(result.mode).toBe("available");
		expect(result.sessions[0]?.tokens.available).toBe(false);
		assertNoLeak(result);
	}
});

test("401 on the agent list reports failed without leaking credentials", async () => {
	const { fetchFn } = mockFetch(() =>
		jsonRes({ error: `bad key ${KEY} header ${BASIC}` }, 401),
	);
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(result.mode).toBe("failed");
	expect(result.sessions).toEqual([]);
	expect(result.message).toContain("401");
	assertNoLeak(result);
});

test("403 on the agent list reports failed", async () => {
	const { fetchFn } = mockFetch(() => jsonRes({}, 403));
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(result.mode).toBe("failed");
	expect(result.message).toContain("403");
});

test("network errors report failed with scrubbed, sanitized message", async () => {
	const { fetchFn } = mockFetch(() => {
		throw new Error(
			`connect ECONNREFUSED ${KEY}\nAuthorization: ${BASIC} raw=${B64}`,
		);
	});
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(result.mode).toBe("failed");
	expect(result.sessions).toEqual([]);
	expect(result.message).toContain("ECONNREFUSED");
	expect(result.message).not.toMatch(/[\n\r\t]/);
	assertNoLeak(result);
});

test("malformed agent list payload reports failed", async () => {
	const { fetchFn } = mockFetch(() => jsonRes({ nope: true }));
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(result.mode).toBe("failed");
});

test("stopSession posts to the stop endpoint with Basic auth", async () => {
	const { fetchFn, calls } = mockFetch(() => jsonRes({ id: "bc/run" }));
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: `${BASE}/`,
	});
	const result = await provider.stopSession?.("cursor-cloud:bc/run");
	expect(result?.ok).toBe(true);
	expect(calls).toHaveLength(1);
	expect(calls[0]).toMatchObject({
		url: `${BASE}/v0/agents/bc%2Frun/stop`,
		method: "POST",
		auth: BASIC,
		hasSignal: true,
	});
	assertNoLeak(result);
});

test("stopSession failure is credential-scrubbed", async () => {
	const { fetchFn } = mockFetch(() =>
		jsonRes({ error: `nope ${KEY} ${B64}` }, 409),
	);
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	});
	const result = await provider.stopSession?.("cursor-cloud:bc-run");
	expect(result?.ok).toBe(false);
	expect(result?.message).toContain("409");
	assertNoLeak(result);

	const thrown = createCursorCloudProvider({
		env,
		apiBaseUrl: BASE,
		fetchFn: (async () => {
			throw new Error(`socket ${KEY} ${BASIC}`);
		}) as unknown as typeof fetch,
	});
	const second = await thrown.stopSession?.("cursor-cloud:bc-run");
	expect(second?.ok).toBe(false);
	assertNoLeak(second);
});

test("stopSession rejects foreign ids and a missing key without network calls", async () => {
	const { fetchFn, calls } = mockFetch(() => jsonRes({}));
	const provider = createCursorCloudProvider({ env, fetchFn });
	expect((await provider.stopSession?.("delivery:r:K"))?.ok).toBe(false);
	expect((await provider.stopSession?.("cursor-cloud:"))?.ok).toBe(false);
	const keyless = createCursorCloudProvider({ env: {}, fetchFn });
	const result = await keyless.stopSession?.("cursor-cloud:bc-run");
	expect(result).toEqual({ ok: false, message: "CURSOR_API_KEY is not set" });
	expect(calls).toHaveLength(0);
});

test("monitor server registers the cursor-cloud provider by default", async () => {
	const saved = process.env.CURSOR_API_KEY;
	// biome-ignore lint/performance/noDelete: unset env var must be truly absent
	delete process.env.CURSOR_API_KEY;
	const handle = startMonitorServer({ repoRoot: "/nonexistent", port: 0 });
	try {
		const res = await fetch(`${handle.url}/api/sessions`);
		const body = (await res.json()) as {
			providers: { provider: string; mode: string }[];
		};
		const cloud = body.providers.find((p) => p.provider === "cursor-cloud");
		expect(cloud?.mode).toBe("absent");
	} finally {
		handle.stop();
		if (saved !== undefined) process.env.CURSOR_API_KEY = saved;
	}
});

test("usage lookups skip finished agents and run concurrently under one deadline", async () => {
	const usageCalls: string[] = [];
	const { fetchFn } = mockFetch((url) => {
		if (url.pathname === "/v0/agents") {
			return jsonRes({
				agents: [
					{ id: "f1", status: "FINISHED", createdAt: "2026-12-16T11:00:00Z" },
					{ id: "r1", status: "RUNNING", createdAt: "2026-12-16T11:00:00Z" },
					{ id: "i1", status: "IDLE", createdAt: "2026-12-16T11:00:00Z" },
				],
			});
		}
		usageCalls.push(url.pathname);
		return jsonRes({ totalTokens: 5 });
	});
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(usageCalls.sort()).toEqual([
		"/v0/agents/i1/usage",
		"/v0/agents/r1/usage",
	]);
	const finished = result.sessions.find((s) => s.id.endsWith("f1"));
	expect(finished?.tokens.available).toBe(false);
});

test("a slow usage endpoint times out within the shared budget without failing", async () => {
	const fetchFn = ((input: unknown, init?: RequestInit) => {
		const url = new URL(String(input));
		if (url.pathname === "/v0/agents") {
			return Promise.resolve(
				jsonRes({
					agents: ["a", "b", "c"].map((id) => ({
						id,
						status: "RUNNING",
						createdAt: "2026-12-16T11:00:00Z",
					})),
				}),
			);
		}
		return new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () =>
				reject(new Error(`aborted ${KEY}`)),
			);
		});
	}) as unknown as typeof fetch;
	const started = Date.now();
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
		usageTimeoutMs: 60,
	}).listSessions(NOW);
	expect(Date.now() - started).toBeLessThan(500);
	expect(result.mode).toBe("available");
	expect(result.sessions).toHaveLength(3);
	for (const s of result.sessions) {
		expect(s.tokens.available).toBe(false);
		expect(s.capabilities.hasTokens).toBe(false);
	}
	assertNoLeak(result);
});

test("follows nextCursor pagination, stops on repeated cursors and caps pages", async () => {
	const { fetchFn, calls } = mockFetch((url) => {
		const cursor = url.searchParams.get("cursor");
		const agent = (id: string) => ({
			id,
			status: "FINISHED",
			createdAt: "2026-12-16T11:00:00Z",
		});
		if (cursor === null) {
			return jsonRes({ agents: [agent("p1")], nextCursor: "c 1" });
		}
		if (cursor === "c 1") {
			return jsonRes({ agents: [agent("p2")], nextCursor: "c2" });
		}
		return jsonRes({ agents: [agent("p3")], nextCursor: "c2" });
	});
	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(result.sessions.map((s) => s.id)).toEqual([
		"cursor-cloud:p1",
		"cursor-cloud:p2",
		"cursor-cloud:p3",
	]);
	expect(calls.map((c) => c.url)).toContain(`${BASE}/v0/agents?cursor=c%201`);

	let n = 0;
	const endless = mockFetch(() =>
		jsonRes({ agents: [], nextCursor: `n${n++}` }),
	);
	await createCursorCloudProvider({
		env,
		fetchFn: endless.fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);
	expect(endless.calls).toHaveLength(5);
});

test("stops polling /usage on subsequent refreshes after all usage lookups return 404", async () => {
	const usageCalls: string[] = [];
	const { fetchFn } = mockFetch((url) => {
		if (url.pathname === "/v0/agents") {
			return jsonRes({
				agents: [
					{ id: "r1", status: "RUNNING", createdAt: "2026-12-16T11:00:00Z" },
					{ id: "r2", status: "RUNNING", createdAt: "2026-12-16T11:05:00Z" },
				],
			});
		}
		usageCalls.push(url.pathname);
		return jsonRes({ message: "Route not found", statusCode: 404 }, 404);
	});
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	});

	const first = await provider.listSessions(NOW);
	expect(first.mode).toBe("available");
	expect(usageCalls).toHaveLength(2);

	const second = await provider.listSessions(NOW);
	expect(second.mode).toBe("available");
	expect(usageCalls).toHaveLength(2);
	expect(second.sessions.every((s) => !s.tokens.available)).toBe(true);
});

test("HTTP 429 with integer Retry-After retains last-good sessions in degraded mode, skips upstream fetches during backoff, and recovers after expiry", async () => {
	let phase: "ok1" | "rate-limit" | "ok2" = "ok1";
	const { fetchFn, calls } = mockFetch((url) => {
		if (url.pathname !== "/v0/agents") return jsonRes({}, 404);
		if (phase === "ok1") return jsonRes(AGENTS);
		if (phase === "rate-limit") {
			return new Response(
				JSON.stringify({ error: `rate limited ${KEY}\n${BASIC}` }),
				{
					status: 429,
					headers: {
						"Content-Type": "application/json",
						"Retry-After": "45",
					},
				},
			);
		}
		return jsonRes({
			agents: [
				{
					id: "bc-recovered",
					name: "Recovered agent",
					status: "RUNNING",
					createdAt: "2026-12-16T12:01:00.000Z",
				},
			],
		});
	});
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	});

	// Initial successful snapshot establishes last-good sessions
	const first = await provider.listSessions(NOW);
	expect(first.mode).toBe("available");
	expect(first.sessions.map((s) => s.id)).toEqual([
		"cursor-cloud:bc-run",
		"cursor-cloud:bc-done",
		"cursor-cloud:bc-idle",
	]);
	const callsAfterFirst = calls.filter(
		(c) => new URL(c.url).pathname === "/v0/agents",
	).length;
	expect(callsAfterFirst).toBe(1);

	// Subsequent call hits HTTP 429 with Retry-After: 45
	phase = "rate-limit";
	const t1 = new Date(NOW.getTime() + 10_000);
	const degraded1 = await provider.listSessions(t1);
	expect(degraded1.mode).toBe("degraded");
	expect(degraded1.sessions.map((s) => s.id)).toEqual([
		"cursor-cloud:bc-run",
		"cursor-cloud:bc-done",
		"cursor-cloud:bc-idle",
	]);
	expect(degraded1.message).toContain("429");
	expect(degraded1.message).not.toMatch(/[\n\r\t]/);
	assertNoLeak(degraded1);
	const callsAfter429 = calls.filter(
		(c) => new URL(c.url).pathname === "/v0/agents",
	).length;
	expect(callsAfter429).toBe(2);

	// During the 45s backoff window (t1 + 44s), skip upstream fetches completely
	phase = "ok2";
	const t2 = new Date(t1.getTime() + 44_000);
	const degraded2 = await provider.listSessions(t2);
	expect(degraded2.mode).toBe("degraded");
	expect(degraded2.sessions.map((s) => s.id)).toEqual([
		"cursor-cloud:bc-run",
		"cursor-cloud:bc-done",
		"cursor-cloud:bc-idle",
	]);
	expect(degraded2.message).toContain("429");
	expect(degraded2.message).not.toMatch(/[\n\r\t]/);
	assertNoLeak(degraded2);
	expect(
		calls.filter((c) => new URL(c.url).pathname === "/v0/agents").length,
	).toBe(callsAfter429);

	// Once backoff expires (t1 + 45s), upstream fetch resumes and recovers
	const t3 = new Date(t1.getTime() + 45_000);
	const recovered = await provider.listSessions(t3);
	expect(recovered.mode).toBe("available");
	expect(recovered.sessions.map((s) => s.id)).toEqual([
		"cursor-cloud:bc-recovered",
	]);
	expect(
		calls.filter((c) => new URL(c.url).pathname === "/v0/agents").length,
	).toBe(callsAfter429 + 1);
});

test("HTTP 429 parses HTTP-date Retry-After, clamps to 15s..300s, and defaults to 60s when absent or invalid", async () => {
	const scenarios: {
		name: string;
		header: string | null;
		expectedMs: number;
	}[] = [
		{ name: "absent header defaults to 60s", header: null, expectedMs: 60_000 },
		{
			name: "invalid string defaults to 60s",
			header: "not-a-date",
			expectedMs: 60_000,
		},
		{
			name: "negative seconds defaults to 60s",
			header: "-30",
			expectedMs: 60_000,
		},
		{
			name: "small integer clamps to 15s",
			header: "5",
			expectedMs: 15_000,
		},
		{
			name: "huge integer clamps to 300s",
			header: "900",
			expectedMs: 300_000,
		},
		{
			name: "HTTP-date is parsed relative to now",
			header: new Date(NOW.getTime() + 120_000).toUTCString(),
			expectedMs: 120_000,
		},
		{
			name: "far-future HTTP-date clamps to 300s",
			header: new Date(NOW.getTime() + 600_000).toUTCString(),
			expectedMs: 300_000,
		},
	];

	for (const scenario of scenarios) {
		let return429 = true;
		const { fetchFn, calls } = mockFetch((url) => {
			if (url.pathname !== "/v0/agents") return jsonRes({}, 404);
			if (return429) {
				const headers: Record<string, string> = {
					"Content-Type": "application/json",
				};
				if (scenario.header !== null) headers["Retry-After"] = scenario.header;
				return new Response(JSON.stringify({ error: "slow down" }), {
					status: 429,
					headers,
				});
			}
			return jsonRes({ agents: [] });
		});
		const provider = createCursorCloudProvider({
			env,
			fetchFn,
			apiBaseUrl: BASE,
		});

		const first = await provider.listSessions(NOW);
		expect(first.mode).toBe("failed");
		expect(calls).toHaveLength(1);

		// 1ms before expected expiry -> still in backoff, no upstream call
		return429 = false;
		const stillBlocked = await provider.listSessions(
			new Date(NOW.getTime() + scenario.expectedMs - 1),
		);
		expect(stillBlocked.mode).toBe("failed");
		expect(calls).toHaveLength(1);

		// At exact expected expiry -> backoff over, fetches upstream
		const unblocked = await provider.listSessions(
			new Date(NOW.getTime() + scenario.expectedMs),
		);
		expect(unblocked.mode).toBe("available");
		expect(calls).toHaveLength(2);
	}
});

test("HTTP 429 with no prior snapshot returns failed with scrubbed notice and skips upstream during backoff", async () => {
	const { fetchFn, calls } = mockFetch(
		() =>
			new Response(`too many requests for ${KEY} ${BASIC}`, {
				status: 429,
			}),
	);
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	});

	const first = await provider.listSessions(NOW);
	expect(first.mode).toBe("failed");
	expect(first.sessions).toEqual([]);
	expect(first.message).toContain("429");
	expect(first.message).not.toMatch(/[\n\r\t]/);
	assertNoLeak(first);
	expect(calls).toHaveLength(1);

	const duringBackoff = await provider.listSessions(
		new Date(NOW.getTime() + 30_000),
	);
	expect(duringBackoff.mode).toBe("failed");
	expect(duringBackoff.sessions).toEqual([]);
	expect(duringBackoff.message).toContain("429");
	assertNoLeak(duringBackoff);
	expect(calls).toHaveLength(1);
});

test("HTTP 429 on a later pagination page enters backoff and retains last-good sessions", async () => {
	let rateLimitPage2 = false;
	const { fetchFn, calls } = mockFetch((url) => {
		if (url.pathname !== "/v0/agents") return jsonRes({}, 404);
		const cursor = url.searchParams.get("cursor");
		if (cursor === null) {
			return jsonRes({
				agents: [
					{
						id: "p1",
						status: "FINISHED",
						createdAt: "2026-12-16T11:00:00.000Z",
					},
				],
				nextCursor: "c2",
			});
		}
		if (rateLimitPage2) {
			return new Response(JSON.stringify({ error: "rate limited" }), {
				status: 429,
				headers: { "Retry-After": "30" },
			});
		}
		return jsonRes({
			agents: [
				{
					id: "p2",
					status: "FINISHED",
					createdAt: "2026-12-16T11:05:00.000Z",
				},
			],
		});
	});
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	});

	const initial = await provider.listSessions(NOW);
	expect(initial.mode).toBe("available");
	expect(initial.sessions.map((s) => s.id)).toEqual([
		"cursor-cloud:p1",
		"cursor-cloud:p2",
	]);

	rateLimitPage2 = true;
	const t1 = new Date(NOW.getTime() + 5_000);
	const limited = await provider.listSessions(t1);
	expect(limited.mode).toBe("degraded");
	expect(limited.sessions.map((s) => s.id)).toEqual([
		"cursor-cloud:p1",
		"cursor-cloud:p2",
	]);
	const callsAfterLimit = calls.length;

	const duringBackoff = await provider.listSessions(
		new Date(t1.getTime() + 10_000),
	);
	expect(duringBackoff.mode).toBe("degraded");
	expect(calls).toHaveLength(callsAfterLimit);
});

const running = (id: string) => ({
	id,
	status: "RUNNING",
	createdAt: "2026-12-16T11:00:00.000Z",
});

const at = (ms: number) => new Date(NOW.getTime() + ms);

test("HTTP 429 from /usage backs off and returns the fetched sessions in degraded mode", async () => {
	for (const [header, backoffMs] of [
		["45", 45_000],
		[null, 60_000],
		["5", 15_000],
		["900", 300_000],
	] as const) {
		let limited = true;
		const { fetchFn, calls } = mockFetch((url) => {
			if (url.pathname === "/v0/agents") {
				return jsonRes({ agents: [running("u1")] });
			}
			if (!limited) return jsonRes({ totalTokens: 7 });
			return new Response(`slow down ${KEY}\n${BASIC}`, {
				status: 429,
				headers: header === null ? {} : { "Retry-After": header },
			});
		});
		const provider = createCursorCloudProvider({
			env,
			fetchFn,
			apiBaseUrl: BASE,
		});

		const first = await provider.listSessions(NOW);
		expect(first.mode).toBe("degraded");
		expect(first.sessions.map((s) => s.id)).toEqual(["cursor-cloud:u1"]);
		expect(first.message).toContain("429");
		expect(first.message).not.toMatch(/[\n\r\t]/);
		assertNoLeak(first);
		const callsAfterLimit = calls.length;

		limited = false;
		const blocked = await provider.listSessions(at(backoffMs - 1));
		expect(blocked.mode).toBe("degraded");
		expect(blocked.sessions.map((s) => s.id)).toEqual(["cursor-cloud:u1"]);
		expect(calls).toHaveLength(callsAfterLimit);

		const recovered = await provider.listSessions(at(backoffMs));
		expect(recovered.mode).toBe("available");
		expect(recovered.sessions[0]?.tokens).toMatchObject({ totalTokens: 7 });
	}
});

test("the first /usage HTTP 429 aborts the remaining usage lookups of that poll", async () => {
	let aborted = 0;
	const fetchFn = (async (input: unknown, init?: RequestInit) => {
		const url = new URL(String(input));
		if (url.pathname === "/v0/agents") {
			return jsonRes({ agents: [running("a1"), running("a2")] });
		}
		if (url.pathname === "/v0/agents/a1/usage") {
			return new Response("limited", { status: 429 });
		}
		return new Promise<Response>((_, reject) => {
			const fail = () => {
				aborted += 1;
				reject(new Error("aborted"));
			};
			if (init?.signal?.aborted) fail();
			else init?.signal?.addEventListener("abort", fail);
		});
	}) as unknown as typeof fetch;
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
		usageTimeoutMs: 60_000,
	});

	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("degraded");
	expect(result.sessions).toHaveLength(2);
	expect(aborted).toBe(1);
});

test("an older poll that resolves late neither clears a newer 429 backoff nor replaces newer sessions", async () => {
	for (const newer of ["rate-limited", "listed"] as const) {
		let listCalls = 0;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const fetchFn = (async (input: unknown) => {
			const url = new URL(String(input));
			if (url.pathname !== "/v0/agents") return jsonRes({}, 404);
			listCalls += 1;
			if (listCalls === 1) {
				await gate;
				return jsonRes({ agents: [running("old")] });
			}
			if (listCalls === 2 && newer === "listed") {
				return jsonRes({ agents: [running("new")] });
			}
			return new Response("limited", { status: 429 });
		}) as unknown as typeof fetch;
		const provider = createCursorCloudProvider({
			env,
			fetchFn,
			apiBaseUrl: BASE,
		});

		const older = provider.listSessions(NOW);
		await provider.listSessions(at(1_000));
		release();
		await older;

		if (newer === "rate-limited") {
			expect(provider.getBackoffUntilMs?.()).toBe(at(61_000).getTime());
		} else {
			const limited = await provider.listSessions(at(2_000));
			expect(limited.sessions.map((s) => s.id)).toEqual(["cursor-cloud:new"]);
		}
	}
});

test("changing CURSOR_API_KEY drops the previous key's sessions and backoff", async () => {
	const mutableEnv = { CURSOR_API_KEY: "crsr_first_key" };
	let limited = false;
	const { fetchFn, calls } = mockFetch((url) => {
		if (url.pathname !== "/v0/agents") return jsonRes({}, 404);
		return limited
			? new Response("limited", { status: 429 })
			: jsonRes({ agents: [running("first")] });
	});
	const provider = createCursorCloudProvider({
		env: mutableEnv,
		fetchFn,
		apiBaseUrl: BASE,
	});

	await provider.listSessions(NOW);
	limited = true;
	expect((await provider.listSessions(at(1_000))).mode).toBe("degraded");
	const before = calls.length;

	mutableEnv.CURSOR_API_KEY = "crsr_second_key";
	const switched = await provider.listSessions(at(2_000));
	expect(calls.length).toBe(before + 1);
	expect(switched.mode).toBe("failed");
	expect(switched.sessions).toEqual([]);
});

test("stopping an agent during a 429 backoff leaves it unkillable in cached replays", async () => {
	let limited = false;
	const { fetchFn } = mockFetch((url) => {
		if (url.pathname.endsWith("/stop")) return jsonRes({});
		if (url.pathname !== "/v0/agents") return jsonRes({}, 404);
		return limited
			? new Response("limited", { status: 429 })
			: jsonRes({ agents: [running("s1"), running("s2")] });
	});
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	});

	await provider.listSessions(NOW);
	limited = true;
	await provider.listSessions(at(1_000));
	expect((await provider.stopSession?.("cursor-cloud:s1"))?.ok).toBe(true);

	const replay = await provider.listSessions(at(2_000));
	expect(replay.mode).toBe("degraded");
	expect(replay.sessions[0]).toMatchObject({
		id: "cursor-cloud:s1",
		status: "idle",
		currentActivity: "Stop requested",
		capabilities: { canKill: false, killReason: "Stop requested" },
	});
	expect(replay.sessions[1]?.capabilities.canKill).toBe(true);

	// Fresh upstream data is authoritative again once the backoff expires.
	limited = false;
	const fresh = await provider.listSessions(at(61_000));
	expect(fresh.sessions[0]?.capabilities.canKill).toBe(true);
});

test("a poll already in flight cannot restore a stopped agent as killable", async () => {
	let listCalls = 0;
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const fetchFn = (async (input: unknown) => {
		const url = new URL(String(input));
		if (url.pathname.endsWith("/stop")) return jsonRes({});
		if (url.pathname !== "/v0/agents") return jsonRes({}, 404);
		listCalls += 1;
		if (listCalls === 3) return new Response("limited", { status: 429 });
		if (listCalls === 2) await gate;
		return jsonRes({ agents: [running("s1")] });
	}) as unknown as typeof fetch;
	const provider = createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	});

	await provider.listSessions(NOW);
	const older = provider.listSessions(at(1_000));
	await provider.stopSession?.("cursor-cloud:s1");
	release();
	expect((await older).sessions[0]?.capabilities.canKill).toBe(false);

	const replay = await provider.listSessions(at(2_000));
	expect(replay.mode).toBe("degraded");
	expect(replay.sessions[0]?.capabilities.canKill).toBe(false);
});

test("a poll in flight across a CURSOR_API_KEY change leaves no state for the new key", async () => {
	for (const stale of ["listed", "rate-limited"] as const) {
		const mutableEnv = { CURSOR_API_KEY: "crsr_key_a" };
		const authA = `Basic ${Buffer.from("crsr_key_a:").toString("base64")}`;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let listCallsB = 0;
		let usageCallsB = 0;
		const fetchFn = (async (input: unknown, init?: RequestInit) => {
			const url = new URL(String(input));
			const isA =
				(init?.headers as Record<string, string>).Authorization === authA;
			if (url.pathname !== "/v0/agents") {
				if (!isA) usageCallsB += 1;
				return jsonRes({}, 404);
			}
			if (isA) {
				await gate;
				return stale === "listed"
					? jsonRes({ agents: [running("from-a")] })
					: new Response("limited", { status: 429 });
			}
			listCallsB += 1;
			// Key B is limited first ("listed") or lists first ("rate-limited").
			const limited = stale === "listed" ? listCallsB === 1 : listCallsB === 3;
			return limited
				? new Response("limited", { status: 429 })
				: jsonRes({ agents: [running("from-b")] });
		}) as unknown as typeof fetch;
		const provider = createCursorCloudProvider({
			env: mutableEnv,
			fetchFn,
			apiBaseUrl: BASE,
		});

		const older = provider.listSessions(NOW);
		mutableEnv.CURSOR_API_KEY = "crsr_key_b";
		await provider.listSessions(at(1_000));
		release();
		const late = await older;

		if (stale === "listed") {
			const next = await provider.listSessions(at(2_000));
			expect(next.mode).toBe("failed");
			expect(next.sessions).toEqual([]);
			// Key A's all-404 usage result does not disable key B's lookups.
			await provider.listSessions(at(61_000));
			expect(usageCallsB).toBe(1);
		} else {
			expect(late.sessions).toEqual([]);
			expect(provider.getBackoffUntilMs?.()).toBe(0);
			await provider.listSessions(at(2_000));
			expect(listCallsB).toBe(2);
		}
	}
});

test("stale or expired finished cloud agents without finishedAt do not emit finished_unviewed", async () => {
	const { fetchFn } = mockFetch((url) =>
		url.pathname === "/v0/agents"
			? jsonRes({
					agents: [
						{
							id: "old-finished",
							status: "FINISHED",
							createdAt: "2026-10-01T00:00:00.000Z",
						},
						{
							id: "old-expired",
							status: "EXPIRED",
							createdAt: "2026-10-01T00:00:00.000Z",
						},
						{
							id: "recent-expired",
							status: "EXPIRED",
							createdAt: "2026-12-16T11:30:00.000Z",
							finishedAt: "2026-12-16T11:45:00.000Z",
						},
						{
							id: "recent-finished-no-end",
							status: "FINISHED",
							createdAt: "2026-12-16T11:30:00.000Z",
						},
						{
							id: "recent-finished-with-end",
							status: "FINISHED",
							createdAt: "2026-12-10T00:00:00.000Z",
							finishedAt: "2026-12-16T11:00:00.000Z",
						},
						{
							id: "stale-finished-with-end",
							status: "FINISHED",
							createdAt: "2026-12-10T00:00:00.000Z",
							finishedAt: "2026-12-14T11:00:00.000Z",
						},
						{
							id: "no-dates-finished",
							status: "FINISHED",
						},
					],
				})
			: jsonRes({}, 404),
	);

	const result = await createCursorCloudProvider({
		env,
		fetchFn,
		apiBaseUrl: BASE,
	}).listSessions(NOW);

	const byId = new Map(result.sessions.map((s) => [s.id, s]));
	expect(byId.get("cursor-cloud:old-finished")?.attention).toBeUndefined();
	expect(byId.get("cursor-cloud:old-finished")?.durationSeconds).toBe(0);
	expect(byId.get("cursor-cloud:old-expired")?.attention).toBeUndefined();
	expect(byId.get("cursor-cloud:old-expired")?.durationSeconds).toBe(0);
	expect(byId.get("cursor-cloud:recent-expired")?.attention).toBeUndefined();
	expect(
		byId.get("cursor-cloud:stale-finished-with-end")?.attention,
	).toBeUndefined();
	expect(byId.get("cursor-cloud:no-dates-finished")?.attention).toBeUndefined();
	expect(
		byId.get("cursor-cloud:recent-finished-no-end")?.attention?.state,
	).toBe("finished_unviewed");
	expect(
		byId.get("cursor-cloud:recent-finished-with-end")?.attention?.state,
	).toBe("finished_unviewed");
});
