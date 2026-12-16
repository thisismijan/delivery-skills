import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CURSOR_IDE_KILL_REASON,
	createCursorIdeProvider,
} from "./cursor-ide-provider";
import { createDeliveryWorkerProvider } from "./delivery-worker-provider";
import {
	type MonitorServerHandle,
	defaultProviders,
	startMonitorServer,
} from "./monitor-server";
import {
	type AgentSession,
	MonitorSnapshot,
	type SessionProvider,
} from "./monitor-types";

const dirs: string[] = [];
const handles: MonitorServerHandle[] = [];

afterEach(() => {
	for (const handle of handles.splice(0)) handle.stop();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-10-29T12:00:00.000Z");

function tempRepo(): string {
	const dir = mkdtempSync(join(tmpdir(), "monitor-server-"));
	dirs.push(dir);
	return dir;
}

function session(id: string, over: Partial<AgentSession> = {}): AgentSession {
	return {
		id,
		provider: "fake",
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

function fakeProvider(
	id: string,
	sessions: AgentSession[],
	mode: "available" | "absent" | "failed" = "available",
	message?: string,
): SessionProvider {
	return {
		id,
		listSessions: async () => ({
			mode,
			sessions,
			...(message === undefined ? {} : { message }),
		}),
	};
}

function start(providers: SessionProvider[]): MonitorServerHandle {
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers,
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);
	return handle;
}

function rawGet(
	port: number,
	path: string,
	host: string,
): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const req = request(
			{ host: "127.0.0.1", port, path, method: "GET", headers: { Host: host } },
			(res) => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", (chunk) => {
					body += chunk;
				});
				res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

test("the server binds 127.0.0.1 on an ephemeral port and reports its url", () => {
	const handle = start([]);
	expect(handle.hostname).toBe("127.0.0.1");
	expect(handle.port).toBeGreaterThan(0);
	expect(handle.url).toBe(`http://127.0.0.1:${handle.port}`);
});

test("GET / serves the dashboard HTML with CSP, nosniff and the monitor controls", async () => {
	const handle = start([]);
	const response = await fetch(`${handle.url}/`);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
	expect(response.headers.get("content-security-policy")).toBe(
		"default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
	);
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	const html = await response.text();
	expect(html).toContain("/api/sessions");
	for (const badge of ["canKill", "hasTokens", "hasLiveActivity"]) {
		expect(html).toContain(badge);
	}
	expect(html).toContain("Unavailable");
	expect(html).toContain("textContent");
	expect(html).not.toContain("innerHTML");
	for (const filter of ["provider", "runtime", "runId"]) {
		expect(html).toContain(filter);
	}
	expect(html.toLowerCase()).toContain("refresh");
});

test("GET /api/sessions returns a snapshot matching the schema with provider statuses", async () => {
	const handle = start([
		fakeProvider("fake", [
			session("fake:1", {
				tokens: { available: true, totalTokens: 9 },
				capabilities: {
					canKill: false,
					hasTokens: true,
					hasLiveActivity: true,
				},
			}),
		]),
		fakeProvider("gone", [], "absent", "not installed"),
	]);
	const response = await fetch(`${handle.url}/api/sessions`);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toContain("application/json");
	expect(response.headers.get("cache-control")).toBe("no-store");
	const parsed = MonitorSnapshot.parse(await response.json());
	expect(parsed.generatedAt).toBe(NOW.toISOString());
	expect(parsed.sessions.map((s) => s.id)).toEqual(["fake:1"]);
	expect(parsed.providers).toEqual([
		{ provider: "fake", mode: "available", sessionCount: 1 },
		{
			provider: "gone",
			mode: "absent",
			message: "not installed",
			sessionCount: 0,
		},
	]);
});

test("query filters narrow sessions while preserving the full provider status list", async () => {
	const handle = start([
		fakeProvider("fake", [
			session("fake:1", {
				delivery: { runId: "r1", key: "WORK-1", sandboxed: false },
			}),
			session("fake:2", {
				delivery: { runId: "r2", key: "WORK-2", sandboxed: false },
			}),
		]),
		fakeProvider("cloudy", [
			session("cloudy:1", { provider: "cloudy", runtime: "cloud" }),
		]),
	]);
	const get = async (query: string) =>
		MonitorSnapshot.parse(
			await (await fetch(`${handle.url}/api/sessions${query}`)).json(),
		);

	const byRun = await get("?provider=fake&runId=r2");
	expect(byRun.sessions.map((s) => s.id)).toEqual(["fake:2"]);
	expect(byRun.providers.map((p) => p.provider)).toEqual(["fake", "cloudy"]);
	expect(byRun.providers.map((p) => p.sessionCount)).toEqual([2, 1]);

	const byRuntime = await get("?runtime=cloud");
	expect(byRuntime.sessions.map((s) => s.id)).toEqual(["cloudy:1"]);
	expect(byRuntime.providers).toHaveLength(2);

	const none = await get("?provider=nope");
	expect(none.sessions).toEqual([]);
	expect(none.providers).toHaveLength(2);
});

test("the default delivery provider serves workers from the state root", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "workers", "run1"), { recursive: true });
	writeFileSync(
		join(stateRoot, "workers", "run1", "dispatch.json"),
		JSON.stringify({
			workers: [
				{
					key: "WORK-1",
					dispatchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
				},
			],
		}),
	);
	const savedKey = process.env.CURSOR_API_KEY;
	// biome-ignore lint/performance/noDelete: unset env var must be truly absent
	delete process.env.CURSOR_API_KEY;
	let snapshot: MonitorSnapshot;
	try {
		const handle = startMonitorServer({ repoRoot, port: 0, now: () => NOW });
		handles.push(handle);
		snapshot = MonitorSnapshot.parse(
			await (await fetch(`${handle.url}/api/sessions?runId=run1`)).json(),
		);
	} finally {
		if (savedKey !== undefined) process.env.CURSOR_API_KEY = savedKey;
	}
	expect(snapshot.sessions.map((s) => s.id)).toEqual(["delivery:run1:WORK-1"]);
	expect(snapshot.providers.map((p) => p.provider)).toEqual([
		"delivery",
		"cursor-cloud",
		"claude-code",
		"claude-desktop",
		"codex-cli",
		"cursor-cli",
		"cursor-ide",
	]);
	expect(defaultProviders({ repoRoot }).map((p) => p.id)).toEqual([
		"delivery",
		"cursor-cloud",
		"claude-code",
		"claude-desktop",
		"codex-cli",
		"cursor-cli",
		"cursor-ide",
	]);
	expect(createDeliveryWorkerProvider({ repoRoot, env: {} }).id).toBe(
		"delivery",
	);
});

