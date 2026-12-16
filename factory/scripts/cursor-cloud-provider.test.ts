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