test("unknown routes return 404 JSON", async () => {
	const handle = start([]);
	const response = await fetch(`${handle.url}/nope`);
	expect(response.status).toBe(404);
	expect(response.headers.get("content-type")).toContain("application/json");
	await response.json();
});

test("binding any host other than 127.0.0.1 is refused synchronously", () => {
	for (const host of ["localhost", "0.0.0.0", "::1", "192.168.1.5", ""]) {
		expect(() =>
			startMonitorServer({
				repoRoot: tempRepo(),
				providers: [],
				host,
				port: 0,
			}),
		).toThrow(/127\.0\.0\.1|loopback/i);
	}
});

test("requests whose Host header is not 127.0.0.1 are rejected with 403", async () => {
	const handle = start([fakeProvider("fake", [session("fake:1")])]);
	for (const host of [
		"evil.example",
		"localhost",
		`localhost:${handle.port}`,
		"127.0.0.1.evil.example",
		"127.0.0.1:abc",
		"127.0.0.1:",
		"0.0.0.0",
	]) {
		for (const path of ["/", "/api/sessions"]) {
			const res = await rawGet(handle.port, path, host);
			expect(res.status).toBe(403);
			expect(res.body).not.toContain("fake:1");
		}
	}
});

test("loopback Host headers with and without a port are accepted", async () => {
	const handle = start([fakeProvider("fake", [session("fake:1")])]);
	for (const host of ["127.0.0.1", `127.0.0.1:${handle.port}`]) {
		const res = await rawGet(handle.port, "/api/sessions", host);
		expect(res.status).toBe(200);
		expect(JSON.parse(res.body).sessions[0].id).toBe("fake:1");
	}
});

test("unknown runtime query filter returns 400 JSON", async () => {
	const handle = start([fakeProvider("fake", [session("fake:1")])]);
	const response = await fetch(`${handle.url}/api/sessions?runtime=bogus`);
	expect(response.status).toBe(400);
	expect(response.headers.get("content-type")).toContain("application/json");
	expect(await response.json()).toEqual({ error: "Unknown runtime filter" });
});

test("dashboard refresh guards against out-of-order responses with sequence check and abort", async () => {
	const handle = start([]);
	const html = await (await fetch(`${handle.url}/`)).text();
	expect(html).toContain("AbortController");
	expect(html).toContain("reqId !== state.reqId");
	expect(html).not.toContain("setInterval");
	expect(html).toContain("setTimeout(refresh, 3000)");
});

test("CLI rejects missing flag values, empty port, and unknown flags with exit code 2", () => {
	const script = join(import.meta.dir, "monitor-server.ts");
	for (const args of [
		["--state-root", "--port", "8080"],
		["--port", ""],
		["--unknown-flag"],
	]) {
		const proc = Bun.spawnSync(["bun", script, ...args], {
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(proc.exitCode).toBe(2);
		expect(proc.stderr.toString()).toContain("usage:");
	}
});

function killable(id: string, over: Partial<AgentSession> = {}): AgentSession {
	return session(id, {
		task: `task ${id}`,
		capabilities: { canKill: true, hasTokens: false, hasLiveActivity: true },
		...over,
	});
}

function stoppable(
	id: string,
	sessions: AgentSession[],
	stops: string[],
	reply: (sessionId: string) => { ok: boolean; message: string } = () => ({
		ok: true,
		message: "stopped",
	}),
): SessionProvider {
	return {
		...fakeProvider(id, sessions),
		stopSession: async (sessionId) => {
			stops.push(sessionId);
			return reply(sessionId);
		},
	};
}

const post = (
	handle: MonitorServerHandle,
	path: string,
	body: unknown,
	headers: Record<string, string> = { "Content-Type": "application/json" },
) =>
	fetch(`${handle.url}${path}`, {
		method: "POST",
		headers,
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

test("POST /api/sessions/:id/kill stops only that session and decodes the id", async () => {
	const stops: string[] = [];
	const handle = start([
		stoppable(
			"fake",
			[killable("fake:a b"), killable("fake:2"), session("fake:ro")],
			stops,
		),
	]);

	const res = await post(
		handle,
		`/api/sessions/${encodeURIComponent("fake:a b")}/kill`,
		{},
	);
	expect(res.status).toBe(200);
	expect(await res.json()).toEqual({
		id: "fake:a b",
		ok: true,
		status: "stopped",
		message: "stopped",
	});
	expect(stops).toEqual(["fake:a b"]);

	const ro = await post(handle, "/api/sessions/fake:ro/kill", {});
	expect(ro.status).toBe(200);
	const roBody = await ro.json();
	expect(roBody.status).toBe("skipped");
	expect(roBody.ok).toBe(false);
	expect(stops).toEqual(["fake:a b"]);

	const missing = await post(handle, "/api/sessions/fake:zzz/kill", {});
	expect(missing.status).toBe(404);
	expect(stops).toEqual(["fake:a b"]);
});

test("a single kill whose provider fails or throws reports failed with a sanitized message", async () => {
	const stops: string[] = [];
	const handle = start([
		{
			...stoppable("fake", [killable("fake:1"), killable("fake:2")], stops),
			stopSession: async (id) => {
				if (id === "fake:2") throw new Error("bad\nthing\u0007");
				return { ok: false, message: "engine said no" };
			},
		},
	]);
	const failed = await (
		await post(handle, "/api/sessions/fake:1/kill", {})
	).json();
	expect(failed).toMatchObject({
		status: "failed",
		ok: false,
		message: "engine said no",
	});
	const thrown = await (
		await post(handle, "/api/sessions/fake:2/kill", {})
	).json();
	expect(thrown.status).toBe("failed");
	expect(thrown.message).toBe("bad thing");
});

test("a canKill session whose provider has no stopSession is skipped, not stopped", async () => {
	const handle = start([fakeProvider("fake", [killable("fake:1")])]);
	const body = await (
		await post(handle, "/api/sessions/fake:1/kill", {})
	).json();
	expect(body.status).toBe("skipped");
});

test("kill-all stops only the confirmed target ids even when a new killable session appears mid-request", async () => {
	const stops: string[] = [];
	const sessions = [killable("fake:1"), killable("fake:2"), session("fake:ro")];
	const handle = start([stoppable("fake", sessions, stops)]);
	const targetIds = sessions.map((s) => s.id);
	sessions.push(killable("fake:new"));

	const res = await post(handle, "/api/sessions/kill-all", {
		targetIds: [...targetIds, "fake:1"],
	});
	expect(res.status).toBe(200);
	const body = await res.json();
	expect(stops.sort()).toEqual(["fake:1", "fake:2"]);
	expect(stops).not.toContain("fake:new");
	expect(body.stopped).toBe(2);
	expect(body.skipped).toBe(1);
	expect(body.failed).toBe(0);
	expect(body.results).toHaveLength(3);
	expect(
		body.results.map((r: { id: string; status: string }) => [r.id, r.status]),
	).toEqual([
		["fake:1", "stopped"],
		["fake:2", "stopped"],
		["fake:ro", "skipped"],
	]);
});

test("kill-all counts missing and read-only ids as skipped and false or throwing stops as failed", async () => {
	const stops: string[] = [];
	const handle = start([
		stoppable(
			"fake",
			[
				killable("fake:ok"),
				killable("fake:no"),
				killable("fake:boom"),
				session("fake:ro"),
			],
			stops,
			(id) => {
				if (id === "fake:boom") throw new Error("x\ny\u0000z");
				return id === "fake:no"
					? { ok: false, message: "nope" }
					: { ok: true, message: "done" };
			},
		),
	]);
	const body = await (
		await post(handle, "/api/sessions/kill-all", {
			targetIds: ["fake:ok", "fake:no", "fake:boom", "fake:ro", "fake:gone"],
		})
	).json();
	expect({
		stopped: body.stopped,
		skipped: body.skipped,
		failed: body.failed,
	}).toEqual({ stopped: 1, skipped: 2, failed: 2 });
	const boom = body.results.find((r: { id: string }) => r.id === "fake:boom");
	expect(boom.message).toBe("x y z");
	expect(boom.status).toBe("failed");
});

test("kill-all rejects invalid bodies with 400 and stops nothing", async () => {
	const stops: string[] = [];
	const handle = start([stoppable("fake", [killable("fake:1")], stops)]);
	for (const body of [
		"{",
		"[]",
		{},
		{ targetIds: "fake:1" },
		{ targetIds: [1] },
	]) {
		const res = await post(handle, "/api/sessions/kill-all", body);
		expect(res.status).toBe(400);
	}
	expect(stops).toEqual([]);
});

test("POST routes reject non-JSON content types and non-loopback Origin and Host without stopping anything", async () => {
	const stops: string[] = [];
	const handle = start([stoppable("fake", [killable("fake:1")], stops)]);

	for (const path of ["/api/sessions/fake:1/kill", "/api/sessions/kill-all"]) {
		const body = { targetIds: ["fake:1"] };
		expect(
			(await post(handle, path, body, { "Content-Type": "text/plain" })).status,
		).toBe(415);
		expect((await post(handle, path, body, {})).status).toBe(415);
		for (const origin of [
			"http://evil.example",
			"http://localhost:3000",
			"null",
			"http://127.0.0.1.evil.example",
		]) {
			const res = await post(handle, path, body, {
				"Content-Type": "application/json",
				Origin: origin,
			});
			expect(res.status).toBe(403);
		}
		expect(stops).toEqual([]);
		const okOrigin = await post(handle, path, body, {
			"Content-Type": "application/json; charset=utf-8",
			Origin: handle.url,
		});
		expect(okOrigin.status).toBe(200);
		stops.length = 0;
	}
	const hostile = await rawPost(
		handle.port,
		"/api/sessions/fake:1/kill",
		"evil.example",
	);
	expect(hostile).toBe(403);
	expect(stops).toEqual([]);
});

function rawPost(port: number, path: string, host: string): Promise<number> {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: "127.0.0.1",
				port,
				path,
				method: "POST",
				headers: { Host: host, "Content-Type": "application/json" },
			},
			(res) => {
				res.resume();
				res.on("end", () => resolve(res.statusCode ?? 0));
			},
		);
		req.on("error", reject);
		req.end("{}");
	});
}

test("POST to unknown routes and non-POST kill routes are not found or rejected", async () => {
	const handle = start([]);
	expect((await post(handle, "/api/nope", {})).status).toBe(404);
	const get = await fetch(`${handle.url}/api/sessions/kill-all`);
	expect([404, 405]).toContain(get.status);
});

test("the delivery sandbox stop through the server leaves ledgers untouched", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "workers", "run1"), { recursive: true });
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	writeFileSync(join(stateRoot, "runs", "run1.md"), "# ledger\n");
	writeFileSync(
		join(stateRoot, "workers", "run1", "dispatch.json"),
		JSON.stringify({
			workers: [
				{
					key: "WORK-1",
					dispatchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
				},
				{
					key: "WORK-2",
					dispatchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
				},
			],
		}),
	);
	writeFileSync(
		join(stateRoot, "sandbox.json"),
		JSON.stringify({
			version: 1,
			engine: "docker",
			image: "node:22",
			network: "none",
			env: [],
			setup: [],
			worker: ["claude", "{key}"],
			approval: { who: "op", words: "yes", at: "2026-10-29T10:00:00.000Z" },
		}),
	);
	const calls: string[] = [];
	const handle = startMonitorServer({
		repoRoot,
		providers: [
			createDeliveryWorkerProvider({
				repoRoot,
				env: {},
				stopSandboxWorker: async (_root, runId, key) => {
					calls.push(`${runId}/${key}`);
					return { ok: true, message: "stopped" };
				},
			}),
		],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);
	const res = await post(handle, "/api/sessions/delivery:run1:WORK-1/kill", {});
	expect((await res.json()).status).toBe("stopped");
	expect(calls).toEqual(["run1/WORK-1"]);
	expect(readFileSync(join(stateRoot, "runs", "run1.md"), "utf8")).toBe(
		"# ledger\n",
	);
});

test("dashboard script never uses HTML-injecting APIs", async () => {
	const handle = start([]);
	const html = await (await fetch(`${handle.url}/`)).text();
	for (const banned of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(html).not.toContain(banned);
	}
});

test("Cursor IDE sessions filter by runtime=ide and are skipped by both per-agent Kill and Kill All", async () => {
	const cursorDir = tempRepo();
	const dbPath = join(cursorDir, "globalStorage", "state.vscdb");
	mkdirSync(join(cursorDir, "globalStorage"), { recursive: true });
	const db = new Database(dbPath);
	db.exec(
		"CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);",
	);
	db.query("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
		"composer.composerData",
		JSON.stringify({
			allComposers: [
				{
					composerId: "ide-1",
					name: "Cursor IDE composer chat",
					subtitle: "Reviewing diff",
					createdAt: NOW.getTime() - 10 * 60_000,
					lastUpdatedAt: NOW.getTime() - 60_000,
				},
			],
		}),
	);
	db.close();

	const stops: string[] = [];
	const handle = start([
		stoppable("fake", [killable("fake:1")], stops),
		createCursorIdeProvider({ storageRoot: cursorDir, env: {} }),
	]);

	const ideOnly = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions?runtime=ide`)).json(),
	);
	expect(ideOnly.sessions).toHaveLength(1);
	expect(ideOnly.sessions[0]).toMatchObject({
		id: "cursor-ide:ide-1",
		provider: "cursor-ide",
		runtime: "ide",
		tokens: { available: false },
		capabilities: {
			canKill: false,
			killReason: CURSOR_IDE_KILL_REASON,
			hasTokens: false,
		},
	});

	const singleKill = await post(
		handle,
		`/api/sessions/${encodeURIComponent("cursor-ide:ide-1")}/kill`,
		{},
	);
	expect(singleKill.status).toBe(200);
	expect(await singleKill.json()).toEqual({
		id: "cursor-ide:ide-1",
		ok: false,
		status: "skipped",
		message: CURSOR_IDE_KILL_REASON,
	});
	expect(stops).toEqual([]);

	const killAllRes = await post(handle, "/api/sessions/kill-all", {
		targetIds: ["fake:1", "cursor-ide:ide-1"],
	});
	expect(killAllRes.status).toBe(200);
	const killAllBody = await killAllRes.json();
	expect(killAllBody.stopped).toBe(1);
	expect(killAllBody.skipped).toBe(1);
	expect(killAllBody.failed).toBe(0);
	expect(stops).toEqual(["fake:1"]);
});

test("POST /api/emergency-stop stops killable sessions and selected system targets, rejecting empty target sets", async () => {
	const stops: string[] = [];
	const systemCalls: unknown[] = [];
	const fake: SessionProvider = {
		id: "fake",
		async listSessions() {
			return {
				mode: "available",
				sessions: [
					session("fake:live", {
						capabilities: {
							canKill: true,
							hasTokens: false,
							hasLiveActivity: true,
						},
					}),
					session("fake:readonly", {
						capabilities: {
							canKill: false,
							hasTokens: false,
							hasLiveActivity: true,
						},
					}),
				],
			};
		},
		async stopSession(id) {
			stops.push(id);
			return { ok: true, message: `stopped ${id}` };
		},
	};
	const handle = startMonitorServer({
		repoRoot: tmpdir(),
		port: 0,
		providers: [fake],
		emergencyStopExecutor: {
			async stopSystemTargets(opts) {
				systemCalls.push(opts);
				return [
					{
						id: "worker:4242",
						category: "worker",
						ok: true,
						status: "stopped",
						message: "Stopped cursor-agent-worker (delivery)",
					},
				];
			},
		},
	});
	handles.push(handle);

	const emptyRes = await post(handle, "/api/emergency-stop", {
		sessions: false,
		workers: false,
		claudeDesktop: false,
		cursorIde: false,
	});
	expect(emptyRes.status).toBe(400);

	const res = await post(handle, "/api/emergency-stop", {
		sessions: true,
		workers: true,
		claudeDesktop: false,
		cursorIde: false,
		force: false,
	});
	expect(res.status).toBe(200);
	const body = await res.json();
	expect(body.stopped).toBe(2);
	expect(body.skipped).toBe(0);
	expect(body.failed).toBe(0);
	expect(stops).toEqual(["fake:live"]);
	expect(systemCalls).toHaveLength(1);
});
